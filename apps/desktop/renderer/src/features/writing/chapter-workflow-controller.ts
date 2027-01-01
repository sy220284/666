import type {
  ChapterWorkflowRecord,
  GenerationIntent,
  GenerationRun,
  ProseCandidateDocument,
  ProviderSummary,
} from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { subscribeGenerationTask } from './generation-task-subscription.js';
import { candidateRepairIntent, reviewIssueRange } from './candidate-repair-intent.js';

type ChapterIntent = Extract<GenerationIntent, { runType: 'chapter' }>;
export interface ChapterWorkflowSnapshot {
  readonly status: 'idle' | 'running' | 'paused' | 'review';
  readonly message: string;
  readonly runs: readonly GenerationRun[];
  readonly candidateId: string | null;
  readonly maxRepairRounds: number;
  readonly usage: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    unknownInput: number;
    unknownOutput: number;
  };
}
interface SessionInput {
  readonly queue?: ChapterWorkflowRecord['queue'];
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly provider: ProviderSummary;
  readonly flush: () => Promise<boolean>;
  readonly onChange: (state: ChapterWorkflowSnapshot) => void;
  readonly onCandidate: (id: string) => void;
  readonly onRun?: (run: GenerationRun) => void;
}
const active = (run: GenerationRun) => run.status === 'queued' || run.status === 'running';
export function workflowProviderBinding(
  provider: ProviderSummary,
): ChapterWorkflowRecord['providerBinding'] {
  return {
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    model: provider.model,
    chatgptPlan: provider.protocol === 'openai_compatible' && Boolean(provider.options.chatgptPlan),
    updatedAt: provider.updatedAt,
  };
}
export function workflowRuns(runs: readonly GenerationRun[]): GenerationRun[] {
  return [...runs].sort(
    (a, b) => (a.chapterWorkflow?.requestIndex ?? 0) - (b.chapterWorkflow?.requestIndex ?? 0),
  );
}
export function workflowUsage(runs: readonly GenerationRun[]): ChapterWorkflowSnapshot['usage'] {
  return {
    requests: runs.length,
    inputTokens: runs.reduce((sum, run) => sum + (run.inputTokens ?? 0), 0),
    outputTokens: runs.reduce((sum, run) => sum + (run.outputTokens ?? 0), 0),
    unknownInput: runs.filter((run) => run.inputTokens === null).length,
    unknownOutput: runs.filter((run) => run.outputTokens === null).length,
  };
}
class WorkflowPaused extends Error {}

/** Session owns permission to continue, never the authoritative text. Leaving the
 * screen revokes permission; persisted GenerationRuns only offer explicit resume. */
