import { createRequire } from 'node:module';
import type { GenerationRun, ProjectWorkspaceSummary, TaskSnapshot } from '@worldforge/contracts';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { ReferenceAgentPage } from '../../apps/desktop/renderer/src/features/reference-agent/reference-agent-page.js';
import { deriveCapabilityMatrix } from '../../apps/desktop/renderer/src/runtime/capability-matrix.js';
import { contractInput, strictTestDouble } from '../testkit/strict-test-doubles.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
interface Instance {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: readonly (Instance | string)[];
  findAll(predicate: (node: Instance) => boolean): Instance[];
}
interface Renderer {
  readonly root: Instance;
  update(element: ReactElement): void;
  unmount(): void;
}
const { create, act } = rendererRequire('react-test-renderer') as {
  readonly create: (element: ReactElement) => Renderer;
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
};
const mounted: Renderer[] = [];
const project: ProjectWorkspaceSummary = contractInput({
  projectId: 'project-a',
  name: '长夜行舟',
  databaseMode: 'read-write',
});
const capabilities = deriveCapabilityMatrix({
  hydrated: true,
  coreStatus: contractInput({ status: 'healthy' }),
  project,
  providerCount: 0,
  verifiedProviderCount: 0,
});
const success = <T>(data: T) => ({
  state: 'success' as const,
  generation: 1,
  requestId: 'test',
  data,
});
const makeRun = (changes: Partial<GenerationRun> = {}): GenerationRun =>
  contractInput({
    runId: 'run-a',
    taskId: 'task-a',
    projectId: project.projectId,
    chapterId: 'chapter-a',
    runType: 'chapter',
    status: 'succeeded',
    stage: 'completed',
    partialStatus: 'unavailable',
    errorCode: null,
    resultRefs: [{ resultType: 'candidate', resultId: 'candidate-a', candidateKind: 'prose' }],
    createdAt: '2026-12-31T01:00:00.000Z',
    startedAt: '2026-12-31T01:00:00.000Z',
    finishedAt: '2026-12-31T01:00:03.000Z',
    actualModel: 'writer',
    promptId: 'chapter',
    ...changes,
  });
function fixture() {
  const unsubscribe = vi.fn();
  const subscribe = vi.fn(() => unsubscribe);
  const listActive = vi.fn(async () => success({ tasks: [] as readonly TaskSnapshot[] }));
  const listRuns = vi.fn(async () => success({ runs: [] as readonly GenerationRun[] }));
  const bridge = strictTestDouble<RendererBridgeAdapter>('role page bridge', {
    task: strictTestDouble<RendererBridgeAdapter['task']>('task', { subscribe, listActive }),
    generation: strictTestDouble<RendererBridgeAdapter['generation']>('generation', { listRuns }),
  });
  return {
    listActive,
    listRuns,
    subscribe,
    unsubscribe,
    props: {
      bridge,
      project,
      capabilities,
      providers: [],
      tasks: [],
      aiReadiness: { status: 'not-configured' as const, providerId: null, message: '' },
      onOpenRole: vi.fn(),
      onOpenProviders: vi.fn(),
      onNavigate: vi.fn(),
      onOpenTask: vi.fn(),
    },
  };
}
function content(node: Instance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : content(child)))
    .join('');
}
async function mount(element: ReactElement): Promise<Renderer> {
  let renderer!: Renderer;
  await act(async () => {
    renderer = create(element);
  });
  mounted.push(renderer);
  return renderer;
}
async function click(root: Instance, label: string) {
  const node = root.findAll((item) => item.type === 'button' && content(item) === label)[0];
  if (!node || typeof node.props.onClick !== 'function') throw new Error(`Missing button ${label}`);
  const onClick = node.props.onClick;
  await act(async () => {
    onClick();
  });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  await act(() => {
    for (const page of mounted.splice(0)) page.unmount();
  });
  vi.unstubAllGlobals();
});

