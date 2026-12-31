import { createRequire } from 'node:module';
import type { createElement as CreateElement, ReactElement } from 'react';

import type {
  ProjectWorkspaceSummary,
  SearchIndexState,
  TaskSnapshot,
} from '@worldforge/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkspaceRuntime } from '../../apps/desktop/renderer/src/app/use-workspace-runtime.js';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import type { BridgeRequestOutcome } from '../../apps/desktop/renderer/src/bridge/request-lifecycle.js';
import type { RendererRouteId } from '../../apps/desktop/renderer/src/state/ui-state-boundary.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as { createElement: typeof CreateElement };
interface Renderer {
  root: { findByType(type: string): { props: Record<string, unknown> } };
  update(element: ReactElement): void;
  unmount(): void;
}
const { act, create } = rendererRequire('react-test-renderer') as {
  act(callback: () => void | Promise<void>): Promise<void>;
  create(element: ReactElement): Renderer;
};

const a = 'aaaa0000-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const b = 'bbbb0000-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const now = '2026-12-31T12:00:00.000Z';
function project(projectId: string, databaseMode: 'read-write' | 'read-only' = 'read-write') {
  return contractInput<ProjectWorkspaceSummary>({ projectId, databaseMode });
}
function state(
  projectId: string,
  status: SearchIndexState['status'],
  pendingCount: number,
  failedCount = 0,
): SearchIndexState {
  return {
    projectId,
    status,
    pendingCount,
    failedCount,
    lastIndexedAt: status === 'ready' ? now : null,
    staleAt: status === 'ready' ? null : now,
    lastErrorCode: failedCount ? 'TEST_FAILURE' : null,
    updatedAt: now,
  };
}
function success<Data>(data: Data): BridgeRequestOutcome<Data> {
  return { state: 'success', generation: 1, requestId: 'request', data };
}
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function createBridge(first: SearchIndexState) {
  let current = first;
  const getIndexState = vi.fn(async (_input: { projectId: string }) => success(current));
  const candidates = vi.fn(async () => success({ candidates: [] }));
  const proposals = vi.fn(async () => success({ proposals: [] }));
  const validation = vi.fn(async () => success({ issues: [] }));
  const recovery = vi.fn(async () => success({ backupFailures: [] }));
  const tasks: readonly TaskSnapshot[] = [];
  const bridge = contractInput<RendererBridgeAdapter>({
    task: {
      subscribe: () => () => undefined,
      listActive: async () => success({ tasks }),
    },
    candidate: { list: candidates },
    stateProposal: { list: proposals },
    validation: { list: validation },
    searchTools: { getIndexState },
    recovery: { getOverview: recovery },
  });
  return {
    bridge,
    getIndexState,
    domains: [candidates, proposals, validation, recovery],
    setState: (next: SearchIndexState) => {
      current = next;
    },
  };
}

function Probe({
  activeProject,
  bridge,
  route,
}: {
  activeProject: ProjectWorkspaceSummary;
  bridge: RendererBridgeAdapter;
  route: RendererRouteId;
}) {
  const { workspaceAttention } = useWorkspaceRuntime({ activeProject, bridge, route });
  return createElement('span', { value: workspaceAttention });
}

