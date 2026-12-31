import { useCallback, useEffect, useRef, useState } from 'react';

import type { CoreStatus, ProjectWorkspaceSummary, TaskSnapshot } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../bridge/renderer-bridge-adapter.js';
import { startSingleFlightPolling } from '../runtime/single-flight-polling.js';
import {
  EMPTY_WORKSPACE_ATTENTION,
  hasPendingWorkspaceSearch,
  readWorkspaceSearchState,
  updateWorkspaceSearchAttention,
  loadWorkspaceAttention,
  type WorkspaceAttention,
} from '../runtime/workspace-attention.js';
import type { RendererRouteId } from '../state/ui-state-boundary.js';

export type WorkspaceStartupResource = 'tasks' | 'providers' | 'continuation';
export type WorkspaceStartupResourceState = 'loaded' | 'empty' | 'degraded';

export interface WorkspaceStartupResourceStates {
  readonly tasks: WorkspaceStartupResourceState | null;
  readonly providers: WorkspaceStartupResourceState | null;
  readonly continuation: WorkspaceStartupResourceState | null;
}

const SEARCH_POLL_INTERVAL_MS = 500;
const SEARCH_POLL_MAX_READS = 120;

interface WorkspaceAttentionSnapshot {
  readonly projectId: string | undefined;
  readonly generation: number;
  readonly value: WorkspaceAttention;
}

const INITIAL_STARTUP_RESOURCE_STATES: WorkspaceStartupResourceStates = {
  tasks: null,
  providers: null,
  continuation: null,
};

export function useWorkspaceRuntime({
  bridge,
  activeProject,
  route,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly activeProject: ProjectWorkspaceSummary | null;
  readonly route: RendererRouteId;
}) {
  const attentionGeneration = useRef(0);
  const taskRefreshGeneration = useRef(0);
  const projectIdRef = useRef<string | undefined>(activeProject?.projectId);
  const databaseModeRef = useRef(activeProject?.databaseMode);
  const [coreStatus, setCoreStatus] = useState<CoreStatus | null>(null);
  const [tasks, setTasks] = useState<readonly TaskSnapshot[]>([]);
  const [startupResources, setStartupResources] = useState<WorkspaceStartupResourceStates>(
    INITIAL_STARTUP_RESOURCE_STATES,
  );
  const [attentionSnapshot, setAttentionSnapshot] = useState<WorkspaceAttentionSnapshot>({
    projectId: undefined,
    generation: 0,
    value: EMPTY_WORKSPACE_ATTENTION,
  });
  const [hydrated, setHydrated] = useState(false);

  const setStartupResourceState = useCallback(
    (resource: WorkspaceStartupResource, state: WorkspaceStartupResourceState): void => {
      setStartupResources((current) => ({ ...current, [resource]: state }));
    },
    [],
  );

  const projectId = activeProject?.projectId;
  projectIdRef.current = projectId;
  databaseModeRef.current = activeProject?.databaseMode;
  const workspaceAttention =
    attentionSnapshot.projectId === projectId ? attentionSnapshot.value : EMPTY_WORKSPACE_ATTENTION;
  const pollSearch =
    activeProject?.databaseMode === 'read-write' && hasPendingWorkspaceSearch(workspaceAttention);
  const refreshTasks = useCallback(async (): Promise<void> => {
    const generation = taskRefreshGeneration.current + 1;
    taskRefreshGeneration.current = generation;
    const requestedProjectId = projectIdRef.current;
    const outcome = await bridge.task.listActive(projectIdRef.current, { mode: 'replace' });
    if (
      taskRefreshGeneration.current !== generation ||
      projectIdRef.current !== requestedProjectId
    ) {
      return;
    }
    if (outcome.state === 'success') {
      setTasks(outcome.data.tasks);
      setStartupResourceState('tasks', outcome.data.tasks.length === 0 ? 'empty' : 'loaded');
      return;
    }
    setStartupResourceState('tasks', 'degraded');
  }, [bridge, setStartupResourceState]);

  useEffect(() => {
    const unsubscribe = bridge.task.subscribe(() => void refreshTasks());
    return unsubscribe;
  }, [bridge, refreshTasks]);

  useEffect(() => {
    void refreshTasks();
    return () => {
      taskRefreshGeneration.current += 1;
    };
  }, [projectId, refreshTasks]);

  const refreshWorkspaceAttention = useCallback(async (): Promise<void> => {
    const generation = attentionGeneration.current + 1;
    attentionGeneration.current = generation;
    if (!activeProject) {
      setAttentionSnapshot({ projectId: undefined, generation, value: EMPTY_WORKSPACE_ATTENTION });
      return;
    }
    const next = await loadWorkspaceAttention(bridge, activeProject.projectId);
    if (
      attentionGeneration.current !== generation ||
      projectIdRef.current !== activeProject.projectId
    )
      return;
    setAttentionSnapshot({ projectId: activeProject.projectId, generation, value: next });
  }, [activeProject, bridge]);

  useEffect(() => {
    void refreshWorkspaceAttention();
    return () => {
      attentionGeneration.current += 1;
    };
  }, [refreshWorkspaceAttention, route, tasks]);

  const observedGeneration = attentionSnapshot.generation;
  useEffect(() => {
    if (!pollSearch || !projectId) return;
    const isCurrent = () =>
      attentionGeneration.current === observedGeneration &&
      projectIdRef.current === projectId &&
      databaseModeRef.current === 'read-write';
    if (!isCurrent()) return;
    let remainingReads = SEARCH_POLL_MAX_READS;
    return startSingleFlightPolling({
      intervalMs: SEARCH_POLL_INTERVAL_MS,
      poll: () => {
        remainingReads--;
        return isCurrent() ? readWorkspaceSearchState(bridge, projectId) : Promise.resolve(null);
      },
      onResult: (state) => {
        if (!isCurrent()) return false;
        setAttentionSnapshot((current) => {
          if (current.projectId !== projectId || current.generation !== observedGeneration)
            return current;
          const value = updateWorkspaceSearchAttention(current.value, state);
          return value === current.value ? current : { ...current, value };
        });
        return Boolean(
          state &&
          (state.status === 'stale' || state.status === 'rebuilding') &&
          state.pendingCount > 0 &&
          state.failedCount === 0 &&
          remainingReads > 0,
        );
      },
      onError: () => false,
    });
  }, [bridge, projectId, observedGeneration, pollSearch]);

  useEffect(() => {
    if (hydrated) document.body.dataset.rendererReady = 'true';
  }, [hydrated]);

  return {
    coreStatus,
    tasks,
    startupResources,
    workspaceAttention,
    hydrated,
    setCoreStatus,
    setTasks,
    setStartupResourceState,
    setHydrated,
    refreshTasks,
    refreshWorkspaceAttention,
  };
}