describe('角色工作区的数据生命周期', () => {
  it('任务读取失败可重新读取，不把失败渲染为空闲成功', async () => {
    const f = fixture();
    f.listRuns
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(success({ runs: [makeRun()] }));
    const page = await mount(createElement(ReferenceAgentPage, f.props));
    expect(content(page.root)).toContain('任务读取失败，请刷新重试');
    await click(page.root, '重新读取');
    expect(content(page.root)).toContain('最近：正文建议稿 · 已完成');
    expect(content(page.root)).not.toContain('任务读取失败');
    expect(f.listRuns).toHaveBeenCalledTimes(2);
    expect(f.props.onOpenTask).not.toHaveBeenCalled();
  });

  it('切换作品立刻隐藏旧结果，并忽略旧请求晚到的响应', async () => {
    const f = fixture();
    let completeOld!: (
      value: ReturnType<typeof success<{ runs: readonly GenerationRun[] }>>,
    ) => void;
    const old = new Promise<ReturnType<typeof success<{ runs: readonly GenerationRun[] }>>>(
      (resolve) => {
        completeOld = resolve;
      },
    );
    f.listRuns.mockImplementationOnce(() => old);
    const page = await mount(createElement(ReferenceAgentPage, f.props));
    expect(content(page.root)).toContain('正在读取创作进度');
    await act(async () => {
      page.update(
        createElement(ReferenceAgentPage, {
          ...f.props,
          project: { ...project, projectId: 'project-b', name: '另一部作品' },
        }),
      );
    });
    expect(f.unsubscribe).toHaveBeenCalledOnce();
    await act(async () => {
      completeOld(success({ runs: [makeRun()] }));
    });
    expect(content(page.root)).not.toContain('最近：正文建议稿');
    expect(content(page.root)).toContain('另一部作品');
    expect(f.listRuns).toHaveBeenCalledTimes(2);
  });

  it('没有可读项目时不读取或订阅，权限收回后隐藏已加载结果', async () => {
    const f = fixture();
    f.listRuns.mockResolvedValue(success({ runs: [makeRun()] }));
    const page = await mount(createElement(ReferenceAgentPage, { ...f.props, project: null }));
    expect(f.subscribe).not.toHaveBeenCalled();
    expect(f.listRuns).not.toHaveBeenCalled();
    await act(async () => {
      page.update(createElement(ReferenceAgentPage, f.props));
    });
    expect(content(page.root)).toContain('最近：正文建议稿');
    await act(async () => {
      page.update(
        createElement(ReferenceAgentPage, {
          ...f.props,
          capabilities: {
            ...capabilities,
            project: { ...capabilities.project, projectReadable: false },
          },
        }),
      );
    });
    expect(content(page.root)).not.toContain('最近：正文建议稿');
    expect(content(page.root)).toContain('暂不可用');
    expect(f.unsubscribe).toHaveBeenCalledOnce();
    expect(f.listRuns).toHaveBeenCalledOnce();
  });

  it('失败任务有保留稿时只打开该稿，无产物时回任务页', async () => {
    const f = fixture();
    f.listRuns.mockResolvedValue(
      success({
        runs: [
          makeRun({
            status: 'failed',
            stage: 'failed',
            partialStatus: 'available',
            errorCode: 'PROVIDER_UNAVAILABLE',
          }),
        ],
      }),
    );
    const page = await mount(createElement(ReferenceAgentPage, f.props));
    expect(content(page.root)).toContain('智能连接不可用');
    await click(page.root, '查看保留结果');
    expect(f.props.onOpenTask).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-a', resultRefs: makeRun().resultRefs }),
    );
    expect(f.props.onNavigate).not.toHaveBeenCalled();
    await act(async () => {
      page.update(createElement(ReferenceAgentPage, { ...f.props, project: null }));
    });
    f.listRuns.mockResolvedValue(
      success({
        runs: [
          makeRun({
            status: 'failed',
            stage: 'failed',
            partialStatus: 'unavailable',
            resultRefs: [],
          }),
        ],
      }),
    );
    await act(async () => {
      page.update(createElement(ReferenceAgentPage, f.props));
    });
    await click(page.root, '查看任务');
    expect(f.props.onNavigate).toHaveBeenCalledWith('tasks');
    expect(f.props.onOpenTask).toHaveBeenCalledOnce();
  });

  it('只有旧式结果数量而没有可定位产物时，不提供误导的结果入口', async () => {
    const f = fixture();
    f.listActive.mockResolvedValue(
      success({
        tasks: [
          contractInput({
            taskId: 'legacy',
            taskType: 'chapter',
            projectId: project.projectId,
            status: 'succeeded',
            stage: 'completed',
            lastSequence: 1,
            startedAt: '2026-12-31T01:00:00.000Z',
            elapsedMs: 1000,
            resultIds: ['unknown-result'],
          }),
        ],
      }),
    );
    const page = await mount(createElement(ReferenceAgentPage, f.props));
    expect(content(page.root)).toContain('最近：正文建议稿 · 已完成');
    expect(content(page.root)).not.toContain('查看结果');
    await click(page.root, '查看任务');
    expect(f.props.onNavigate).toHaveBeenCalledWith('tasks');
    expect(f.props.onOpenTask).not.toHaveBeenCalled();
  });

  it('一项角色任务有多份产物时交给任务队列选择，避免默认打开错误的稿件', async () => {
    const f = fixture();
    f.listRuns.mockResolvedValue(
      success({
        runs: [
          makeRun({
            resultRefs: [
              ...makeRun().resultRefs,
              { resultType: 'candidate', resultId: 'candidate-second', candidateKind: 'prose' },
            ],
          }),
        ],
      }),
    );
    const page = await mount(createElement(ReferenceAgentPage, f.props));
    await click(page.root, '查看任务');
    expect(f.props.onNavigate).toHaveBeenCalledWith('tasks');
    expect(f.props.onOpenTask).not.toHaveBeenCalled();
  });

  it('当前进行中与最近交付并列，进展按钮只打开队列', async () => {
    const f = fixture();
    f.listRuns.mockResolvedValue(
      success({
        runs: [
          makeRun(),
          makeRun({
            taskId: 'task-current',
            runId: 'run-current',
            status: 'running',
            stage: 'calling_model',
            resultRefs: [],
            finishedAt: null,
          }),
        ],
      }),
    );
    const page = await mount(createElement(ReferenceAgentPage, f.props));
    expect(content(page.root)).toContain('进行中：正文建议稿');
    expect(content(page.root)).toContain('最近：正文建议稿 · 已完成');
    await click(page.root, '查看进展');
    expect(f.props.onNavigate).toHaveBeenCalledWith('tasks');
    expect(f.props.onOpenRole).not.toHaveBeenCalled();
    expect(f.props.onOpenTask).not.toHaveBeenCalled();
  });
});
