import { useEffect, useRef, useState } from 'react';
import type { MemoryRecallResult } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';

/** Persisted, read-only result. Opening this never starts or retries a model request. */
export function MemoryRecallReceipt({
  bridge,
  projectId,
  chapterId,
  runId,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly runId: string;
}) {
  const [result, setResult] = useState<MemoryRecallResult | null>(null);
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const [usage, setUsage] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const read = async () => {
    if (pending) return;
    setPending(true);
    try {
      const [answer, run] = await Promise.all([
        bridge.storyKnowledge.project({
          view: 'memory_recall_result',
          projectId,
          chapterId,
          runId,
        }),
        bridge.generation.getRun(projectId, runId),
      ]);
      if (!alive.current) return;
      if (answer.state === 'success' && answer.data.view === 'memory_recall_result') {
        setResult(answer.data.result);
        setStatus(
          !answer.data.result
            ? '本次未保存查找结果。'
            : answer.data.result.status === 'stale'
              ? '此记录已过期，以下为当时引用，不能直接用于新写作。'
              : answer.data.result.evidence.length
                ? ''
                : '本批未找到相关线索。',
        );
      } else
        setStatus(answer.state === 'failure' ? authorErrorSummary(answer.error) : '读取已取消。');
      if (run.state === 'success')
        setUsage(
          `输入${run.data.inputTokens ?? '尚未报告'} · 输出${run.data.outputTokens ?? '尚未报告'}词元`,
        );
    } catch {
      if (alive.current) setStatus('暂时无法读取结果。');
    } finally {
      if (alive.current) setPending(false);
    }
  };
  return (
    <div data-memory-recall-receipt>
      <button type="button" disabled={pending} onClick={() => void read()}>
        {pending ? '读取中…' : '查看查找记录'}
      </button>
      <p role="status">{status}</p>
      {result ? (
        <>
          <p>查找：{result.query}</p>
          {result.evidence.map((item) => (
            <blockquote key={item.id}>
              <strong>
                第{item.chapterPosition}章 · {item.chapterTitle}
              </strong>
              <p>{item.quote}</p>
            </blockquote>
          ))}
        </>
      ) : null}
      {usage ? <p>{usage}</p> : null}
    </div>
  );
}
