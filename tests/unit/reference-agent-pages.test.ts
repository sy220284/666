import { createRequire } from 'node:module';
import type {
  GenerationRun,
  ModelEvaluationReport,
  ProjectWorkspaceSummary,
} from '@worldforge/contracts';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { ReferenceAgentPage } from '../../apps/desktop/renderer/src/features/reference-agent/reference-agent-page.js';
import { ReferenceTasksPage } from '../../apps/desktop/renderer/src/features/reference-agent/reference-tasks-page.js';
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
  unmount(): void;
}
const { create, act } = rendererRequire('react-test-renderer') as {
  readonly create: (element: ReactElement) => Renderer;
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
};
const mounted: Renderer[] = [];
const project: ProjectWorkspaceSummary = {
  projectId: 'project-a',
  name: '长夜行舟',
  channel: '男频',
  workspacePath: '/works/a',
  databaseMode: 'read-write',
  compatibility: 'current',
  schemaVersion: 1,
  readOnlyReason: null,
  createdAt: '2026-12-30T01:00:00.000Z',
};
const capabilities = deriveCapabilityMatrix({
  hydrated: true,
  coreStatus: contractInput({ status: 'healthy' }),
  project,
  providerCount: 0,
  verifiedProviderCount: 0,
});
function content(node: Instance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : content(child)))
    .join('');
}
function button(root: Instance, text: string): Instance {
  const result = root.findAll((node) => node.type === 'button' && content(node).includes(text))[0];
  if (!result) throw new Error(`Missing button ${text}`);
  return result;
}
async function click(node: Instance) {
  const callback = node.props.onClick;
  if (typeof callback !== 'function') throw new Error('Missing handler');
  await act(async () => {
    callback();
    await Promise.resolve();
  });
}
async function mount(element: ReactElement): Promise<Renderer> {
  let renderer!: Renderer;
  await act(async () => {
    renderer = create(element);
  });
  mounted.push(renderer);
  return renderer;
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  await act(() => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
  vi.unstubAllGlobals();
});

