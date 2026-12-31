import { useCallback, useEffect, useRef, useState } from 'react';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';

export function FinalMemoryStatus({
  bridge,
  projectId,
  chapterId,
  versionId,
  readOnly,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly versionId: string;
  readonly readOnly: boolean;
}) {
  const [message, setMessage] = useState('正在核对本章记忆…');
  const [pending, setPending] = useState(false);
  const flight = useRef(false);
  const revision = useRef(0);
  const releaseOwnership = useCallback(() => {
    revision.current++;
    flight.current = false;
  }, []);
  const load = useCallback(
    async (token: number): Promise<void> => {
      try {
        const outcome = await bridge.longformAi.listDigests({
          projectId,
          scopeType: 'chapter',
          scopeId: chapterId,
          freshness: null,
          limit: 1,
        });
        if (token !== revision.current) return;
        if (outcome.state === 'success') {
          const digest = outcome.data.digests[0];
          setMessage(
            digest?.freshness === 'fresh' && digest.sourceVersionIds.includes(versionId)
              ? '本章记忆已更新。'
              : '本章记忆待更新，定稿已保存。',
          );
        } else setMessage('本章记忆状态读取失败，定稿已保存。');
      } catch {
        if (token === revision.current) setMessage('本章记忆状态读取失败，定稿已保存。');
      }
    },
    [bridge, projectId, chapterId, versionId],
  );
  useEffect(() => {
    void load(++revision.current);
    return releaseOwnership;
  }, [load, releaseOwnership]);
  const rebuild = async (): Promise<void> => {
    if (readOnly || flight.current) return;
    flight.current = true;
    const token = ++revision.current;
    setPending(true);
    setMessage('正在重建本章记忆…');
    try {
      const outcome = await bridge.longformAi.rebuildDigests({
        projectId,
        scopeType: 'chapter',
        scopeId: chapterId,
      });
      if (token !== revision.current) return;
      if (outcome.state === 'success') await load(token);
      else
        setMessage(
          outcome.state === 'failure'
            ? `记忆重建失败 · ${authorErrorSummary(outcome.error)}。定稿已保留。`
            : '记忆重建已取消，定稿已保留。',
        );
    } catch {
      if (token === revision.current) setMessage('记忆重建中断，请重新核对。定稿已保留。');
    } finally {
      if (token === revision.current) {
        flight.current = false;
        setPending(false);
      }
    }
  };
  return (
    <div data-final-memory-status>
      <p role="status">{message}</p>
      <button type="button" disabled={readOnly || pending} onClick={() => void rebuild()}>
        重建本章记忆
      </button>
    </div>
  );
}
