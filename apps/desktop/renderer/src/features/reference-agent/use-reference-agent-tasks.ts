import { useEffect, useRef, useState } from 'react';
import type { TaskSnapshot } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import {
  EMPTY_REFERENCE_TASK_QUEUE,
  ReferenceTaskQueueController,
  type ReferenceTaskQueueState,
} from './reference-task-controller.js';
import { buildReferenceTaskRecords } from './reference-task-model.js';

/** Read-only project work view. Execution remains in the existing author-controlled workbenches. */
export function useReferenceAgentTasks(input: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string | null;
  readonly enabled: boolean;
  readonly tasks: readonly TaskSnapshot[];
}) {
  const { bridge, projectId, enabled, tasks } = input;
  const [view, setView] = useState<{
    readonly projectId: string | null;
    readonly state: ReferenceTaskQueueState;
  }>({ projectId, state: EMPTY_REFERENCE_TASK_QUEUE });
  const controller = useRef<ReferenceTaskQueueController | null>(null);
  useEffect(() => {
    if (!enabled || !projectId) return;
    const current = new ReferenceTaskQueueController({
      bridge,
      projectId,
      loadHistory: true,
      onChange: (state) => setView({ projectId, state }),
    });
    controller.current = current;
    void current.start();
    return () => {
      current.dispose();
      if (controller.current === current) controller.current = null;
    };
  }, [bridge, projectId, enabled]);

  const queue = enabled && view.projectId === projectId ? view.state : EMPTY_REFERENCE_TASK_QUEUE;
  return {
    records: enabled
      ? buildReferenceTaskRecords({ projectId, tasks, runs: queue.runs, observed: queue.observed })
      : [],
    loading: queue.loading,
    failure: queue.failure,
    refresh: () => controller.current?.refresh(),
  };
}
