import type { GenerationRun, TaskSnapshot, TaskStreamUpdate } from '@worldforge/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import type { BridgeRequestOutcome } from '../../apps/desktop/renderer/src/bridge/request-lifecycle.js';
import {
  EMPTY_REFERENCE_TASK_QUEUE,
  ReferenceTaskQueueController,
  type ReferenceTaskQueueState,
} from '../../apps/desktop/renderer/src/features/reference-agent/reference-task-controller.js';
import { buildReferenceTaskRecords } from '../../apps/desktop/renderer/src/features/reference-agent/reference-task-model.js';
import { contractInput, strictTestDouble } from '../testkit/strict-test-doubles.js';

const projectId = 'project-a';
const task: TaskSnapshot = {
  taskId: 'task-a',
  taskType: 'chapter',
  projectId,
  status: 'running',
  stage: 'calling_model',
  lastSequence: 2,
  startedAt: '2026-12-30T01:00:00.000Z',
  elapsedMs: 2000,
};
const success = <T>(data: T): BridgeRequestOutcome<T> => ({
  state: 'success',
  requestId: 'test',
  generation: 1,
  data,
});
const failure: BridgeRequestOutcome<never> = {
  state: 'failure',
  requestId: null,
  generation: 1,
  error: { code: 'CORE_UNAVAILABLE', message: 'private internal details', retryable: true },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture() {
  let listener: ((update: TaskStreamUpdate) => void) | null = null;
  let state = EMPTY_REFERENCE_TASK_QUEUE;
  const states: ReferenceTaskQueueState[] = [];
  const unsubscribe = vi.fn();
  const listActive = vi.fn(async () => success({ tasks: [task] }));
  const listRuns = vi.fn(async () => success({ runs: [] as readonly GenerationRun[] }));
  const getSnapshot = vi.fn(async () => success(task));
  const cancel = vi.fn(async () => success({ accepted: true, status: 'cancelled' as const }));
  const cancelRun = vi.fn(async () =>
    success(
      contractInput<GenerationRun>({
        runId: 'run-a',
        taskId: task.taskId,
        projectId,
        status: 'cancelled',
      }),
    ),
  );
  const bridge = strictTestDouble<Pick<RendererBridgeAdapter, 'task' | 'generation'>>(
    'task bridge',
    {
      task: strictTestDouble<RendererBridgeAdapter['task']>('tasks', {
        listActive,
        getSnapshot,
        cancel,
        subscribe: (callback) => {
          listener = callback;
          return unsubscribe;
        },
      }),
      generation: strictTestDouble<RendererBridgeAdapter['generation']>('generation', {
        listRuns,
        cancel: cancelRun,
      }),
    },
  );
  const controller = new ReferenceTaskQueueController({
    bridge,
    projectId,
    loadHistory: true,
    onChange: (next) => {
      state = next;
      states.push(next);
    },
  });
  const record = buildReferenceTaskRecords({
    projectId,
    tasks: [task],
    runs: [],
    observed: [],
  })[0]!;
  return {
    controller,
    states,
    record,
    listActive,
    listRuns,
    getSnapshot,
    cancel,
    cancelRun,
    unsubscribe,
    state: () => state,
    emit: (event: TaskStreamUpdate) => {
      if (!listener) throw new Error('not started');
      listener(event);
    },
  };
}

describe('任务队列真实读取、取消与恢复', () => {
  it('只读加载现有记录，连接设置或生成接口不会被隐式调用', async () => {
    const f = fixture();
    await f.controller.start();
    expect(f.listActive).toHaveBeenCalledWith(
      projectId,
      expect.objectContaining({ mode: 'replace' }),
    );
    expect(f.listRuns).toHaveBeenCalledWith(
      { projectId },
      expect.objectContaining({ mode: 'replace' }),
    );
    expect(f.state()).toMatchObject({ loading: false, failure: null, observed: [task], runs: [] });
    expect(f.cancel).not.toHaveBeenCalled();
    expect(f.cancelRun).not.toHaveBeenCalled();
    f.controller.dispose();
    expect(f.unsubscribe).toHaveBeenCalledOnce();
  });
  it('切换项目或卸载后，迟到返回不写回旧界面', async () => {
    const f = fixture();
    const waiting = deferred<BridgeRequestOutcome<{ tasks: TaskSnapshot[] }>>();
    f.listActive.mockImplementationOnce(() => waiting.promise);
    const start = f.controller.start();
    f.controller.dispose();
    const before = f.states.length;
    waiting.resolve(success({ tasks: [task] }));
    await start;
    expect(f.states).toHaveLength(before);
  });
  it('较新刷新覆盖旧刷新，活动列表不会从旧请求回潮', async () => {
    const f = fixture();
    const old = deferred<BridgeRequestOutcome<{ tasks: TaskSnapshot[] }>>();
    f.listActive.mockImplementationOnce(() => old.promise);
    const initial = f.controller.start();
    f.listActive.mockResolvedValueOnce(
      success({ tasks: [{ ...task, lastSequence: 9, status: 'cancelled' }] }),
    );
    await f.controller.refresh();
    old.resolve(success({ tasks: [task] }));
    await initial;
    expect(f.state().observed[0]).toMatchObject({ status: 'cancelled', lastSequence: 9 });
    f.controller.dispose();
  });
  it('取消按钮使用现有任务接口并防止重复点击，不先显示假成功', async () => {
    const f = fixture();
    await f.controller.start();
    const request = deferred<BridgeRequestOutcome<{ accepted: boolean; status: 'cancelled' }>>();
    f.cancel.mockImplementationOnce(() => request.promise);
    const pending = f.controller.cancel(f.record);
    await f.controller.cancel(f.record);
    expect(f.cancel).toHaveBeenCalledOnce();
    expect(f.state()).toMatchObject({ pendingCancelIds: [task.taskId], notice: null });
    f.getSnapshot.mockResolvedValueOnce(success({ ...task, status: 'cancelled', lastSequence: 3 }));
    request.resolve(success({ accepted: true, status: 'cancelled' }));
    await pending;
    expect(f.state()).toMatchObject({ pendingCancelIds: [], notice: '任务已取消' });
    expect(f.state().observed[0]?.status).toBe('cancelled');
    f.controller.dispose();
  });
  it('已保存生成任务走生成取消接口，失败保留可操作状态', async () => {
    const f = fixture();
    await f.controller.start();
    f.cancelRun.mockResolvedValueOnce(failure);
    await f.controller.cancel({ ...f.record, runId: 'run-a' });
    expect(f.cancelRun).toHaveBeenCalledWith({ projectId, runId: 'run-a' }, expect.anything());
    expect(f.cancel).not.toHaveBeenCalled();
    expect(f.state().notice).toBe('本地服务暂时不可用');
    expect(f.state().pendingCancelIds).toEqual([]);
    expect(f.state().observed[0]?.status).toBe('running');
    f.controller.dispose();
  });
  it('拒绝其他项目、已完成任务和卸载后的取消', async () => {
    const f = fixture();
    await f.controller.start();
    await f.controller.cancel({ ...f.record, projectId: 'project-b' });
    await f.controller.cancel({ ...f.record, cancellable: false });
    f.controller.dispose();
    await f.controller.cancel(f.record);
    expect(f.cancel).not.toHaveBeenCalled();
  });
  it('读取失败显示作者可理解的错误，不泄露错误原文', async () => {
    const f = fixture();
    f.listRuns.mockResolvedValueOnce(failure);
    await f.controller.start();
    expect(f.state().failure).toBe('本地服务暂时不可用');
    expect(JSON.stringify(f.state())).not.toContain('private internal details');
    expect(f.state().observed).toHaveLength(1);
    f.controller.dispose();
  });
  it('事件快照过滤项目和倒序消息，流式文本不触发重复读取', async () => {
    const f = fixture();
    await f.controller.start();
    f.emit({
      kind: 'snapshot',
      reason: 'sequence-gap',
      snapshot: { ...task, lastSequence: 5, status: 'failed', errorCode: 'PROVIDER_UNAVAILABLE' },
    });
    f.emit({ kind: 'snapshot', reason: 'sequence-gap', snapshot: task });
    f.emit({
      kind: 'snapshot',
      reason: 'sequence-gap',
      snapshot: { ...task, taskId: 'foreign', projectId: 'project-b', lastSequence: 8 },
    });
    f.emit(
      contractInput({ kind: 'event', event: { taskId: task.taskId, projectId, type: 'ai.delta' } }),
    );
    expect(f.state().observed).toHaveLength(1);
    expect(f.state().observed[0]).toMatchObject({ status: 'failed', lastSequence: 5 });
    expect(f.getSnapshot).not.toHaveBeenCalled();
    expect(f.listRuns).toHaveBeenCalledOnce();
    f.controller.dispose();
  });
});
