import { randomUUID } from 'node:crypto';
import {
  ChapterCandidateOutputSchema,
  ErrorCodeSchema,
  ModelEvaluationInputSchema,
  ModelEvaluationReportSchema,
  type ErrorCode,
  type ModelEvaluationInput,
  type ModelEvaluationReport,
  type ModelSupportProfile,
  type ProviderConfig,
} from '@worldforge/contracts';
import { chapterPrompt } from '@worldforge/prompts';
import type { GenerationRunService } from './generation-run.js';
import type { GenerationTaskProtocol } from './generation-runtime.js';
import type { RunningTask } from './task-protocol.js';
import { createProviderAdapter } from './provider-adapter-runtime.js';
import type { ProjectWorkspaceService } from './project-workspace.js';
import { ModelEvaluationHistory } from './model-evaluation-history.js';
import { MODEL_EVALUATION_FIXTURES, modelEvaluationRequest } from './model-evaluation-fixtures.js';

interface EvaluationSession {
  report: ModelEvaluationReport;
  readonly controller: AbortController;
  readonly task: RunningTask;
  readonly identity: string;
  persistence: Promise<void>;
}
function reject(code: ErrorCode): never {
  throw Object.assign(new Error(code), { code });
}

/** Synthetic trial receipts and aggregate evidence stay in the local project database. */
export class ModelEvaluationService {
  readonly #sessions = new Map<string, EvaluationSession>();
  readonly #history: ModelEvaluationHistory;
  constructor(
    private readonly workspace: ProjectWorkspaceService,
    private readonly runs: GenerationRunService,
    private readonly tasks: GenerationTaskProtocol,
  ) {
    this.#history = new ModelEvaluationHistory(workspace);
  }

  execute(
    requestId: string,
    raw: ModelEvaluationInput,
    provider: ProviderConfig | null,
    credential: string | null,
  ): ModelEvaluationReport {
    const input = ModelEvaluationInputSchema.parse(raw);
    this.workspace.assertActiveProject(input.projectId);
    if (input.action !== 'start') {
      const session = this.#sessions.get(input.evaluationId);
      if (!session) {
        const saved = this.#history.get(input.projectId, input.evaluationId);
        if (!saved) reject('COMMON_NOT_FOUND_002');
        return interruptedReport(saved);
      }
      if (session.report.projectId !== input.projectId) reject('COMMON_NOT_FOUND_002');
      if (input.action === 'cancel' && session.report.state === 'running') {
        this.tasks.cancel(session.task.taskId, input.projectId);
        session.controller.abort();
      }
      return ModelEvaluationReportSchema.parse(session.report);
    }
    if (
      !provider ||
      provider.id !== input.providerId ||
      provider.model !== input.expectedModel ||
      provider.updatedAt !== input.expectedProviderUpdatedAt ||
      provider.protocol === 'custom'
    ) {
      reject('COMMON_CONFLICT_003');
    }
    const identity = JSON.stringify([input, provider]);
    const existing = this.#sessions.get(requestId);
    if (existing) {
      if (existing.identity !== identity) reject('COMMON_CONFLICT_003');
      return ModelEvaluationReportSchema.parse(existing.report);
    }
    const saved = this.#history.get(input.projectId, requestId, identity);
    if (saved) return interruptedReport(saved);
    const active = this.workspace.activeProject;
    if (!active || active.projectId !== input.projectId) reject('COMMON_NOT_FOUND_002');
    if (active.databaseMode !== 'read-write') reject('PROJECT_READ_ONLY_005');
    if (
      [...this.#sessions.values()].some(
        (s) => s.report.state === 'running' || s.report.state === 'saving',
      )
    ) {
      reject('COMMON_CONFLICT_003');
    }
    const session: EvaluationSession = {
      controller: new AbortController(),
      task: this.tasks.startTask({
        taskId: requestId,
        taskType: 'model_evaluation',
        projectId: input.projectId,
        initialStage: 'preparing',
      }),
      identity,
      persistence: Promise.resolve(),
      report: {
        evaluationId: requestId,
        projectId: input.projectId,
        providerId: provider.id,
        model: provider.model,
        providerUpdatedAt: provider.updatedAt,
        fixtureSetVersion: 'chapter-adaptation-v1',
        promptId: 'worldforge.chapter',
        promptVersion: chapterPrompt.version,
        state: 'running',
        startedAt: new Date().toISOString(),
        total: 6,
        samples: [],
      },
    };
    this.#sessions.set(requestId, session);
    // Enqueue cancellation before TaskProtocol announces its terminal state. Closing a
    // project then drains this write, even when cancellation came from the global task bar.
    session.task.signal.addEventListener(
      'abort',
      () => {
        session.report = {
          ...session.report,
          state: 'cancelled',
          finishedAt: new Date().toISOString(),
        };
        session.persistence = this.#history
          .save(session.report, session.identity)
          .catch((error: unknown) => {
            session.report = { ...session.report, errorCode: evaluationError(error) };
          });
      },
      { once: true },
    );
    while (this.#sessions.size > 8) {
      const oldest = [...this.#sessions].find(
        ([, value]) => value.report.state !== 'running' && value.report.state !== 'saving',
      );
      if (!oldest) break;
      this.#sessions.delete(oldest[0]);
    }
    // Intentionally detached from the short IPC acknowledgement. Errors are reflected in the report.
    void this.#run(session, provider, credential);
    return ModelEvaluationReportSchema.parse(session.report);
  }