let renderer: Renderer | undefined;
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => {
  if (renderer) await act(async () => renderer?.unmount());
  renderer = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(bridge: RendererBridgeAdapter, activeProject: ProjectWorkspaceSummary) {
  await act(async () => {
    renderer = create(createElement(Probe, { bridge, activeProject, route: 'home' }));
  });
}
function attention() {
  return renderer?.root.findByType('span').props.value;
}

describe('live workspace search readiness', () => {
  it('refreshes only index state after observed pending work, never overlaps, then stops exactly when ready', async () => {
    vi.useFakeTimers();
    const harness = createBridge(state(a, 'stale', 5));
    await mount(harness.bridge, project(a));
    expect(attention()).toMatchObject({ searchStatus: 'stale' });
    const fullRefreshes = harness.domains.map((mock) => mock.mock.calls.length);
    const initial = harness.getIndexState.mock.calls.length;
    const flight = deferred<BridgeRequestOutcome<SearchIndexState>>();
    harness.getIndexState.mockReturnValueOnce(flight.promise);
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(harness.getIndexState).toHaveBeenCalledTimes(initial + 1);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(harness.getIndexState).toHaveBeenCalledTimes(initial + 1);
    await act(async () => flight.resolve(success(state(a, 'stale', 1))));
    expect(attention()).toMatchObject({ searchStatus: 'stale', searchPendingCount: 1 });
    harness.setState(state(a, 'ready', 0));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(attention()).toMatchObject({ searchStatus: 'ready', searchPendingCount: 0 });
    expect(harness.getIndexState).toHaveBeenCalledTimes(initial + 2);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(harness.getIndexState).toHaveBeenCalledTimes(initial + 2);
    expect(harness.domains.map((mock) => mock.mock.calls.length)).toEqual(fullRefreshes);
  });

  it.each([
    [state(a, 'ready', 0), 'read-write'],
    [state(a, 'stale', 0), 'read-write'],
    [state(a, 'stale', 1, 1), 'read-write'],
    [state(a, 'rebuilding', 1), 'read-only'],
  ] as const)('does not poll terminal or read-only state %j (%s)', async (initial, mode) => {
    vi.useFakeTimers();
    const harness = createBridge(initial);
    await mount(harness.bridge, project(a, mode));
    const reads = harness.getIndexState.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(harness.getIndexState).toHaveBeenCalledTimes(reads);
    expect(attention()).toMatchObject({
      searchStatus: initial.status,
      searchFailedCount: initial.failedCount,
    });
  });

  it.each([state(a, 'stale', 0), state(a, 'stale', 1, 1)])(
    'stops after observing actionable index problems %j',
    async (terminal) => {
      vi.useFakeTimers();
      const harness = createBridge(state(a, 'rebuilding', 2));
      await mount(harness.bridge, project(a));
      const reads = harness.getIndexState.mock.calls.length;
      harness.setState(terminal);
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(harness.getIndexState).toHaveBeenCalledTimes(reads + 1);
      expect(attention()).toMatchObject({
        searchStatus: terminal.status,
        searchPendingCount: terminal.pendingCount,
        searchFailedCount: terminal.failedCount,
      });
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(harness.getIndexState).toHaveBeenCalledTimes(reads + 1);
    },
  );

  it('retains the last observed queue on a read error without faking readiness or retrying forever', async () => {
    vi.useFakeTimers();
    const harness = createBridge(state(a, 'stale', 2));
    await mount(harness.bridge, project(a));
    const reads = harness.getIndexState.mock.calls.length;
    harness.getIndexState.mockRejectedValueOnce(new Error('search state unavailable'));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(attention()).toMatchObject({
      searchStatus: 'stale',
      searchPendingCount: 2,
      unavailableSources: ['search'],
    });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(harness.getIndexState).toHaveBeenCalledTimes(reads + 1);
  });

  it('bounds the total reads for unchanged pending work', async () => {
    vi.useFakeTimers();
    const harness = createBridge(state(a, 'stale', 2));
    await mount(harness.bridge, project(a));
    const reads = harness.getIndexState.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(harness.getIndexState).toHaveBeenCalledTimes(reads + 120);
    expect(attention()).toMatchObject({ searchStatus: 'stale', searchPendingCount: 2 });
  });

  it('ignores an in-flight result after switching project and cleans up on unmount', async () => {
    vi.useFakeTimers();
    const harness = createBridge(state(a, 'stale', 2));
    await mount(harness.bridge, project(a));
    const first = deferred<BridgeRequestOutcome<SearchIndexState>>();
    harness.getIndexState.mockReturnValueOnce(first.promise);
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    harness.setState(state(b, 'stale', 1));
    await act(async () =>
      renderer?.update(
        createElement(Probe, { bridge: harness.bridge, activeProject: project(b), route: 'home' }),
      ),
    );
    await act(async () => first.resolve(success(state(a, 'ready', 0))));
    expect(attention()).toMatchObject({ searchStatus: 'stale', searchPendingCount: 1 });
    await act(async () => renderer?.unmount());
    renderer = undefined;
    const reads = harness.getIndexState.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(harness.getIndexState).toHaveBeenCalledTimes(reads);
  });
});
