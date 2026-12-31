import { QueuePanel } from './chapter-queue.js';
import { useEffect, useRef, useState } from 'react';
import type { GenerationIntent, GenerationRun, ProviderSummary } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import {
  ChapterWorkflowSession,
  workflowRuns,
  workflowUsage,
  type ChapterWorkflowSnapshot,
} from './chapter-workflow-controller.js';

export interface ChapterWorkflowPanelProps {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly intent: Extract<GenerationIntent, { runType: 'chapter' }>;
  readonly providers: readonly ProviderSummary[];
  readonly currentProviderId: string;
  readonly disabled: boolean;
  readonly flush: () => Promise<boolean>;
  readonly onBusy: (value: boolean) => void;
  readonly onCandidate: (id: string) => void;
  readonly onRun: (run: GenerationRun) => void;
  readonly onRefresh: () => Promise<unknown>;
}
export function ChapterWorkflowPanel(props: ChapterWorkflowPanelProps) {
  const [maxRepairRounds, setMaxRepairRounds] = useState(0);
  const [providerId, setProviderId] = useState(props.currentProviderId);
  const [confirmation, setConfirmation] = useState<'new' | 'resume' | null>(null);
  const [busy, setBusy] = useState(false);
  const [queueBusy, setQueueBusy] = useState(false);
  const [previousQueue, setPreviousQueue] = useState<GenerationRun>();
  const starting = useRef(false);
  const [historyError, setHistoryError] = useState('');
  const [snapshot, setSnapshot] = useState<ChapterWorkflowSnapshot | null>(null);
  const [recoverable, setRecoverable] = useState<readonly GenerationRun[]>([]);
  const session = useRef<ChapterWorkflowSession | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const leave = () => {
      void session.current?.stop();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', leave);
      window.addEventListener('offline', leave);
    }
    void props.bridge.generation
      .listRuns({ projectId: props.projectId, chapterId: props.chapterId })
      .then((outcome) => {
        if (!mounted.current) return;
        if (outcome.state !== 'success') {
          setHistoryError('上次流程暂时无法读取，可在建议稿列表查看已保存的结果。');
          return;
        }
        setPreviousQueue(
          outcome.data.runs
            .filter((r) => r.chapterWorkflow?.queue)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0],
        );
        const latestRun = outcome.data.runs
          .filter((run) => run.chapterWorkflow && !run.chapterWorkflow.queue)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        if (latestRun?.chapterWorkflow)
          setRecoverable(
            workflowRuns(
              outcome.data.runs.filter(
                (run) => run.chapterWorkflow?.workflowId === latestRun.chapterWorkflow!.workflowId,
              ),
            ),
          );
      })
      .catch(() => {
        if (mounted.current)
          setHistoryError('上次流程暂时无法读取，可在建议稿列表查看已保存的结果。');
      });
    return () => {
      mounted.current = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', leave);
        window.removeEventListener('offline', leave);
      }
      void session.current?.stop();
      latest.current.onBusy(false);
    };
  }, [props.bridge, props.projectId, props.chapterId]);
  const prior = recoverable[0];
  const selectedId = confirmation === 'resume' ? prior?.providerId : providerId;
  const provider = props.providers.find((item) => item.id === selectedId);
  const limit =
    confirmation === 'resume' ? (prior?.chapterWorkflow?.maxRepairRounds ?? 0) : maxRepairRounds;
  const launch = async () => {
    if (
      queueBusy ||
      starting.current ||
      busy ||
      props.disabled ||
      !provider?.credentialConfigured ||
      !confirmation
    )
      return;
    starting.current = true;
    const resume = confirmation === 'resume';
    setConfirmation(null);
    setBusy(true);
    props.onBusy(true);
    const controller = new ChapterWorkflowSession({
      bridge: props.bridge,
      projectId: props.projectId,
      chapterId: props.chapterId,
      provider,
      flush: props.flush,
      onChange: (state) => {
        if (mounted.current) setSnapshot(state);
      },
      onCandidate: (id) => {
        if (mounted.current) latest.current.onCandidate(id);
      },
      onRun: (run) => {
        if (mounted.current) latest.current.onRun(run);
      },
    });
    session.current = controller;
    try {
      if (resume) await controller.resume(recoverable);
      else await controller.start(props.intent, maxRepairRounds);
    } finally {
      starting.current = false;
      if (mounted.current) {
        setBusy(false);
        setRecoverable(controller.snapshot.runs);
        props.onBusy(false);
        try {
          await props.onRefresh();
        } catch {
          if (mounted.current) setHistoryError('列表刷新未完成，可重新打开建议稿查看本次结果。');
        }
      }
    }
  };
  const runs = snapshot?.runs ?? recoverable;
  const usage = workflowUsage(runs);
  const last = workflowRuns(runs).at(-1);
  const bound = last?.chapterWorkflow;
  const resultCandidateId =
    snapshot?.candidateId ??
    last?.resultRefs.find((ref) => ref.resultType === 'candidate')?.resultId ??
    bound?.sourceCandidateId;
  const remaining = bound ? Math.max(0, 2 + 2 * bound.maxRepairRounds - runs.length) : 0;
  const reviews = runs.filter((run) => run.chapterWorkflow?.phase === 'review').length;
  const resumable = Boolean(
    (!bound || reviews < 1 + bound.maxRepairRounds) &&
    snapshot?.status !== 'review' &&
    last &&
    remaining &&
    !(last.status === 'succeeded' && bound?.phase === 'review' && bound.maxRepairRounds === 0),
  );
  return (
    <section className="feature-card" data-chapter-workflow>
      <h4>生成并复审</h4>
      <div className="inline-actions">
        <label>
          本次连接
          <select
            data-workflow-provider
            value={providerId}
            disabled={queueBusy || busy || props.disabled}
            onChange={(event) => setProviderId(event.target.value)}
          >
            <option value="">请选择连接</option>
            {props.providers.map((item) => (
              <option key={item.id} value={item.id} disabled={!item.credentialConfigured}>
                {item.name} · {item.model}
              </option>
            ))}
          </select>
        </label>
        <label>
          局部返修
          <select
            data-workflow-rounds
            value={maxRepairRounds}
            disabled={queueBusy || busy || props.disabled}
            onChange={(event) => setMaxRepairRounds(Number(event.target.value))}
          >
            <option value={0}>只复审，由我修改</option>
            <option value={1}>最多 1 轮</option>
            <option value={2}>最多 2 轮</option>
          </select>
        </label>
        <button
          type="button"
          data-prepare-chapter-workflow
          disabled={queueBusy || busy || props.disabled || !providerId}
          onClick={() => setConfirmation('new')}
        >
          生成并复审
        </button>
        {resumable ? (
          <button
            type="button"
            data-resume-chapter-workflow
            disabled={queueBusy || busy || props.disabled}
            onClick={() => setConfirmation('resume')}
          >
            继续上次流程
          </button>
        ) : null}
        {busy ? (
          <button
            type="button"
            data-stop-chapter-workflow
            onClick={() => void session.current?.stop()}
          >
            暂停流程
          </button>
        ) : null}
      </div>
      <QueuePanel
        input={{ ...props, disabled: props.disabled || busy || Boolean(confirmation) }}
        providerId={providerId}
        prior={previousQueue}
        onLock={setQueueBusy}
      />
      {confirmation ? (
        <div role="group" aria-label="确认本次创作流程" data-workflow-confirmation>
          <p>
            {provider ? `${provider.name} · ${provider.model}` : '原连接不可用'}。
            {confirmation === 'new'
              ? `正文 1 次、复审最多 ${1 + limit} 次、返修最多 ${limit} 次，共不超过 ${2 + 2 * limit} 次模型调用。`
              : `沿用上次设置：正文总计最多 1 次、复审最多 ${1 + limit} 次、返修最多 ${limit} 次；本次还可调用最多 ${remaining} 次。`}
          </p>
          <p>
            {provider?.protocol === 'openai_compatible' && provider.options.chatgptPlan
              ? '使用 ChatGPT 套餐额度。'
              : '使用所选连接的额度或计费方式。'}{' '}
            不会自动切换连接。
          </p>
          <p>
            {confirmation === 'new'
              ? props.intent.source.sourceType === 'skeleton_candidate'
                ? '按所选章节骨架写作。'
                : props.intent.source.sourceType === 'canonical_scene_beats'
                  ? '按本章已确认场景写作。'
                  : `本章目标：${props.intent.source.chapterGoal}`
              : '从已保存的建议稿继续。'}{' '}
            只返修有原句和依据的问题；最后由你审阅采用。
          </p>
          <div className="inline-actions">
            <button
              type="button"
              className="primary-button"
              data-confirm-chapter-workflow
              disabled={queueBusy || busy || !provider?.credentialConfigured}
              onClick={() => void launch()}
            >
              确认开始
            </button>
            <button type="button" onClick={() => setConfirmation(null)}>
              取消
            </button>
          </div>
        </div>
      ) : null}
      {historyError ? <p role="status">{historyError}</p> : null}
      {snapshot?.message ? (
        <p role="status" aria-live="polite" data-workflow-status>
          {snapshot.message}
        </p>
      ) : null}
      {usage.requests ? (
        <p data-workflow-usage>
          已调用 {usage.requests} 次 · 已报告输入 {usage.inputTokens}、输出 {usage.outputTokens}{' '}
          词元{usage.unknownInput || usage.unknownOutput ? '（部分请求未报告完整用量）' : ''}
        </p>
      ) : null}
      {last ? (
        <button
          type="button"
          data-workflow-result
          onClick={() => {
            props.onRun(last);
            if (resultCandidateId) props.onCandidate(resultCandidateId);
          }}
        >
          查看本次结果
        </button>
      ) : null}
    </section>
  );
}
