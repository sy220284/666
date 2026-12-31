import { useState, useEffect, useRef } from 'react';
import {
  ChapterWorkflowRecordSchema,
  type ChapterQueue,
  type GenerationRun,
  type ProviderSummary,
} from '@worldforge/contracts';
import type { ChapterWorkflowPanelProps } from './chapter-workflow-props.js';
import { ChapterWorkflowSession, workflowProviderBinding } from './chapter-workflow-controller.js';

class QueueNotice extends Error {}
type Plan = { queue: ChapterQueue; provider: ProviderSummary; titles: string[]; resumed?: boolean };
type Input = ChapterWorkflowPanelProps;

export async function prepareQueue(
  props: Input,
  count: number,
  provider: ProviderSummary,
  prior?: GenerationRun,
  retryOf?: string,
): Promise<Plan> {
  const { bridge, projectId, chapterId } = props;
  const receipt = prior?.chapterWorkflow;
  const saved = receipt?.queue;
  if (
    saved &&
    (prior?.providerId !== provider.id ||
      JSON.stringify(receipt.providerBinding) !== JSON.stringify(workflowProviderBinding(provider)))
  )
    throw new QueueNotice('原连接已变化，请重新规划。');
  if (!(await props.flush())) throw new QueueNotice('请先保存当前稿。');
  const structure = await bridge.planning.listStructure(projectId, { mode: 'share' });
  if (structure.state !== 'success') throw new QueueNotice('无法读取目录。');
  const all = structure.data.volumes.flatMap((v) => v.chapters);
  const start = all.findIndex((c) => c.id === (saved?.entries[0]?.chapterId ?? chapterId));
  const size = saved?.entries.length ?? count;
  if (start < 0 || start + size > all.length)
    throw new QueueNotice('连续章节不足，请调整数量或起始章节。');
  const titles: string[] = [];
  const entries: ChapterQueue['entries'] = [];
  for (const chapter of all.slice(start, start + size)) {
    const previous = saved?.entries[entries.length];
    if (
      !chapter.activeDraftId ||
      chapter.finalVersionId ||
      (previous && previous.chapterId !== chapter.id)
    )
      throw new QueueNotice('目录已变化、存在定稿或缺少当前稿，请核对章节。');
    const draft = await bridge.draft.open({ projectId, chapterId: chapter.id }, { mode: 'share' });
    const beats = await bridge.planning.listSceneBeats(
      { projectId, chapterId: chapter.id },
      { mode: 'share' },
    );
    if (
      draft.state !== 'success' ||
      draft.data.draftId !== chapter.activeDraftId ||
      beats.state !== 'success' ||
      !beats.data.beats.length ||
      beats.data.beats.length > 64
    )
      throw new QueueNotice(
        '每章需要可读取的当前稿和 1 至 64 个场景，请核对「' + chapter.title + '」。',
      );
    const scenes = beats.data.beats.map(({ id, updatedAt }) => ({ id, updatedAt }));
    const entry = {
      workflowId: previous?.workflowId ?? globalThis.crypto.randomUUID(),
      chapterId: chapter.id,
      draftId: draft.data.draftId,
      revision: draft.data.revision,
      scenes,
    };
    if (previous && JSON.stringify(previous) !== JSON.stringify(entry))
      throw new QueueNotice('排队后草稿或场景已变化，请复核旧建议稿。');
    entries.push(entry);
    titles.push(chapter.title + ' · ' + scenes.length + ' 场 · 稿件修订 ' + entry.revision);
  }
  const queue = ChapterWorkflowRecordSchema.shape.queue.unwrap().parse(
    saved ?? {
      ...(retryOf ? { retryOf } : {}),
      entries,
      targetCharacters: props.intent.targetCharacters,
      targetLanguage: props.intent.targetLanguage,
    },
  );
  return { queue, provider, titles, resumed: Boolean(saved) };
}