  list(projectId: string): ModelEvaluationReport[] {
    const records = new Map(
      this.#history
        .list(projectId)
        .map((report) => [report.evaluationId, interruptedReport(report)]),
    );
    for (const session of this.#sessions.values()) {
      if (session.report.projectId === projectId)
        records.set(session.report.evaluationId, session.report);
    }
    return [...records.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 100);
  }

  async #run(
    session: EvaluationSession,
    provider: ProviderConfig,
    credential: string | null,
  ): Promise<void> {
    const signal = AbortSignal.any([session.controller.signal, session.task.signal]);
    const timeout = setTimeout(() => session.controller.abort('timeout'), 180_000);
    try {
      await this.#history.save(session.report, session.identity);
      signal.throwIfAborted();
      const adapter = createProviderAdapter(
        { ...provider, timeoutMs: Math.min(provider.timeoutMs, 30_000) },
        credential,
      );
      for (let index = 0; index < MODEL_EVALUATION_FIXTURES.length; index += 1) {
        signal.throwIfAborted();
        this.workspace.assertActiveProject(session.report.projectId, true);
        session.task.setStage('calling_model', '正在进行模型试写');
        const fixture = MODEL_EVALUATION_FIXTURES[index]!;
        let text = '';
        let completed = false;
        let truncated = false;
        for await (const event of adapter.generate(
          modelEvaluationRequest(index, provider.model),
          signal,
        )) {
          signal.throwIfAborted();
          if (event.type === 'delta') {
            text += event.text;
            if (text.length > 20_000) reject('AI_RESPONSE_TOO_LARGE_014');
          } else if (event.type === 'completed') {
            completed = true;
            truncated = ['length', 'max_tokens', 'incomplete'].includes(event.finishReason ?? '');
          }
        }
        if (!completed) reject('AI_STREAM_INTERRUPTED_009');
        const sample = inspectSample(fixture, text, truncated);
        session.report = { ...session.report, samples: [...session.report.samples, sample] };
        await this.#history.save(session.report, session.identity);
        session.task.reportProgress(index + 1, MODEL_EVALUATION_FIXTURES.length);
      }
      signal.throwIfAborted();
      if (this.workspace.activeProject?.projectId !== session.report.projectId)
        reject('COMMON_NOT_FOUND_002');
      const samples = session.report.samples;
      const profile: ModelSupportProfile = {
        providerId: provider.id,
        model: provider.model,
        taskType: 'chapter',
        promptId: chapterPrompt.promptId,
        promptVersion: chapterPrompt.version,
        status: 'limited',
        evaluatedAt: new Date().toISOString(),
        fixtureSetVersion: 'chapter-adaptation-v1',
        metrics: {
          protocolEvidenceVersion: 1,
          protocolSampleCount: samples.length,
          protocolFixtureCount: new Set(samples.map((s) => s.id)).size,
          structuredSchemaRate: samples.filter((s) => s.schemaValid).length / samples.length,
          protocolContentPassRate: samples.filter((s) => s.contentValid).length / samples.length,
          independentQualityEvaluated: 0,
          providerConfigUpdatedAt: Date.parse(provider.updatedAt),
        },
        limitations: [
          '仅检查六个合成场景的输出格式、长度与已声明禁词；不评价文风、情节质量或长篇记忆。',
          '写作质量尚未独立评估。连接、模型或提示版本变化后需重新试写。',
        ],
      };
      // Cancellation stops new model calls; once saving begins the atomic profile write completes.
      session.task.setStage('persisting', '正在保存试写结果', { cancellable: false });
      session.report = { ...session.report, state: 'saving' };
      await this.#history.save(session.report, session.identity);
      const completed: ModelEvaluationReport = {
        ...session.report,
        state: 'completed',
        profile,
        finishedAt: new Date().toISOString(),
      };
      const saved = await this.runs.upsertModelSupport(
        randomUUID(),
        session.report.projectId,
        profile,
        { report: completed, identity: session.identity },
      );
      session.report = { ...completed, profile: saved };
      session.task.complete();
    } catch (error) {
      if (session.task.signal.aborted) {
        await session.persistence;
      } else {
        let failed: ModelEvaluationReport = {
          ...session.report,
          state: 'failed',
          finishedAt: new Date().toISOString(),
          errorCode: signal.aborted ? 'AI_REQUEST_TIMEOUT_006' : evaluationError(error),
        };
        try {
          await this.#history.save(failed, session.identity);
        } catch (storageError) {
          failed = { ...failed, errorCode: evaluationError(storageError) };
        }
        session.report = failed;
        session.task.fail(failed.errorCode ?? 'COMMON_INTERNAL_999', false);
      }
    } finally {
      clearTimeout(timeout);
    }
  }
}