describe('原图角色与任务页面可操作入口', () => {
  it('六角色导航真实分工、配置入口与项目空态', async () => {
    const onOpenRole = vi.fn();
    const onNavigate = vi.fn();
    const onOpenProviders = vi.fn();
    const props = {
      bridge: strictTestDouble<RendererBridgeAdapter>('role list bridge', {
        task: strictTestDouble<RendererBridgeAdapter['task']>('task', {
          listActive: vi.fn(async () => ({
            state: 'success',
            generation: 1,
            requestId: 'test',
            data: { tasks: [] },
          })),
          subscribe: vi.fn(() => () => undefined),
        }),
        generation: strictTestDouble<RendererBridgeAdapter['generation']>('generation', {
          listRuns: vi.fn(async () => ({
            state: 'success',
            generation: 1,
            requestId: 'test',
            data: { runs: [] },
          })),
        }),
      }),
      onOpenTask: vi.fn(),
      project,
      providers: [],
      tasks: [],
      aiReadiness: { status: 'not-configured' as const, providerId: null, message: '' },
      capabilities,
      onOpenRole,
      onNavigate,
      onOpenProviders,
    };
    const page = await mount(createElement(ReferenceAgentPage, props));
    expect(content(page.root)).toContain('AI Agent 团队');
    expect(content(page.root)).not.toContain('在线');
    const labels = ['规划作品', '生成建议稿', '检查作品', '融合建议稿', '查看版本', '整理设定'];
    for (const label of labels) await click(button(page.root, label));
    expect(onOpenRole.mock.calls.map((call) => call[0])).toEqual([
      'assembler',
      'writer',
      'auditor',
      'merger',
      'tracker',
      'cleaner',
    ]);
    await click(button(page.root, '配置连接'));
    expect(onOpenProviders).toHaveBeenCalledOnce();
    await click(button(page.root, '查看技能'));
    expect(onNavigate).toHaveBeenLastCalledWith('skills');
    await click(button(page.root, '任务队列'));
    expect(onNavigate).toHaveBeenLastCalledWith('tasks');
    const empty = await mount(createElement(ReferenceAgentPage, { ...props, project: null }));
    expect(button(empty.root, '生成建议稿').props.disabled).toBe(true);
    await click(button(empty.root, '打开创作项目'));
    expect(onNavigate).toHaveBeenLastCalledWith('projects');
  });

  it('角色页显示真实任务与最近产物，点击交付只打开原结果', async () => {
    const run: GenerationRun = contractInput({
      runId: 'run-last',
      taskId: 'task-last',
      projectId: project.projectId,
      chapterId: 'chapter-last',
      runType: 'chapter',
      status: 'succeeded',
      stage: 'completed',
      partialStatus: 'unavailable',
      errorCode: null,
      resultRefs: [{ resultType: 'candidate', resultId: 'candidate-last', candidateKind: 'prose' }],
      createdAt: '2026-12-30T01:00:00.000Z',
      startedAt: '2026-12-30T01:00:00.000Z',
      finishedAt: '2026-12-30T01:00:03.000Z',
      actualModel: 'writer',
      promptId: 'chapter',
    });
    const success = <T>(data: T) => ({
      state: 'success' as const,
      generation: 1,
      requestId: 'test',
      data,
    });
    const unsubscribe = vi.fn();
    const listRuns = vi.fn(async () => success({ runs: [run] }));
    const bridge = strictTestDouble<RendererBridgeAdapter>('role workbench bridge', {
      task: strictTestDouble<RendererBridgeAdapter['task']>('task', {
        listActive: vi.fn(async () => success({ tasks: [] })),
        subscribe: vi.fn(() => unsubscribe),
      }),
      generation: strictTestDouble<RendererBridgeAdapter['generation']>('generation', { listRuns }),
    });
    const onOpenTask = vi.fn();
    const onNavigate = vi.fn();
    const page = await mount(
      createElement(ReferenceAgentPage, {
        bridge,
        project,
        providers: [],
        tasks: [],
        capabilities,
        aiReadiness: { status: 'not-configured', providerId: null, message: '' },
        onOpenRole: vi.fn(),
        onOpenProviders: vi.fn(),
        onOpenTask,
        onNavigate,
      }),
    );
    expect(content(page.root)).toContain('交付：待审阅的正文与改写稿');
    expect(content(page.root)).toContain('最近：正文建议稿 · 已完成');
    await click(button(page.root, '查看结果'));
    expect(onOpenTask).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: project.projectId,
        chapterId: 'chapter-last',
        runId: 'run-last',
        resultRefs: run.resultRefs,
      }),
    );
    expect(listRuns).toHaveBeenCalledOnce();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('失败任务显示状态、筛选和返回重试，绝不重发生成请求', async () => {
    const run: GenerationRun = contractInput({
      runId: 'run-a',
      taskId: 'task-a',
      projectId: project.projectId,
      chapterId: 'chapter-a',
      runType: 'chapter',
      status: 'failed',
      stage: 'failed',
      partialStatus: 'unavailable',
      errorCode: 'PROVIDER_UNAVAILABLE',
      resultRefs: [],
      startedAt: '2026-12-30T01:00:00.000Z',
      createdAt: '2026-12-30T01:00:00.000Z',
      finishedAt: '2026-12-30T01:00:03.000Z',
      actualModel: 'writer',
    });
    const success = <T>(data: T) => ({
      state: 'success' as const,
      generation: 1,
      requestId: 'test',
      data,
    });
    const listRuns = vi.fn(async () => success({ runs: [run] }));
    const bridge = strictTestDouble<RendererBridgeAdapter>('queue bridge', {
      task: strictTestDouble<RendererBridgeAdapter['task']>('task', {
        listActive: vi.fn(async () => success({ tasks: [] })),
        subscribe: vi.fn(() => () => undefined),
      }),
      generation: strictTestDouble<RendererBridgeAdapter['generation']>('generation', { listRuns }),
    });
    const onOpenTask = vi.fn();
    const onNavigate = vi.fn();
    const page = await mount(
      createElement(ReferenceTasksPage, {
        bridge,
        project,
        tasks: [],
        capabilities,
        onNavigate,
        onOpenTask,
      }),
    );
    expect(content(page.root)).toContain('智能连接不可用');
    expect(content(page.root)).toContain('3秒');
    await click(button(page.root, '返回重试'));
    expect(onOpenTask).toHaveBeenCalledWith({
      projectId: project.projectId,
      chapterId: 'chapter-a',
      taskId: 'task-a',
      route: 'candidates',
      generationMode: 'chapter',
      runId: run.runId,
      promptId: run.promptId,
      resultRefs: run.resultRefs ?? [],
    });
    await click(button(page.root, '已完成'));
    expect(content(page.root)).toContain('没有这类任务');
    expect(content(button(page.root, '待处理'))).toContain('1');
    const search = page.root.findAll(
      (node) => node.type === 'input' && node.props.type === 'search',
    )[0]!;
    const enter = async (value: string) =>
      act(async () => {
        (search.props.onChange as (event: unknown) => void)({ currentTarget: { value } });
      });
    await enter('不存在的模型');
    expect(content(button(page.root, '待处理'))).toContain('0');
    expect(content(page.root)).toContain('未找到匹配任务');
    await enter('writer');
    expect(content(page.root)).toContain('其他状态有 1 项匹配');
    await click(button(page.root, '查看全部匹配'));
    expect(search.props.value).toBe('writer');
    expect(content(page.root)).toContain('正文建议稿');
    await click(button(page.root, '清除筛选'));
    expect(button(page.root, '全部').props['aria-pressed']).toBe(true);
    expect(content(page.root)).toContain('正文建议稿');
    await click(button(page.root, '刷新'));
    expect(listRuns).toHaveBeenCalledTimes(2);
    await click(button(page.root, 'AI Agent 团队'));
    expect(onNavigate).toHaveBeenCalledWith('agents');
  });
  it('展示持久试写回执并保留前文查找的真实入口，不再显示暂无入口', async () => {
    const run = contractInput<GenerationRun>({
      runId: 'recall-a',
      taskId: 'task-recall-a',
      projectId: project.projectId,
      chapterId: 'chapter-a',
      runType: 'chapter',
      promptId: 'worldforge.memory-recall',
      status: 'succeeded',
      stage: 'completed',
      partialStatus: 'unavailable',
      errorCode: null,
      resultRefs: [{ resultType: 'candidate', resultId: 'not-navigation', candidateKind: 'prose' }],
      startedAt: '2026-12-30T01:00:00.000Z',
      createdAt: '2026-12-30T01:00:00.000Z',
      finishedAt: '2026-12-30T01:00:03.000Z',
      actualModel: 'writer',
    });
    const evaluation: ModelEvaluationReport = {
      evaluationId: 'trial-a',
      projectId: project.projectId,
      providerId: 'writer',
      model: 'writer',
      providerUpdatedAt: '2026-12-30T00:00:00.000Z',
      fixtureSetVersion: 'chapter-adaptation-v1',
      promptId: 'worldforge.chapter',
      promptVersion: 2,
      state: 'completed',
      startedAt: run.startedAt!,
      finishedAt: run.finishedAt!,
      total: 6,
      samples: [
        {
          id: 'original-sample',
          label: '真实试写',
          schemaValid: true,
          contentValid: true,
          characters: 180,
          excerpt: '保留下来的试写片段',
          issues: [],
        },
      ],
    };
    const success = <T>(data: T) => ({
      state: 'success' as const,
      generation: 1,
      requestId: 'test',
      data,
    });
    const readReceipt = vi.fn(async () =>
      success(contractInput({ view: 'memory_recall_result', result: null })),
    );
    const getRun = vi.fn(async () => success(run));
    const bridge = strictTestDouble<RendererBridgeAdapter>('persisted task bridge', {
      task: strictTestDouble<RendererBridgeAdapter['task']>('tasks', {
        listActive: async () => success({ tasks: [] }),
        subscribe: () => () => undefined,
      }),
      generation: strictTestDouble<RendererBridgeAdapter['generation']>('generation', {
        listRuns: async () =>
          success({
            runs: [run],
            modelEvaluations: [
              evaluation,
              { ...evaluation, projectId: 'other-project', evaluationId: 'other-trial' },
            ],
          }),
        getRun,
      }),
      storyKnowledge: strictTestDouble<RendererBridgeAdapter['storyKnowledge']>('knowledge', {
        project: readReceipt,
      }),
    });
    const onOpenTask = vi.fn();
    const page = await mount(
      createElement(ReferenceTasksPage, {
        bridge,
        project,
        tasks: [],
        capabilities,
        onNavigate: vi.fn(),
        onOpenTask,
      }),
    );
    expect(content(page.root)).toContain('保留下来的试写片段');
    expect(content(page.root)).toContain('历史记录');
    expect(content(page.root)).not.toContain('暂无查看入口');
    expect(page.root.findAll((node) => node.props['data-task-id'] === 'other-trial')).toHaveLength(
      0,
    );
    await click(button(page.root, '查看查找记录'));
    expect(readReceipt).toHaveBeenCalledWith({
      view: 'memory_recall_result',
      projectId: project.projectId,
      chapterId: 'chapter-a',
      runId: 'recall-a',
    });
    expect(getRun).toHaveBeenCalledWith(project.projectId, 'recall-a');
    expect(onOpenTask).not.toHaveBeenCalled();
    await click(button(page.root, '待处理'));
    expect(content(page.root)).toContain('没有这类任务');
  });
});