export async function runQueue(
  props: Input,
  plan: Plan,
  signal: AbortSignal,
  notify: (message: string) => void,
) {
  const { bridge, projectId } = props;
  const { queue, provider, titles } = plan;
  for (const [i, entry] of queue.entries.entries()) {
    if (signal.aborted) return;
    if (entry.chapterId === queue.skipChapterId) continue;
    const chapterId = entry.chapterId;
    const status = (message: string) =>
      notify(i + 1 + ' / ' + queue.entries.length + ' · ' + titles[i] + ' · ' + message);
    status('正在核对已有任务…');
    const history = await bridge.generation.listRuns({ projectId, chapterId });
    if (signal.aborted) return;
    if (history.state !== 'success') throw new QueueNotice('无法核对已有任务，未重复发起。');
    const runs = history.data.runs.filter(
      (run) => run.chapterWorkflow?.workflowId === entry.workflowId,
    );
    const session = new ChapterWorkflowSession({
      bridge,
      projectId,
      chapterId,
      queue,
      provider,
      flush: props.flush,
      onChange: (s) => status(s.message),
      onCandidate: (id) => {
        if (chapterId === props.chapterId && !signal.aborted) props.onCandidate(id);
      },
    });
    const stop = () => void session.stop();
    signal.addEventListener('abort', stop, { once: true });
    try {
      if (runs.length) await session.resume(runs);
      else
        await session.start(
          {
            runType: 'chapter',
            targetLanguage: queue.targetLanguage,
            targetCharacters: queue.targetCharacters,
            styleInstructions: [],
            source: {
              sourceType: 'canonical_scene_beats',
              sceneBeatIds: entry.scenes.map((s) => s.id),
            },
          },
          0,
        );
      if (signal.aborted || session.snapshot.status !== 'review') return;
      if (
        queue.pauseBetween &&
        !runs.some((r) => r.chapterWorkflow?.phase === 'review' && r.status === 'succeeded') &&
        queue.entries.slice(i + 1).some((e) => e.chapterId !== queue.skipChapterId)
      ) {
        status(
          '本章已复审。请先查看建议稿，确认后点击「核对并恢复队列」。采纳或丢弃后需重新规划。',
        );
        return;
      }
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }
  notify('队列复审完成。请进入各章审阅建议稿，前章有变动时请重新核对后章。');
}

export function QueuePanel({
  input,
  providerId,
  history,
  onLock,
}: {
  input: Input;
  providerId: string;
  history: readonly GenerationRun[];
  onLock: (busy: boolean) => void;
}) {
  const [unitCost, setUnitCost] = useState('');
  const [count, setCount] = useState(2);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState<GenerationRun>();
  const [selectedRun, selectRun] = useState('');
  const records = recent
    ? [
        recent,
        ...history.filter(
          (r) => r.chapterWorkflow?.workflowId !== recent.chapterWorkflow?.workflowId,
        ),
      ]
    : history;
  const prior = records.find((r) => r.runId === selectedRun) ?? records[0];
  const active = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const leave = () => active.current?.abort();
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', leave);
      window.addEventListener('offline', leave);
    }
    return () => {
      alive.current = false;
      leave();
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', leave);
        window.removeEventListener('offline', leave);
      }
    };
  }, []);
  const operate = async (action: 'preview' | 'resume' | 'run' | 'retry') => {
    if (active.current || input.disabled) return;
    const controller = new AbortController();
    active.current = controller;
    const signal = controller.signal;
    setBusy(true);
    onLock(true);
    input.onBusy(true);
    setMessage('正在核对队列…');
    try {
      if (action === 'run' && plan) {
        setPlan(null);
        await runQueue(input, plan, signal, (m) => {
          if (!signal.aborted) setMessage(m);
        });
        if (alive.current) {
          const result = await input.bridge.generation.listRuns({
            projectId: input.projectId,
            chapterId: plan.queue.entries[0]!.chapterId,
          });
          if (alive.current && result.state === 'success') {
            selectRun('');
            setRecent(
              result.data.runs.find(
                (r) => r.chapterWorkflow?.workflowId === plan.queue.entries[0]!.workflowId,
              ),
            );
          }
          if (alive.current) await input.onRefresh();
        }
      } else {
        setPlan(null);
        const saved = action === 'resume' ? prior : undefined;
        const provider = input.providers.find((p) => p.id === (saved?.providerId ?? providerId));
        if (!provider?.credentialConfigured) throw new QueueNotice('请选择可用连接。');
        const next =
          action === 'retry' && prior
            ? await prepareQueue(input, 1, provider, undefined, prior.runId)
            : await prepareQueue(input, count, provider, saved);
        if (!signal.aborted) {
          setPlan(next);
          setMessage(
            next.queue.retryOf
              ? '仅重跑本章，按当前场景重新生成和复审，另计费。原队列保持停止，原有建议稿保留。'
              : '请确认下列范围和调用上限。',
          );
        }
      }
    } catch (error) {
      if (alive.current)
        setMessage(
          error instanceof QueueNotice ? error.message : '操作已停止，请核对任务记录后再继续。',
        );
    } finally {
      active.current = null;
      if (alive.current) {
        if (signal.aborted)
          setMessage('已停止后续任务。请核对当前请求状态，重新打开起始章节可恢复已记录的队列。');
        setBusy(false);
        onLock(false);
        input.onBusy(false);
      }
    }
  };
  const calls = plan
    ? (plan.queue.entries.length - Number(Boolean(plan.queue.skipChapterId))) * 2
    : 0;
  const update = (patch: Partial<ChapterQueue>) => {
    if (plan && !plan.resumed) setPlan({ ...plan, queue: { ...plan.queue, ...patch } });
  };
  return (
    <details>
      <summary>连续章节队列</summary>
      <p>
        从本章起，按目录逐章使用全部场景，每章生成和复审各一次。默认各章独立，可在预览时选择衔接前章，不使用本章的临时素材、引用或风格补充。离开或断网即停止后续调用。
      </p>
      <label>
        章节数
        <select
          disabled={busy || input.disabled}
          value={count}
          onChange={(e) => {
            setCount(Number(e.currentTarget.value));
            setPlan(null);
          }}
        >
          {[2, 3, 4, 5].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={busy || input.disabled}
        onClick={() => void operate('preview')}
      >
        预览新队列
      </button>
      {records.length > 0 && (
        <label>
          本章参与的最近队列
          <select
            disabled={busy || input.disabled}
            value={prior?.runId ?? ''}
            onChange={(e) => {
              selectRun(e.currentTarget.value);
              setPlan(null);
              setMessage('');
            }}
          >
            {records.map((r) => (
              <option key={r.runId} value={r.runId}>
                {new Date(r.createdAt).toLocaleString('zh-CN')} ·{' '}
                {r.chapterWorkflow?.queue?.entries.length} 章 · {r.actualModel}{' '}
                {r.status === 'failed' ? '本章失败' : r.status === 'cancelled' ? '本章取消' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {prior?.chapterWorkflow?.phase === 'chapter' &&
        (prior.status === 'failed' || prior.status === 'cancelled') && (
          <button
            type="button"
            disabled={busy || input.disabled || !providerId}
            onClick={() => void operate('retry')}
          >
            预览单章重跑
          </button>
        )}
      {prior?.chapterWorkflow?.queue && (
        <button
          type="button"
          disabled={busy || input.disabled}
          onClick={() => void operate('resume')}
        >
          核对并恢复队列
        </button>
      )}
      {busy && (
        <button type="button" onClick={() => active.current?.abort()}>
          暂停队列
        </button>
      )}
      <p role="status">{message}</p>
      {plan && (
        <section>
          <label>
            <input
              type="checkbox"
              disabled={plan.resumed || !!plan.queue.retryOf}
              checked={!!plan.queue.carryPrevious}
              onChange={(e) => update({ carryPrevious: e.currentTarget.checked })}
            />
            衔接前章（向所选连接发送上一章未采纳建议稿末尾最多 1,600
            字符，仅作参考，跳过章节后断开）
          </label>
          <label>
            <input
              type="checkbox"
              disabled={plan.resumed || !!plan.queue.retryOf}
              checked={!!plan.queue.pauseBetween}
              onChange={(e) => update({ pauseBetween: e.currentTarget.checked })}
            />
            每章复审后暂停，逐章确认继续
          </label>
          <label>
            跳过一章
            <select
              disabled={plan.resumed || !!plan.queue.retryOf}
              value={plan.queue.skipChapterId ?? ''}
              onChange={(e) => update({ skipChapterId: e.currentTarget.value || undefined })}
            >
              <option value="">不跳过</option>
              {plan.queue.entries.slice(1).map((item, i) => (
                <option key={item.chapterId} value={item.chapterId}>
                  {plan.titles[i + 1]}
                </option>
              ))}
            </select>
          </label>
          <ol>
            {plan.titles.map((title, i) => (
              <li key={plan.queue.entries[i]!.chapterId}>
                {plan.queue.entries[i]!.chapterId === plan.queue.skipChapterId ? '跳过 · ' : ''}
                {title}
              </li>
            ))}
          </ol>
          <p>
            {plan.provider.name} · {plan.provider.model} · 每章目标 {plan.queue.targetCharacters} 字
            · 整个队列最多 {calls}{' '}
            次模型调用，按连接计费。恢复时核对已有结果，不自动重试失败的正文。可在失败章节单独运行创作流程。
          </p>
          <label>
            平均每次调用预估费用（元）
            <input
              type="number"
              min="0"
              step="0.01"
              value={unitCost}
              onChange={(e) => setUnitCost(e.currentTarget.value)}
            />
          </label>
          <p>
            {unitCost && Number(unitCost) >= 0 && Number.isFinite(Number(unitCost) * calls)
              ? '按整批满次数估算约 ' +
                (Number(unitCost) * calls).toFixed(2) +
                ' 元，实际以服务商账单为准。'
              : '填写历史均价可估算整批费用。'}
          </p>
          <button
            type="button"
            disabled={busy || input.disabled}
            onClick={() => void operate('run')}
          >
            确认运行队列
          </button>
          <button type="button" onClick={() => setPlan(null)}>
            取消
          </button>
        </section>
      )}
    </details>
  );
}
