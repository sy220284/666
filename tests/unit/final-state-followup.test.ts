import { createRequire } from 'node:module';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chapter, DraftDocument, ProjectWorkspaceSummary } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { VersionPanel } from '../../apps/desktop/renderer/src/features/writing/version-panel.js';
import { StateProposalPanel } from '../../apps/desktop/renderer/src/features/canon/state-proposal-panel.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

vi.mock('../../apps/desktop/renderer/src/features/writing/review-diff-panel.js', () => ({
  ReviewDiffPanel: () => null,
}));
const polling = vi.hoisted(() => ({ options: null as Record<string, unknown> | null }));
vi.mock('../../apps/desktop/renderer/src/runtime/single-flight-polling.js', () => ({
  startSingleFlightPolling: (options: Record<string, unknown>) => {
    polling.options = options;
    return () => {};
  },
}));
const require = createRequire(new URL('../../apps/desktop/renderer/package.json', import.meta.url));
const { createElement } = require('react') as { createElement: typeof createReactElement };
interface Node {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: readonly (Node | string)[];
  findAll: (predicate: (node: Node) => boolean) => Node[];
}
interface Renderer {
  readonly root: Node;
  unmount(): void;
}
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => Renderer;
};
const projectId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const versionId = '33333333-3333-4333-8333-333333333333';
const runId = '44444444-4444-4444-8444-444444444444';
const mounted: Renderer[] = [];
function text(node: Node): string {
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
}
function button(root: Node, label: string): Node {
  const found = root.findAll((node) => node.type === 'button' && text(node) === label)[0];
  if (!found) throw new Error(`Missing ${label}`);
  return found;
}
function marked(root: Node, marker: string): Node {
  const found = root.findAll((node) => marker in node.props)[0];
  if (!found) throw new Error(`Missing ${marker}`);
  return found;
}
async function invoke(node: Node, handler = 'onClick', event?: unknown) {
  await act(async () => {
    const callback = node.props[handler];
    if (typeof callback !== 'function') throw new Error('Missing handler');
    await callback(event);
  });
}
function success<T>(data: T) {
  return { state: 'success' as const, requestId: runId, generation: 1, data };
}
function harness() {
  let finalized = false;
  const version = {
    versionId,
    projectId,
    chapterId,
    title: '章节一',
    finalized: false,
    wordCount: 20,
    sourceRevision: 1,
  };
  const run = {
    runId,
    projectId,
    chapterId,
    runType: 'state_extract',
    providerId: 'chosen',
    actualModel: 'writer',
    status: 'running',
    stage: 'calling_model',
    createdAt: '2026-12-30T00:00:00.000Z',
    errorCode: null,
    resultRefs: [],
  };
  const calls: string[] = [];
  const setFinal = vi.fn(async () => {
    calls.push('final');
    finalized = true;
    return success({ ...version, finalized: true });
  });
  const start = vi.fn(async (_input: unknown) => {
    calls.push('start');
    return success({ run, taskId: runId });
  });
  const cancel = vi.fn(async () => success({ ...run, status: 'cancelled', stage: 'cancelled' }));
  const listRuns = vi.fn(async () => success({ runs: [] }));
  const providersList = vi.fn(async () =>
    success({
      providers: [
        { id: 'chosen', name: '已选连接', model: 'writer' },
        { id: 'paid', name: '另一连接', model: 'paid' },
      ],
    }),
  );
  const listDigests = vi.fn(async () => success({ digests: [] }));
  const rebuildDigests = vi.fn(async () =>
    success({
      rebuilt: [
        {
          scopeType: 'chapter',
          scopeId: chapterId,
          sourceVersionIds: [versionId],
          freshness: 'fresh',
        },
      ],
    }),
  );
  const bridge = contractInput<RendererBridgeAdapter>({
    version: {
      list: async () =>
        success({
          versions: [{ ...version, finalized }],
          finalVersionId: finalized ? versionId : null,
        }),
      setFinal,
    },
    planning: {
      listStructure: async () =>
        success({
          volumes: [
            {
              chapters: [
                { id: chapterId, title: '章节一', finalVersionId: finalized ? versionId : null },
              ],
            },
          ],
        }),
    },
    providers: { list: providersList },
    generation: { start, listRuns, cancel, getRun: async () => success(run) },
    stateProposal: {
      list: async () =>
        success({ projectId, batches: [], proposals: [], snapshots: [], invalidations: [] }),
      readSnapshot: async () =>
        success({
          snapshot: null,
          snapshotSource: 'fallback_live_query',
          content: { entityStates: [], knowledgeStates: [], foreshadowings: [], arcMilestones: [] },
        }),
    },
    longformAi: { listDigests, rebuildDigests },
  });
  return {
    bridge,
    version,
    run,
    setFinal,
    start,
    cancel,
    listRuns,
    providersList,
    listDigests,
    rebuildDigests,
    calls,
  };
}
async function renderVersions(h: ReturnType<typeof harness>) {
  let renderer!: Renderer;
  await act(async () => {
    renderer = create(
      createElement(VersionPanel, {
        bridge: h.bridge,
        chapter: contractInput<Chapter>({ id: chapterId, title: '章节一' }),
        draft: contractInput<DraftDocument>({ blocks: [] }),
        project: contractInput<ProjectWorkspaceSummary>({
          projectId,
          name: '作品',
          databaseMode: 'read-write',
        }),
        flush: async () => true,
        onClose: vi.fn(),
        onDraftReplace: vi.fn(),
      }),
    );
  });
  mounted.push(renderer);
  return renderer;
}
async function selectConnection(root: Node) {
  await invoke(marked(root, 'data-state-extraction-provider'), 'onChange', {
    target: { value: 'chosen' },
  });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  polling.options = null;
});
afterEach(async () => {
  await act(async () => {
    mounted.splice(0).forEach((item) => item.unmount());
  });
  vi.unstubAllGlobals();
});
describe('定稿后的作者确认闭环', () => {
  it('默认不调用模型；明确选择模型后先保存定稿，再启动对应版本分析', async () => {
    const h = harness();
    const view = await renderVersions(h);
    expect(h.start).not.toHaveBeenCalled();
    await invoke(button(view.root, '定稿并分析…'));
    expect(button(view.root, '定稿并分析').props.disabled).toBe(true);
    await selectConnection(view.root);
    await invoke(button(view.root, '定稿并分析'));
    expect(h.calls).toEqual(['final', 'start']);
    expect(h.start).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'chosen',
        chapterId,
        intent: { runType: 'state_extract', sourceVersionId: versionId },
      }),
    );
    expect(text(view.root)).toContain('只有作者确认后');
  });
  it('定稿失败不启动分析', async () => {
    const h = harness();
    h.setFinal.mockResolvedValueOnce(
      contractInput({
        state: 'failure',
        error: { code: 'COMMON_INTERNAL_999', message: '未保存', retryable: true },
      }),
    );
    const view = await renderVersions(h);
    await invoke(button(view.root, '定稿并分析…'));
    await selectConnection(view.root);
    await invoke(button(view.root, '定稿并分析'));
    expect(h.start).not.toHaveBeenCalled();
    expect(text(view.root)).toContain('定稿失败');
  });
  it('模型额度失败保留定稿；重试不重新定稿，也不切换付费连接', async () => {
    const h = harness();
    h.start.mockResolvedValueOnce(
      contractInput({
        state: 'failure',
        error: { code: 'AI_RATE_LIMITED_005', message: 'quota', retryable: true },
      }),
    );
    const view = await renderVersions(h);
    await invoke(button(view.root, '定稿并分析…'));
    await selectConnection(view.root);
    await invoke(button(view.root, '定稿并分析'));
    expect(h.setFinal).toHaveBeenCalledOnce();
    expect(text(view.root)).toContain('定稿已保留');
    await invoke(button(view.root, '分析定稿'));
    expect(h.setFinal).toHaveBeenCalledOnce();
    expect(h.start).toHaveBeenCalledTimes(2);
    expect(
      h.start.mock.calls.every(
        (call) => contractInput<{ providerId: string }>(call[0]).providerId === 'chosen',
      ),
    ).toBe(true);
  });
  it('取消分析后仍保留定稿，可主动重试', async () => {
    const h = harness();
    const view = await renderVersions(h);
    await invoke(button(view.root, '定稿并分析…'));
    await selectConnection(view.root);
    await invoke(button(view.root, '定稿并分析'));
    await invoke(button(view.root, '停止分析'));
    expect(h.cancel).toHaveBeenCalledWith({ projectId, runId });
    expect(text(view.root)).toContain('定稿已保留');
    expect(button(view.root, '分析定稿').props.disabled).toBe(false);
  });
  it('停止分析与轮询同时返回时，旧进度不能复活已停止任务', async () => {
    const h = harness();
    const view = await renderVersions(h);
    await invoke(button(view.root, '定稿并分析…'));
    await selectConnection(view.root);
    await invoke(button(view.root, '定稿并分析'));
    const stop = button(view.root, '停止分析').props.onClick;
    const onResult = polling.options?.onResult;
    expect(typeof stop).toBe('function');
    expect(typeof onResult).toBe('function');
    await act(async () => {
      if (typeof stop !== 'function' || typeof onResult !== 'function')
        throw new Error('Missing actions');
      stop();
      await Promise.resolve();
      onResult(success(h.run));
    });
    expect(text(view.root)).toContain('分析已停止');
    expect(button(view.root, '分析定稿').props.disabled).toBe(false);
  });
  it('重开审阅只恢复任务进度，不重新请求模型', async () => {
    const h = harness();
    h.listRuns.mockResolvedValueOnce(contractInput(success({ runs: [h.run] })));
    let view!: Renderer;
    await act(async () => {
      view = create(
        createElement(StateProposalPanel, {
          bridge: h.bridge,
          projectId,
          projectName: '作品',
          readOnly: false,
          initialChapterId: chapterId,
        }),
      );
    });
    mounted.push(view);
    expect(h.start).not.toHaveBeenCalled();
    expect(button(view.root, '停止分析').props.disabled).toBe(false);
  });
  it('定稿的记忆失败可以就地重建，失败不显示更新成功', async () => {
    const h = harness();
    h.setFinal.mockResolvedValueOnce(
      contractInput(success({ ...h.version, finalized: true, digestUpdateFailed: true })),
    );
    const view = await renderVersions(h);
    await invoke(button(view.root, '设为定稿'));
    h.rebuildDigests.mockResolvedValueOnce(
      contractInput({
        state: 'failure',
        error: { code: 'COMMON_INTERNAL_999', message: '失败', retryable: true },
      }),
    );
    await invoke(button(view.root, '重建本章记忆'));
    expect(text(view.root)).toContain('记忆重建失败');
    h.listDigests.mockResolvedValueOnce(
      contractInput(success({ digests: [{ freshness: 'fresh', sourceVersionIds: [versionId] }] })),
    );
    await invoke(button(view.root, '重建本章记忆'));
    expect(text(view.root)).toContain('本章记忆已更新');
    expect(h.rebuildDigests).toHaveBeenCalledWith({
      projectId,
      scopeType: 'chapter',
      scopeId: chapterId,
    });
    expect(h.start).not.toHaveBeenCalled();
  });
  it('恢复任务尚未确认时禁用分析，避免重开后重复消耗额度', async () => {
    const h = harness();
    let resolve!: (value: unknown) => void;
    h.listRuns.mockReturnValueOnce(
      contractInput(
        new Promise((done) => {
          resolve = done;
        }),
      ),
    );
    const view = await renderVersions(h);
    await invoke(button(view.root, '定稿并分析…'));
    await selectConnection(view.root);
    expect(button(view.root, '定稿并分析').props.disabled).toBe(true);
    await act(async () => {
      resolve(success({ runs: [] }));
    });
    expect(button(view.root, '定稿并分析').props.disabled).toBe(false);
  });
  it('迟到的记忆查询不会将重建失败显示为成功', async () => {
    const h = harness();
    let resolve!: (value: unknown) => void;
    h.listDigests.mockReturnValueOnce(
      contractInput(
        new Promise((done) => {
          resolve = done;
        }),
      ),
    );
    h.rebuildDigests.mockResolvedValueOnce(
      contractInput({
        state: 'failure',
        error: { code: 'COMMON_INTERNAL_999', message: '写入失败', retryable: true },
      }),
    );
    const view = await renderVersions(h);
    await invoke(button(view.root, '设为定稿'));
    await invoke(button(view.root, '重建本章记忆'));
    expect(text(view.root)).toContain('记忆重建失败');
    await act(async () => {
      resolve(success({ digests: [{ freshness: 'fresh', sourceVersionIds: [versionId] }] }));
    });
    expect(text(view.root)).toContain('记忆重建失败');
    expect(text(view.root)).not.toContain('本章记忆已更新');
  });
  it('请求响应中断后重试先检查在途任务，不重复启动模型', async () => {
    const h = harness();
    h.start.mockResolvedValueOnce(
      contractInput({
        state: 'failure',
        error: { code: 'COMMON_INTERNAL_999', message: 'lost reply', retryable: true },
      }),
    );
    const view = await renderVersions(h);
    await invoke(button(view.root, '定稿并分析…'));
    await selectConnection(view.root);
    await invoke(button(view.root, '定稿并分析'));
    h.listRuns.mockResolvedValueOnce(contractInput(success({ runs: [h.run] })));
    await invoke(button(view.root, '分析定稿'));
    expect(h.start).toHaveBeenCalledOnce();
    expect(button(view.root, '停止分析').props.disabled).toBe(false);
  });
  it('定稿途中离开页面，不在离开后新启模型分析', async () => {
    const h = harness();
    let resolve!: (value: unknown) => void;
    h.setFinal.mockReturnValueOnce(
      contractInput(
        new Promise((done) => {
          resolve = done;
        }),
      ),
    );
    const view = await renderVersions(h);
    await invoke(button(view.root, '定稿并分析…'));
    await selectConnection(view.root);
    await invoke(button(view.root, '定稿并分析'));
    expect(h.setFinal).toHaveBeenCalledOnce();
    await act(async () => {
      view.unmount();
    });
    mounted.splice(mounted.indexOf(view), 1);
    await act(async () => {
      resolve(success({ ...h.version, finalized: true }));
    });
    expect(h.start).not.toHaveBeenCalled();
  });
  it('连接读取失败可刷新恢复，恢复前不能消耗模型额度', async () => {
    const h = harness();
    h.providersList.mockResolvedValueOnce(
      contractInput({
        state: 'failure',
        error: { code: 'COMMON_INTERNAL_999', message: '读取失败', retryable: true },
      }),
    );
    const view = await renderVersions(h);
    await invoke(button(view.root, '定稿并分析…'));
    expect(text(view.root)).toContain('智能连接读取失败');
    expect(button(view.root, '定稿并分析').props.disabled).toBe(true);
    expect(h.start).not.toHaveBeenCalled();
    await invoke(marked(view.root, 'data-refresh-state-proposals'));
    expect(h.providersList).toHaveBeenCalledTimes(2);
    await selectConnection(view.root);
    await invoke(button(view.root, '定稿并分析'));
    expect(h.start).toHaveBeenCalledOnce();
  });
});
