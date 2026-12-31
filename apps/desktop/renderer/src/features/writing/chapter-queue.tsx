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
type Plan = { queue: ChapterQueue; provider: ProviderSummary; titles: string[] };
type Input = ChapterWorkflowPanelProps;

export async function prepareQueue(
  props: Input,
  count: number,
  provider: ProviderSummary,
  prior?: GenerationRun,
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
      entries,
      targetCharacters: props.intent.targetCharacters,
      targetLanguage: props.intent.targetLanguage,
    },
  );
  return { queue, provider, titles };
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
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }
  notify('队列复审完成。请进入各章审阅建议稿，前章有变动时请重新核对后章。');
}

export function QueuePanel({
  input,
  providerId,
  prior,
  onLock,
}: {
  input: Input;
  providerId: string;
  prior: GenerationRun | undefined;
  onLock: (busy: boolean) => void;
}) {
  const [count, setCount] = useState(2);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState<GenerationRun>();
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
  const operate = async (action: 'preview' | 'resume' | 'run') => {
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
          if (alive.current && result.state === 'success')
            setRecent(
              result.data.runs.find(
                (r) => r.chapterWorkflow?.workflowId === plan.queue.entries[0]!.workflowId,
              ),
            );
          if (alive.current) await input.onRefresh();
        }
      } else {
        setPlan(null);
        const saved = action === 'resume' ? (recent ?? prior) : undefined;
        const provider = input.providers.find((p) => p.id === (saved?.providerId ?? providerId));
        if (!provider?.credentialConfigured) throw new QueueNotice('请选择可用连接。');
        const next = await prepareQueue(input, count, provider, saved);
        if (!signal.aborted) {
          setPlan(next);
          setMessage('请确认下列范围和调用上限。');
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
  return (
    <details>
      <summary>连续章节队列</summary>
      <p>
        从本章起，按目录逐章使用全部场景，每章生成和复审各一次。各章独立，不传递未采纳的正文，不使用本章的临时素材、引用或风格补充。离开或断网即停止后续调用。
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
      {(recent ?? prior)?.chapterWorkflow?.queue && (
        <button
          type="button"
          disabled={busy || input.disabled}
          onClick={() => void operate('resume')}
        >
          核对并恢复上次队列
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
          <ol>
            {plan.titles.map((title, i) => (
              <li key={plan.queue.entries[i]!.chapterId}>{title}</li>
            ))}
          </ol>
          <p>
            {plan.provider.name} · {plan.provider.model} · 每章目标 {plan.queue.targetCharacters} 字
            · 整个队列最多 {plan.queue.entries.length * 2}{' '}
            次模型调用，按连接计费。恢复时核对已有结果，不自动重试失败的正文。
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