export class ChapterWorkflowSession {
  readonly #input: SessionInput;
  #controller: AbortController | null = null;
  #operation: Promise<void> | null = null;
  #activeRun: GenerationRun | null = null;
  #baseline: { draftId: string; revision: number } | null = null;
  #record: ChapterWorkflowRecord | null = null;
  #state: ChapterWorkflowSnapshot = {
    status: 'idle',
    message: '',
    runs: [],
    candidateId: null,
    maxRepairRounds: 0,
    usage: workflowUsage([]),
  };
  constructor(input: SessionInput) {
    this.#input = input;
  }
  get snapshot(): ChapterWorkflowSnapshot {
    return this.#state;
  }
  #publish(patch: Partial<ChapterWorkflowSnapshot>): void {
    this.#state = { ...this.#state, ...patch };
    this.#input.onChange(this.#state);
  }
  #allowed(): void {
    if (!this.#controller || this.#controller.signal.aborted)
      throw new WorkflowPaused('流程已暂停，已生成的建议稿仍可查看。');
  }
  #remember(run: GenerationRun): void {
    const runs = workflowRuns([
      ...this.#state.runs.filter((item) => item.runId !== run.runId),
      run,
    ]);
    this.#publish({ runs, usage: workflowUsage(runs) });
    this.#input.onRun?.(run);
  }
  #execute(operation: () => Promise<void>): Promise<void> {
    if (this.#operation) return Promise.resolve();
    this.#controller = new AbortController();
    this.#publish({ status: 'running', message: '正在核对本章与连接…' });
    const pending = Promise.resolve()
      .then(operation)
      .catch((error: unknown) => {
        this.#publish({
          status: 'paused',
          message:
            error instanceof WorkflowPaused
              ? error.message
              : '本次流程未完成。建议稿已保留，请查看结果后继续。',
        });
      })
      .finally(() => {
        this.#operation = null;
        this.#activeRun = null;
      });
    this.#operation = pending;
    return pending;
  }
  start(intent: ChapterIntent, maxRepairRounds: number): Promise<void> {
    return this.#execute(async () => {
      if (!Number.isInteger(maxRepairRounds) || maxRepairRounds < 0 || maxRepairRounds > 2)
        throw new WorkflowPaused('返修次数只能选择 0、1 或 2 轮。');
      this.#publish({ runs: [], candidateId: null, maxRepairRounds, usage: workflowUsage([]) });
      const queue = this.#input.queue;
      const step = queue?.entries.find((item) => item.chapterId === this.#input.chapterId);
      if (queue && !step) throw new WorkflowPaused('本章不在已确认队列。');
      this.#record = {
        ...(queue ? { queue } : {}),
        workflowId: step?.workflowId ?? globalThis.crypto.randomUUID(),
        maxRepairRounds,
        requestIndex: 1,
        phase: 'chapter',
        sourceCandidateId: null,
        reviewRunId: null,
        providerBinding: workflowProviderBinding(this.#input.provider),
      };
      if (!(await this.#input.flush()))
        throw new WorkflowPaused('当前稿尚未保存，请先保存再开始。');
      this.#allowed();
      const draft = await this.#input.bridge.draft.open({
        projectId: this.#input.projectId,
        chapterId: this.#input.chapterId,
      });
      this.#allowed();
      if (draft.state !== 'success') throw new WorkflowPaused('当前稿读取失败，请重新打开本章。');
      if (step && (step.draftId !== draft.data.draftId || step.revision !== draft.data.revision))
        throw new WorkflowPaused('排队后当前稿已变更，请重新核对。');
      this.#baseline = { draftId: draft.data.draftId, revision: draft.data.revision };
      const run = await this.#dispatch('chapter', intent, null, null);
      await this.#follow(run);
    });
  }
  resume(recorded: readonly GenerationRun[]): Promise<void> {
    return this.#execute(async () => {
      const first = workflowRuns(recorded)[0];
      if (!first?.chapterWorkflow) throw new WorkflowPaused('没有可恢复的创作流程。');
      const outcome = await this.#input.bridge.generation.listRuns({
        projectId: this.#input.projectId,
        chapterId: this.#input.chapterId,
      });
      this.#allowed();
      if (outcome.state !== 'success') throw new WorkflowPaused('历史任务读取失败，请重试。');
      const runs = workflowRuns(
        outcome.data.runs.filter(
          (run) => run.chapterWorkflow?.workflowId === first.chapterWorkflow!.workflowId,
        ),
      );
      const initial = runs[0];
      const last = runs.at(-1);
      if (
        !initial?.chapterWorkflow ||
        !last ||
        initial.baseDraftId === null ||
        initial.baseDraftRevision === null
      )
        throw new WorkflowPaused('流程记录不完整，请查看已保存的建议稿。');
      this.#record = initial.chapterWorkflow;
      this.#baseline = { draftId: initial.baseDraftId, revision: initial.baseDraftRevision };
      this.#publish({
        runs,
        candidateId:
          last.resultRefs.find((ref) => ref.resultType === 'candidate')?.resultId ??
          last.chapterWorkflow?.sourceCandidateId ??
          null,
        maxRepairRounds: initial.chapterWorkflow.maxRepairRounds,
        usage: workflowUsage(runs),
      });
      await this.#preflight();
      if (active(last)) {
        this.#activeRun = last;
        await this.#follow(await this.#wait(last));
        return;
      }
      if (last.status === 'succeeded') {
        await this.#follow(last);
        return;
      }
      const id = last.chapterWorkflow?.sourceCandidateId;
      if (!id) throw new WorkflowPaused('正文尚未完成，请先查看或保存部分结果，再手动续写。');
      const candidate = await this.#candidate(id);
      const run = await this.#dispatch(
        'review',
        this.#reviewIntent(candidate),
        candidate.candidateId,
        null,
      );
      await this.#follow(run);
    });
  }
  async stop(): Promise<void> {
    this.#controller?.abort();
    this.#publish({ status: 'paused', message: '流程已暂停，已生成的建议稿仍可查看。' });
    const run = this.#activeRun;
    if (run && active(run)) {
      try {
        const outcome = await this.#input.bridge.generation.cancel({
          projectId: this.#input.projectId,
          runId: run.runId,
        });
        if (outcome.state === 'success') this.#remember(outcome.data);
        else this.#publish({ message: '后续步骤已停止。当前请求取消尚未确认，请查看任务状态。' });
      } catch {
        this.#publish({ message: '后续步骤已停止。当前请求取消尚未确认，请查看任务状态。' });
      }
    }
  }
  async #preflight(): Promise<void> {
    this.#allowed();
    if (!this.#record?.providerBinding.updatedAt)
      throw new WorkflowPaused('旧流程缺少连接版本，请查看已保存的建议稿，重新确认并开始新流程。');
    const providerResult = await this.#input.bridge.providers.list();
    this.#allowed();
    const provider =
      providerResult.state === 'success'
        ? providerResult.data.providers.find((item) => item.id === this.#input.provider.id)
        : null;
    if (
      !provider?.credentialConfigured ||
      JSON.stringify(workflowProviderBinding(provider)) !==
        JSON.stringify(this.#record?.providerBinding)
    )
      throw new WorkflowPaused('原连接不可用或已变化。流程已暂停，不会改用其他计费连接。');
    const draft = await this.#input.bridge.draft.open({
      projectId: this.#input.projectId,
      chapterId: this.#input.chapterId,
    });
    this.#allowed();
    if (
      draft.state !== 'success' ||
      draft.data.draftId !== this.#baseline?.draftId ||
      draft.data.revision !== this.#baseline.revision
    )
      throw new WorkflowPaused('当前稿已变化，请重新核对本章后开始；原建议稿已保留。');
  }
  async #dispatch(
    phase: ChapterWorkflowRecord['phase'],
    intent: GenerationIntent,
    sourceCandidateId: string | null,
    reviewRunId: string | null,
  ): Promise<GenerationRun> {
    await this.#preflight();
    if (!this.#record || !this.#baseline) throw new WorkflowPaused('请先确认本章来源。');
    if (this.#state.runs.length >= 2 + 2 * this.#record.maxRepairRounds)
      throw new WorkflowPaused('已达到本次调用上限，请审阅已保存的建议稿。');
    if (
      phase === 'review' &&
      this.#state.runs.filter((run) => run.chapterWorkflow?.phase === 'review').length >=
        1 + this.#record.maxRepairRounds
    )
      throw new WorkflowPaused('已达到本次复审上限，请审阅已保存的建议稿。');
    const chapterWorkflow = {
      ...this.#record,
      phase,
      sourceCandidateId,
      reviewRunId,
      requestIndex: this.#state.runs.length + 1,
    };
    this.#publish({
      message:
        phase === 'chapter'
          ? '正在生成本章…'
          : phase === 'review'
            ? '正在复审建议稿…'
            : '正在返修已定位的原句…',
    });
    const outcome = await this.#input.bridge.generation.start({
      projectId: this.#input.projectId,
      chapterId: this.#input.chapterId,
      baseDraftId: this.#baseline.draftId,
      baseDraftRevision: this.#baseline.revision,
      providerId: this.#input.provider.id,
      continuationOfRunId: null,
      intent,
      chapterWorkflow,
      ...(chapterWorkflow.queue ? { researchReferences: [] } : {}),
    });
    if (outcome.state !== 'success')
      throw new WorkflowPaused(
        outcome.state === 'failure'
          ? `本次调用未启动 · ${authorErrorSummary(outcome.error)}`
          : '本次调用已中断，请查看任务记录。',
      );
    this.#activeRun = outcome.data.run;
    this.#remember(outcome.data.run);
    if (this.#controller?.signal.aborted) {
      await this.#input.bridge.generation.cancel({
        projectId: this.#input.projectId,
        runId: outcome.data.run.runId,
      });
      this.#allowed();
    }
    return this.#wait(outcome.data.run);
  }
  #wait(run: GenerationRun): Promise<GenerationRun> {
    if (!active(run)) return Promise.resolve(run);
    const signal = this.#controller!.signal;
    return new Promise((resolve, reject) => {
      let dispose = () => {};
      let settled = false;
      const finish = (next: GenerationRun | null) => {
        if (settled) return;
        settled = true;
        dispose();
        signal.removeEventListener('abort', stop);
        if (next) {
          this.#remember(next);
          resolve(next);
        } else reject(new WorkflowPaused('流程已暂停，已生成的建议稿仍可查看。'));
      };
      const stop = () => finish(null);
      const refresh = async () => {
        try {
          const outcome = await this.#input.bridge.generation.getRun(
            this.#input.projectId,
            run.runId,
          );
          if (settled) return;
          if (outcome.state !== 'success') {
            this.#publish({ message: '任务状态暂时无法读取，请稍后重试或暂停。' });
            return;
          }
          this.#activeRun = outcome.data;
          if (!active(outcome.data)) finish(outcome.data);
        } catch {
          if (!settled) this.#publish({ message: '任务状态暂时无法读取，请稍后重试或暂停。' });
        }
      };
      signal.addEventListener('abort', stop, { once: true });
      dispose = subscribeGenerationTask({
        activeTaskId: run.taskId,
        bridge: this.#input.bridge,
        projectId: this.#input.projectId,
        onStatus: (message) => {
          if (!settled) this.#publish({ message });
        },
        onTerminal: refresh,
      });
      if (signal.aborted) stop();
      else void refresh();
    });
  }
  async #candidate(id: string): Promise<ProseCandidateDocument> {
    const outcome = await this.#input.bridge.candidate.get({
      projectId: this.#input.projectId,
      chapterId: this.#input.chapterId,
      candidateId: id,
    });
    this.#allowed();
    if (
      outcome.state !== 'success' ||
      outcome.data.candidateType === 'skeleton' ||
      outcome.data.status !== 'pending' ||
      outcome.data.completeness !== 'complete' ||
      outcome.data.baseDraftId !== this.#baseline?.draftId ||
      outcome.data.baseDraftRevision !== this.#baseline.revision
    )
      throw new WorkflowPaused('建议稿或当前稿已变化，请重新核对后继续。');
    if (this.#state.candidateId !== id) {
      this.#publish({ candidateId: id });
      this.#input.onCandidate(id);
    }
    return outcome.data;
  }
  #reviewIntent(candidate: ProseCandidateDocument): GenerationIntent {
    return {
      runType: 'validate',
      sourceCandidateId: candidate.candidateId,
      expectedCandidateHash: candidate.contentHash,
    };
  }
  async #follow(initial: GenerationRun): Promise<void> {
    let run = initial;
    while (true) {
      this.#allowed();
      this.#remember(run);
      if (run.status !== 'succeeded')
        throw new WorkflowPaused('本次调用未完成。已生成的建议稿保留；可恢复复审或手动处理。');
      const record = run.chapterWorkflow;
      if (!record) throw new WorkflowPaused('流程记录不完整，请查看任务记录。');
      const id =
        record.phase === 'review'
          ? record.sourceCandidateId
          : run.resultRefs.find((ref) => ref.resultType === 'candidate')?.resultId;
      if (!id) throw new WorkflowPaused('尚无完整建议稿，请查看任务结果。');
      const candidate = await this.#candidate(id);
      if (record.phase !== 'review') {
        run = await this.#dispatch('review', this.#reviewIntent(candidate), id, null);
        continue;
      }
      const review = candidate.semanticReview;
      if (
        !review ||
        review.runId !== run.runId ||
        review.freshness !== 'current' ||
        review.candidateHash !== candidate.contentHash
      )
        throw new WorkflowPaused('复审依据已变化，请重新核对。不会根据旧意见改写。');
      const repairs = this.#state.runs.filter(
        (item) => item.chapterWorkflow?.phase === 'repair',
      ).length;
      const reviews = this.#state.runs.filter(
        (item) => item.chapterWorkflow?.phase === 'review',
      ).length;
      const canRepair =
        reviews < 1 + record.maxRepairRounds &&
        repairs < record.maxRepairRounds &&
        this.#state.runs.length + 2 <= 2 + 2 * record.maxRepairRounds;
      const choice = canRepair
        ? review.issues
            .flatMap((issue) => {
              const block = candidate.blocks.find(
                (item) => item.candidateBlockId === issue.candidateBlockId,
              );
              const range = block ? reviewIssueRange(block, issue) : null;
              const evidence = [...issue.currentEvidenceIds, ...issue.conflictEvidenceIds];
              return block &&
                range &&
                (issue.severity === 'high' || issue.severity === 'medium') &&
                issue.conflictEvidenceIds.length > 0 &&
                evidence.every((id) => review.evidence.some((item) => item.evidenceId === id))
                ? [{ issue, block, range }]
                : [];
            })
            .sort(
              (a, b) => Number(b.issue.severity === 'high') - Number(a.issue.severity === 'high'),
            )[0]
        : undefined;
      if (!choice) {
        this.#input.onCandidate(id);
        this.#publish({
          status: 'review',
          message: review.issues.length
            ? '流程已结束，请核对复审意见后决定是否采用。'
            : '复审已完成，请阅读建议稿并决定是否采用。',
        });
        return;
      }
      const intent = await candidateRepairIntent(
        candidate,
        choice.block,
        choice.range,
        choice.issue.suggestion,
      );
      this.#allowed();
      run = await this.#dispatch('repair', intent, id, review.runId);
    }
  }
}
