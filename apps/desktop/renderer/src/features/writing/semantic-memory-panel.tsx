import { useEffect, useRef, useState } from 'react';
import {
  memoryIntentKey,
  type GenerationIntent,
  type GenerationRun,
  type MemoryRecallPreview,
  type MemoryRecallResult,
  type MemoryRecallSelection,
  type ProviderSummary,
} from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';

type Props = {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly providers: readonly ProviderSummary[];
  readonly providerId: string;
  readonly readOnly?: boolean | undefined;
  readonly intent: Extract<GenerationIntent, { runType: 'chapter' }>;
  readonly onSelect?: ((value: MemoryRecallSelection | undefined) => void) | undefined;
};
export function SemanticMemoryPanel(props: Props) {
  return <MemoryPanel key={memoryIntentKey(props.intent)} {...props} />;
}
function MemoryPanel({
  bridge,
  projectId,
  chapterId,
  providers,
  providerId,
  intent,
  onSelect,
  readOnly = false,
}: Props) {
  const [query, setQuery] = useState('');
  const [rangeStart, setRangeStart] = useState(1);
  const [rangeEnd, setRangeEnd] = useState(20);
  const [selectedProvider, setSelectedProvider] = useState(providerId);
  const [preview, setPreview] = useState<MemoryRecallPreview | null>(null);
  const [result, setResult] = useState<MemoryRecallResult | null>(null);
  const [run, setRun] = useState<GenerationRun | null>(null);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const alive = useRef(true);
  const requestEpoch = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      requestEpoch.current += 1;
    };
  }, []);
  const running = run?.status === 'queued' || run?.status === 'running';
  const runId = run?.runId;
  const provider = providers.find((item) => item.id === selectedProvider);
  const [local, setLocal] = useState(false);
  const prepare = async (offset = 0, offline = false) => {
    if (!query.trim()) return;
    const epoch = ++requestEpoch.current;
    setPending(true);
    setLocal(offline);
    setPreview(null);
    setResult(null);
    setSelection(new Set());
    onSelect?.(undefined);
    try {
      const value = await bridge.storyKnowledge.project(
        {
          view: 'memory_recall_preview',
          ...(offline ? { offline: true } : {}),
          projectId,
          chapterId,
          scope: {
            query: query.trim(),
            intentKey: memoryIntentKey(intent),
            rangeStart,
            rangeEnd,
            offset,
            maxCharacters: 12000,
          },
        },
        { mode: 'replace', laneKey: 'memory-preview:' + projectId },
      );
      if (!alive.current || epoch !== requestEpoch.current) return;
      if (value.state === 'success' && value.data.view === 'memory_recall_preview') {
        setPreview(value.data.preview);
        setStatus(
          offline
            ? value.data.preview.passages.length
              ? '已在本机按词典别名和字词相关度排序。'
              : '所选前文没有匹配的定稿片段。'
            : value.data.preview.passages.length
              ? '请先检查本次将发送的原文。'
              : '这段范围没有可用的前文定稿。',
        );
      } else
        setStatus(value.state === 'failure' ? authorErrorSummary(value.error) : '范围预览已取消。');
    } catch {
      if (alive.current) setStatus('无法读取前文，请重新选择范围。');
    } finally {
      if (alive.current && epoch === requestEpoch.current) setPending(false);
    }
  };
  const start = async () => {
    if (
      local ||
      readOnly ||
      !preview ||
      !provider ||
      !preview.passages.length ||
      pending ||
      running
    )
      return;
    setPending(true);
    setResult(null);
    setSelection(new Set());
    onSelect?.(undefined);
    try {
      const value = await bridge.generation.start(
        {
          projectId,
          chapterId,
          scopeType: 'chapter',
          scopeId: chapterId,
          providerId: provider.id,
          baseDraftId: null,
          baseDraftRevision: null,
          researchReferences: [],
          intent: {
            runType: 'validate',
            memoryRecall: {
              ...preview.scope,
              expectedSnapshotHash: preview.snapshotHash,
              authorApproved: true,
            },
          },
        },
        { mode: 'reject', laneKey: 'memory-start:' + projectId },
      );
      if (!alive.current) {
        if (value.state === 'success')
          await bridge.generation.cancel({ projectId, runId: value.data.run.runId });
        return;
      }
      if (value.state === 'success') {
        setRun(value.data.run);
        setStatus('正在查找，只有这批预览原文会发送给所选模型。');
      } else
        setStatus(value.state === 'failure' ? authorErrorSummary(value.error) : '查找未启动。');
    } catch {
      if (alive.current) setStatus('查找未启动，请检查连接。');
    } finally {
      if (alive.current) setPending(false);
    }
  };
  useEffect(() => {
    if (!runId || !running) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const value = await bridge.generation.getRun(projectId, runId);
        if (cancelled) return;
        if (value.state !== 'success') {
          setStatus('读取进度失败，请在任务列表查看。');
          return;
        }
        if (value.data.status === 'queued' || value.data.status === 'running') {
          setRun(value.data);
          timer = setTimeout(() => void poll(), 750);
          return;
        }
        if (value.data.status !== 'succeeded') {
          setRun(value.data);
          setStatus(
            value.data.status === 'cancelled' ? '已取消。' : '本次查找失败，未加入任何引用。',
          );
          return;
        }
        const read = await bridge.storyKnowledge.project({
          view: 'memory_recall_result',
          projectId,
          chapterId,
          runId: runId,
        });
        if (cancelled) return;
        setRun(value.data);
        if (
          read.state === 'success' &&
          read.data.view === 'memory_recall_result' &&
          read.data.result
        ) {
          setResult(read.data.result);
          setStatus(
            read.data.result.status === 'stale'
              ? '前文已改动，请重新查找。'
              : read.data.result.evidence.length
                ? '请核对原文，再勾选本次需要引用的片段。'
                : '这批片段没有找到相关线索，可检查下一批或更换范围。',
          );
        } else setStatus('未取得查找结果，请重新读取。');
      } catch {
        if (!cancelled) setStatus('读取进度失败，请在任务列表查看。');
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [bridge, projectId, chapterId, runId, running]);
  const change = () => {
    setPreview(null);
    setResult(null);
    setRun(null);
    setSelection(new Set());
    onSelect?.(undefined);
  };
  return (
    <details data-semantic-memory>
      <summary>AI 查找前文</summary>
      <p>每次只查选中的前文，最多返回8条原文。</p>
      <label>
        要找什么
        <input
          maxLength={500}
          value={query}
          disabled={pending || running}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            change();
          }}
        />
      </label>
      <fieldset disabled={pending || running}>
        <legend>前文章节顺序（每次最多100章）</legend>
        <label>
          从
          <input
            type="number"
            min={1}
            max={100000}
            value={rangeStart}
            onChange={(event) => {
              setRangeStart(event.currentTarget.valueAsNumber);
              change();
            }}
          />
        </label>
        <label>
          到
          <input
            type="number"
            min={rangeStart}
            max={rangeStart + 99}
            value={rangeEnd}
            onChange={(event) => {
              setRangeEnd(event.currentTarget.valueAsNumber);
              change();
            }}
          />
        </label>
      </fieldset>
      <button
        type="button"
        disabled={
          pending ||
          running ||
          !query.trim() ||
          !Number.isInteger(rangeStart) ||
          rangeStart < 1 ||
          !Number.isInteger(rangeEnd) ||
          rangeEnd < rangeStart ||
          rangeEnd - rangeStart >= 100
        }
        onClick={() => void prepare(0, true)}
      >
        离线查找前文
      </button>
      <small>
        按作品词典中的别名、同义词和字词匹配排序，最多展示 8 条。不会调用模型或自动引用。
      </small>
      <button
        type="button"
        disabled={
          pending ||
          running ||
          !query.trim() ||
          !Number.isInteger(rangeStart) ||
          rangeStart < 1 ||
          !Number.isInteger(rangeEnd) ||
          rangeEnd < rangeStart ||
          rangeEnd - rangeStart >= 100
        }
        onClick={() => void prepare()}
      >
        预览本次范围
      </button>
      {preview && local ? (
        <section aria-label="离线前文结果">
          <p>
            已查 {preview.finalizedChapterCount} 章定稿，共 {preview.totalPassages}{' '}
            段。按原词、词典、人物别名及所选定稿中的关系排序，最多显示 8 段原文快照。
          </p>
          {!preview.passages.length && <p>没有匹配的定稿片段，请尝试其他词或扩大章节范围。</p>}
          {preview.passages.map((p) => (
            <blockquote key={p.id}>
              <strong>
                第{p.chapterPosition}章 · {p.chapterTitle}
              </strong>
              <p>{p.text}</p>
            </blockquote>
          ))}
        </section>
      ) : preview ? (
        <>
          <p>
            本章之前共{preview.priorChapterCount}章，所选范围有{preview.finalizedChapterCount}
            章定稿。本批{preview.passages.length}/{preview.totalPassages}段，共
            {preview.sentCharacters}字。
            {preview.nextOffset !== null ? '还有未检查的片段。' : '本范围片段已到末尾。'}
          </p>
          <details>
            <summary>将发送的原文</summary>
            {preview.passages.map((p) => (
              <blockquote key={p.id}>
                <strong>
                  第{p.chapterPosition}章 · {p.chapterTitle}
                </strong>
                <p>{p.text}</p>
              </blockquote>
            ))}
          </details>
          <label>
            本次使用
            <select
              value={selectedProvider}
              disabled={pending || running}
              onChange={(event) => setSelectedProvider(event.currentTarget.value)}
            >
              <option value="">请选择连接</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.model}
                </option>
              ))}
            </select>
          </label>
          <p>
            额外调用1次，按所选连接计入用量。输出预算按1600词元估算；套餐上限按平台规则。不修改正文或设定。
          </p>
          <button
            type="button"
            disabled={readOnly || pending || running || !provider || !preview.passages.length}
            onClick={() => void start()}
          >
            确认发送并查找
          </button>
          {preview.nextOffset !== null ? (
            <button
              type="button"
              disabled={pending || running}
              onClick={() => void prepare(preview.nextOffset!)}
            >
              预览下一批
            </button>
          ) : null}
        </>
      ) : null}
      {running && run ? (
        <button
          type="button"
          onClick={() => void bridge.generation.cancel({ projectId, runId: run.runId })}
        >
          停止查找
        </button>
      ) : null}
      <p role="status">{status}</p>
      {run ? (
        <p>
          本次用量：输入{run.inputTokens ?? '尚未报告'} · 输出{run.outputTokens ?? '尚未报告'}词元
        </p>
      ) : null}
      {result?.status === 'current' ? (
        <>
          {result.evidence.map((item) => (
            <label key={item.id}>
              <input
                type="checkbox"
                checked={selection.has(item.id)}
                onChange={(event) => {
                  const next = new Set(selection);
                  if (event.currentTarget.checked) next.add(item.id);
                  else next.delete(item.id);
                  setSelection(next);
                  onSelect?.(undefined);
                }}
              />
              {item.chapterTitle}
              <blockquote>{item.quote}</blockquote>
            </label>
          ))}
          <button
            type="button"
            disabled={!onSelect || !selection.size}
            onClick={() => {
              onSelect?.({ runId: result.runId, evidenceIds: [...selection] });
              setStatus('已选为本次引用；生成前会再次核对原文版本。');
            }}
          >
            用于本次写作
          </button>
        </>
      ) : null}
    </details>
  );
}
