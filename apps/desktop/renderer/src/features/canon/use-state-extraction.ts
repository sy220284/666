import { useCallback, useEffect, useRef, useState } from 'react';
import type { GenerationRun } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { startSingleFlightPolling } from '../../runtime/single-flight-polling.js';

function isActive(run: GenerationRun): boolean {
  return !['succeeded', 'failed', 'cancelled'].includes(run.status);
}

function runNotice(run: GenerationRun): string {
  if (run.status === 'succeeded') return '分析完成，请逐项确认建议。';
  if (run.status === 'cancelled') return '分析已停止，定稿已保留，可重新分析。';
  if (run.status === 'failed') {
    const reason = run.errorCode
      ? authorErrorSummary({ code: run.errorCode, message: '模型未完成分析' })
      : '模型未完成分析';
    return `分析未完成 · ${reason}。定稿已保留，可重试。`;
  }
  return '智能分析处理中…';
}

export function useStateExtraction({
  bridge,
  projectId,
  chapterId,
  sourceVersionId,
  readOnly,
  prepareExtraction,
  onActivityChange,
  refresh,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly sourceVersionId: string | null;
  readonly readOnly: boolean;
  readonly prepareExtraction: (() => Promise<string | null>) | undefined;
  readonly onActivityChange: ((active: boolean) => void) | undefined;
  readonly refresh: () => Promise<void>;
}) {
  const [run, setRun] = useState<GenerationRun | null>(null);
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [preparedSource, setPreparedSource] = useState<string | null>(null);
  const owned = useRef(0);
  const flight = useRef(false);
  const currentRun = useRef<GenerationRun | null>(null);
  const runId = run?.runId ?? null;
  const running = run !== null && isActive(run);
  const active = pending || running;
  const updateRun = useCallback((next: GenerationRun | null) => {
    const previous = currentRun.current;
    if (previous && next?.runId === previous.runId && !isActive(previous)) {
      return previous;
    }
    currentRun.current = next;
    setRun(next);
    return next;
  }, []);
  const releaseOwnership = useCallback(() => {
    owned.current++;
    flight.current = false;
  }, []);
  const loadRuns = useCallback(
    async (token: number): Promise<boolean> => {
      const outcome = await bridge.generation.listRuns({
        projectId,
        chapterId,
        scopeType: null,
        scopeId: null,
      });
      if (token !== owned.current) return false;
      if (outcome.state !== 'success') {
        setReady(false);
        setNotice('上次分析记录读取失败，请刷新后再试。');
        return false;
      }
      const latest = outcome.data.runs
        .filter((item) => item.runType === 'state_extract')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const restored = updateRun(latest.find(isActive) ?? latest[0] ?? null);
      setReady(true);
      if (restored) setNotice(runNotice(restored));
      return true;
    },
    [bridge, projectId, chapterId, updateRun],
  );
  const recover = async (): Promise<void> => {
    if (flight.current || !chapterId) return;
    const token = ++owned.current;
    setReady(false);
    try {
      await loadRuns(token);
    } catch {
      if (token === owned.current) setNotice('上次分析记录读取失败，请刷新后再试。');
    }
  };

  useEffect(() => {
    onActivityChange?.(active);
  }, [active, onActivityChange]);
  useEffect(() => () => onActivityChange?.(false), [onActivityChange]);

  useEffect(() => {
    const token = ++owned.current;
    updateRun(null);
    setPreparedSource(null);
    setPending(false);
    setReady(false);
    setNotice(null);
    flight.current = false;
    if (chapterId)
      void loadRuns(token).catch(() => {
        if (token === owned.current) setNotice('上次分析记录读取失败，请刷新后再试。');
      });
    return releaseOwnership;
  }, [chapterId, loadRuns, updateRun, releaseOwnership]);

  useEffect(() => {
    if (!runId || !running) return;
    return startSingleFlightPolling({
      intervalMs: 1_000,
      poll: () => bridge.generation.getRun(projectId, runId),
      onResult: (outcome) => {
        if (currentRun.current?.runId !== runId || !isActive(currentRun.current)) return false;
        if (outcome.state !== 'success') return true;
        updateRun(outcome.data);
        setNotice(runNotice(outcome.data));
        if (!isActive(outcome.data)) {
          void refresh();
          return false;
        }
        return true;
      },
      onError: () => {
        if (currentRun.current?.runId !== runId || !isActive(currentRun.current)) return false;
        setNotice('智能分析进度读取失败，正在重试。');
        return true;
      },
    });
    // Only a new run starts a new poller; its updates settle the current poller.
  }, [bridge, projectId, runId, running, refresh, updateRun]);

  const start = async (providerId: string): Promise<void> => {
    if (
      readOnly ||
      !providerId ||
      !chapterId ||
      !ready ||
      active ||
      flight.current ||
      (currentRun.current && isActive(currentRun.current))
    )
      return;
    flight.current = true;
    const token = ++owned.current;
    setPending(true);
    try {
      if (!(await loadRuns(token)) || (currentRun.current && isActive(currentRun.current))) return;
      let versionId = preparedSource ?? sourceVersionId;
      if (prepareExtraction && !preparedSource) {
        setNotice('正在保存定稿…');
        versionId = await prepareExtraction();
        if (token !== owned.current) return;
        if (!versionId) {
          setNotice('定稿未完成，未启动分析。');
          return;
        }
        setPreparedSource(versionId);
      }
      if (!versionId) {
        setNotice('请先选择已定稿的章节。');
        return;
      }
      setNotice('正在启动分析…');
      const outcome = await bridge.generation.start({
        projectId,
        chapterId,
        baseDraftId: null,
        baseDraftRevision: null,
        providerId,
        continuationOfRunId: null,
        intent: { runType: 'state_extract', sourceVersionId: versionId },
      });
      if (token !== owned.current) return;
      if (outcome.state === 'success') {
        updateRun(outcome.data.run);
        setNotice(runNotice(outcome.data.run));
        if (!isActive(outcome.data.run)) void refresh();
      } else {
        setNotice(
          outcome.state === 'failure'
            ? `分析未启动 · ${authorErrorSummary(outcome.error)}。定稿已保留，可重试。`
            : '请求已取消。定稿已保留，可重新分析。',
        );
      }
    } catch {
      if (token === owned.current)
        setNotice('分析请求中断，请刷新确认进度。已保存的定稿不受影响。');
    } finally {
      if (token === owned.current) {
        flight.current = false;
        setPending(false);
      }
    }
  };

  const cancel = async (): Promise<void> => {
    if (readOnly || !run || !isActive(run) || flight.current) return;
    flight.current = true;
    setPending(true);
    const token = owned.current;
    try {
      const outcome = await bridge.generation.cancel({ projectId, runId: run.runId });
      if (token !== owned.current) return;
      if (outcome.state === 'success') {
        updateRun(outcome.data);
        setNotice(runNotice(outcome.data));
        if (!isActive(outcome.data)) void refresh();
      } else setNotice('停止请求未完成，请重试；定稿已保留。');
    } catch {
      if (token === owned.current) setNotice('停止请求未完成，请刷新确认进度。');
    } finally {
      if (token === owned.current) {
        flight.current = false;
        setPending(false);
      }
    }
  };
  return {
    active,
    ready,
    recover,
    pending,
    notice,
    prepared: preparedSource !== null,
    run,
    start,
    cancel,
  };
}