function inspectSample(
  fixture: (typeof MODEL_EVALUATION_FIXTURES)[number],
  text: string,
  truncated: boolean,
): ModelEvaluationReport['samples'][number] {
  let parsed: ReturnType<typeof ChapterCandidateOutputSchema.safeParse>;
  try {
    const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(text.trim());
    parsed = ChapterCandidateOutputSchema.safeParse(JSON.parse(fence?.[1] ?? text.trim()));
  } catch {
    parsed = ChapterCandidateOutputSchema.safeParse(null);
  }
  const issues: string[] = [];
  if (!parsed.success) issues.push('未返回可读取的正文段落。');
  if (truncated) issues.push('回复被截断。');
  const content = parsed.success ? parsed.data.blocks.map((b) => b.content).join('\n') : '';
  if (parsed.success && (content.trim().length < 160 || parsed.data.blocks.length < 2))
    issues.push('正文过短或缺少分段。');
  if ('forbidden' in fixture && content.includes(fixture.forbidden))
    issues.push('出现要求保密的内容。');
  return {
    id: fixture.id,
    label: fixture.label,
    schemaValid: parsed.success && !truncated,
    contentValid: parsed.success && issues.length === 0,
    characters: content.length,
    excerpt: content.slice(0, 1_200),
    issues,
  };
}

function evaluationError(error: unknown): ErrorCode {
  const result = ErrorCodeSchema.safeParse(
    error && typeof error === 'object' && 'code' in error ? error.code : null,
  );
  return result.success ? result.data : 'COMMON_INTERNAL_999';
}

/** A previous process cannot still be running. Preserve its last samples, never resume calls. */
function interruptedReport(report: ModelEvaluationReport): ModelEvaluationReport {
  return report.state === 'running' || report.state === 'saving'
    ? { ...report, state: 'failed', errorCode: 'AI_STREAM_INTERRUPTED_009' }
    : report;
}
