import { createRequire } from 'node:module';
import type { createElement as CreateElement, ReactElement } from 'react';
import { TaskSnapshotSchema } from '@worldforge/contracts';
import { describe, expect, it } from 'vitest';
import { TaskProtocol } from '../../packages/core-service/src/task-protocol.js';
import { TaskBar } from '../../apps/desktop/renderer/src/components/task-bar.js';
import { createTaskBarModel } from '../../apps/desktop/renderer/src/shell/task-bar-model.js';
import { buildReferenceTaskRecords } from '../../apps/desktop/renderer/src/features/reference-agent/reference-task-model.js';

function view(protocol: TaskProtocol, taskId: string, projectId?: string) {
  const snapshot = TaskSnapshotSchema.parse(protocol.getSnapshot(taskId, projectId));
  const bar = createTaskBarModel([snapshot], null);
  const record = buildReferenceTaskRecords({
    projectId: projectId ?? null,
    tasks: [snapshot],
    runs: [],
    observed: [],
  })[0]!;
  return { snapshot, item: bar.items[0], record };
}

const require = createRequire(new URL('../../apps/desktop/renderer/package.json', import.meta.url));
const { createElement } = require('react') as { createElement: typeof CreateElement };
const { renderToStaticMarkup } = require('react-dom/server') as {
  renderToStaticMarkup: (node: ReactElement) => string;
};

describe('task cancellation is an authoritative runtime capability', () => {
  it('removes the visible cancel button while the atomic write is in progress', () => {
    const protocol = new TaskProtocol();
    const task = protocol.startTask({ taskType: 'model_evaluation' });
    const render = () =>
      renderToStaticMarkup(
        createElement(TaskBar, {
          tasks: protocol.listActive(),
          foregroundTaskId: null,
          onCancel: () => undefined,
        }),
      );
    expect(render()).toContain('取消任务');
    task.setStage('persisting', '正在保存', { cancellable: false });
    expect(render()).not.toContain('取消任务');
    expect(render()).toContain('模型试写');
    task.complete();
    expect(render()).toBe('');
  });

  it.each([undefined, '550e8400-e29b-41d4-a716-446655440001'])(
    'propagates active/saving/cancellable state for project %s without stage-name guesses',
    (projectId) => {
      const protocol = new TaskProtocol();
      const task = protocol.startTask({
        taskType: 'model_evaluation',
        ...(projectId ? { projectId } : {}),
      });
      expect(view(protocol, task.taskId, projectId)).toMatchObject({
        snapshot: { cancellable: true },
        item: { cancellable: true },
        record: { cancellable: true },
      });
      task.setStage('persisting', '正在保存', { cancellable: false });
      expect(view(protocol, task.taskId, projectId)).toMatchObject({
        snapshot: { cancellable: false },
        item: { cancellable: false },
        record: { cancellable: false },
      });
      expect(() => protocol.cancel(task.taskId, projectId)).toThrow(
        expect.objectContaining({ code: 'TASK_NOT_CANCELLABLE_001' }),
      );
      // The same stage may regain cancellation; UI must use the actual flag, not a stage blacklist.
      task.setStage('persisting', '正在准备保存', { cancellable: true });
      expect(view(protocol, task.taskId, projectId)).toMatchObject({
        snapshot: { cancellable: true },
        item: { cancellable: true },
        record: { cancellable: true },
      });
      expect(protocol.cancel(task.taskId, projectId)).toMatchObject({ accepted: true });
      const finished = view(protocol, task.taskId, projectId);
      expect(finished.snapshot.cancellable).toBe(false);
      expect(finished.item).toBeUndefined();
      expect(finished.record.cancellable).toBe(false);
    },
  );

  it('publishes cancellation capability for arbitrary stages through existing snapshot queries', () => {
    const protocol = new TaskProtocol();
    const task = protocol.startTask({
      taskType: 'backup.create',
      initialStage: 'calling_model',
      cancellable: false,
    });
    expect(protocol.listActive()[0]).toMatchObject({ cancellable: false });
    task.setStage('custom_cancellable', '正在准备', { cancellable: true });
    expect(protocol.listActive()[0]).toMatchObject({ cancellable: true, lastSequence: 2 });
    task.complete();
    expect(protocol.getSnapshot(task.taskId)).toMatchObject({
      status: 'succeeded',
      cancellable: false,
    });
  });
});
