import { createRequire } from 'node:module';
import type { createElement as ReactCreateElement, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectWorkspaceSummary, RecentProject } from '@worldforge/contracts';
import {
  ReferenceProjectsPage,
  type ReferenceProjectsPageProps,
} from '../../apps/desktop/renderer/src/features/reference-projects/reference-projects-page.js';

const requireRenderer = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = requireRenderer('react') as {
  readonly createElement: typeof ReactCreateElement;
};
interface Node {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: readonly (Node | string)[];
  findAll(predicate: (node: Node) => boolean): Node[];
}
interface Renderer {
  readonly root: Node;
  update(element: ReactElement): void;
  unmount(): void;
}
const { act, create } = requireRenderer('react-test-renderer') as {
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
  readonly create: (element: ReactElement) => Renderer;
};
const id = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const active: ProjectWorkspaceSummary = {
  projectId: id,
  name: '雾港纪事',
  channel: '悬疑',
  workspacePath: '/works/fog',
  schemaVersion: 1,
  databaseMode: 'read-write',
  compatibility: 'current',
  readOnlyReason: null,
  createdAt: '2026-12-30T08:00:00.000Z',
};
const recent: RecentProject[] = [
  {
    projectId: id,
    displayName: '雾港纪事',
    workspacePath: '/works/fog',
    lastOpenedAt: '2026-12-30T08:00:00.000Z',
    missingSince: null,
  },
  {
    projectId: otherId,
    displayName: '山海录',
    workspacePath: '/works/world',
    lastOpenedAt: '2026-12-30T09:00:00.000Z',
    missingSince: null,
  },
];
function props(overrides: Partial<ReferenceProjectsPageProps> = {}): ReferenceProjectsPageProps {
  return {
    activeProject: null,
    recentProjects: recent,
    projectPreferences: [],
    pendingKey: null,
    message: null,
    projectCapabilities: {
      mode: 'normal',
      projectReadable: true,
      projectWritable: true,
      databaseReadable: true,
      structureReadable: true,
      draftReadable: true,
      draftWritable: true,
      canonReadable: true,
      canonWritable: true,
      exportAvailable: true,
      backupAvailable: true,
      restoreAvailable: true,
      moveAvailable: true,
    },
    onNewProject: vi.fn(),
    onOpenSelected: vi.fn(),
    onContinue: vi.fn(),
    onOpenVersions: vi.fn(),
    onOpenCandidates: vi.fn(),
    onOpenRecent: vi.fn(),
    onRelocateRecent: vi.fn(),
    onRemoveRecent: vi.fn(),
    onCloseProject: vi.fn(),
    onMoveProject: vi.fn(),
    onOpenRecovery: vi.fn(),
    onSetProjectCategory: vi.fn(async () => true),
    ...overrides,
  };
}
const mounted: Renderer[] = [];
async function mount(input: ReferenceProjectsPageProps): Promise<Renderer> {
  let renderer!: Renderer;
  await act(() => {
    renderer = create(createElement(ReferenceProjectsPage, input));
  });
  mounted.push(renderer);
  return renderer;
}
function content(node: Node): string {
  return node.children.map((item) => (typeof item === 'string' ? item : content(item))).join('');
}
function find(root: Node, key: string, value: unknown): Node {
  const found = root.findAll((node) => node.props[key] === value)[0];
  if (!found) throw new Error(`Missing ${key}=${String(value)}`);
  return found;
}
function button(root: Node, label: string): Node {
  const found = root.findAll((node) => node.type === 'button' && content(node) === label)[0];
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}
async function invoke(node: Node, key = 'onClick', value?: unknown): Promise<void> {
  const handler = node.props[key];
  if (typeof handler !== 'function') throw new Error(`Missing handler ${key}`);
  await act(async () => {
    (handler as (event?: unknown) => unknown)(value);
    await Promise.resolve();
  });
}
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => {
  for (const renderer of mounted.splice(0)) await act(() => renderer.unmount());
  vi.unstubAllGlobals();
});

describe('创作项目页面操作', () => {
  it('呈现原图五类，不在空库中制造作品', async () => {
    const renderer = await mount(props({ recentProjects: [] }));
    expect(
      renderer.root.findAll((node) => node.props['data-project-category']).map(content),
    ).toEqual(['全部', '小说', '剧本', '世界观', '设定集']);
    expect(content(renderer.root)).toContain('0 部作品');
    expect(content(renderer.root)).toContain('从一个故事开始');
    expect(
      renderer.root.findAll((node) => node.props['data-reference-project-card'] === true),
    ).toHaveLength(0);
  });

  it('筛选隐藏当前作品卡片时，正文、历史版本和建议稿入口仍可直接使用', async () => {
    const input = props({ activeProject: active });
    const renderer = await mount(input);
    await invoke(find(renderer.root, 'aria-label', '搜索作品'), 'onChange', {
      target: { value: '不存在的作品' },
    });
    expect(
      renderer.root.findAll((node) => node.props['data-reference-project-card'] === true),
    ).toHaveLength(0);
    const workspace = find(renderer.root, 'data-project-workspace', true);
    expect(content(workspace)).toContain('雾港纪事');
    await invoke(button(workspace, '继续写作'));
    await invoke(button(workspace, '历史版本'));
    await invoke(button(workspace, '建议稿'));
    expect(input.onContinue).toHaveBeenCalledOnce();
    expect(input.onOpenVersions).toHaveBeenCalledOnce();
    expect(input.onOpenCandidates).toHaveBeenCalledOnce();
  });

  it('未打开作品时不展示当前作品入口；只读作品显示查看正文', async () => {
    const empty = await mount(props());
    expect(
      empty.root.findAll((node) => node.props['data-project-workspace'] === true),
    ).toHaveLength(0);
    const input = props({ activeProject: { ...active, databaseMode: 'read-only' } });
    const readOnly = await mount(input);
    const workspace = find(readOnly.root, 'data-project-workspace', true);
    expect(button(workspace, '查看正文').props.disabled).toBe(false);
    await invoke(button(workspace, '查看正文'));
    expect(input.onContinue).toHaveBeenCalledOnce();
    expect(content(workspace)).not.toContain('继续写作');
  });

  it('正在处理作品时禁用三个入口，损坏作品只允许恢复', async () => {
    const input = props({ activeProject: active, pendingKey: 'project.move' });
    const renderer = await mount(input);
    const workspace = find(renderer.root, 'data-project-workspace', true);
    for (const label of ['继续写作', '历史版本', '建议稿']) {
      expect(button(workspace, label).props.disabled).toBe(true);
    }
    await act(() =>
      renderer.update(
        createElement(ReferenceProjectsPage, {
          ...input,
          pendingKey: null,
          projectCapabilities: { ...input.projectCapabilities, projectReadable: false },
        }),
      ),
    );
    const recovery = find(renderer.root, 'data-project-workspace', true);
    expect(button(recovery, '历史版本').props.disabled).toBe(true);
    expect(button(recovery, '建议稿').props.disabled).toBe(true);
    await invoke(button(recovery, '恢复作品'));
    expect(input.onOpenRecovery).toHaveBeenCalledOnce();
    expect(input.onContinue).not.toHaveBeenCalled();
  });

  it('打开每一张卡片时使用其真实ID，不把第一张当当前作品', async () => {
    const input = props();
    const renderer = await mount(input);
    await invoke(find(renderer.root, 'aria-label', '打开作品：山海录'));
    await invoke(find(renderer.root, 'aria-label', '打开作品：雾港纪事'));
    expect(input.onOpenRecent).toHaveBeenNthCalledWith(1, otherId);
    expect(input.onOpenRecent).toHaveBeenNthCalledWith(2, id);
    expect(input.onContinue).not.toHaveBeenCalled();
  });

  it('当前作品继续、关闭、移动，其他作品保持关闭后切换', async () => {
    const input = props({ activeProject: active });
    const renderer = await mount(input);
    expect(find(renderer.root, 'aria-label', '打开作品：山海录').props.disabled).toBe(true);
    expect(button(renderer.root, '新建创作').props.disabled).toBe(true);
    await invoke(find(renderer.root, 'aria-label', '继续写作：雾港纪事'));
    await invoke(button(renderer.root, '移动作品'));
    await invoke(button(renderer.root, '关闭作品'));
    expect(input.onContinue).toHaveBeenCalledOnce();
    expect(input.onMoveProject).toHaveBeenCalledWith(id);
    expect(input.onCloseProject).toHaveBeenCalledWith(id);
  });

  it('路径丢失的封面进入重新定位，不会调用打开', async () => {
    const input = props({
      recentProjects: [{ ...recent[0]!, missingSince: '2026-12-30T10:00:00.000Z' }],
    });
    const renderer = await mount(input);
    await invoke(find(renderer.root, 'aria-label', '重新定位：雾港纪事'));
    expect(input.onRelocateRecent).toHaveBeenCalledWith(id);
    expect(input.onOpenRecent).not.toHaveBeenCalled();
    await invoke(button(renderer.root, '移除记录'));
    expect(input.onRemoveRecent).toHaveBeenCalledWith(id);
  });

  it('搜索与分类组合筛选，空结果可回到全部作品', async () => {
    const renderer = await mount(
      props({ projectPreferences: [{ projectId: otherId, category: 'world' }] }),
    );
    await invoke(find(renderer.root, 'data-project-category', 'world'));
    expect(content(renderer.root)).toContain('1 部作品');
    await invoke(find(renderer.root, 'aria-label', '搜索作品'), 'onChange', {
      target: { value: '雾港' },
    });
    expect(content(renderer.root)).toContain('没有找到这部作品');
    await invoke(button(renderer.root, '查看全部作品'));
    expect(content(renderer.root)).toContain('2 部作品');
  });

  it('分类只在保存后由真实偏好回显，支持清空，不更改流程', async () => {
    const input = props();
    const renderer = await mount(input);
    await invoke(find(renderer.root, 'aria-label', '《雾港纪事》分类'), 'onChange', {
      target: { value: 'script' },
    });
    expect(input.onSetProjectCategory).toHaveBeenCalledWith(id, 'script');
    expect(find(renderer.root, 'aria-label', '《雾港纪事》分类').props.value).toBe('');
    await act(() =>
      renderer.update(
        createElement(ReferenceProjectsPage, {
          ...input,
          projectPreferences: [{ projectId: id, category: 'script' }],
        }),
      ),
    );
    expect(find(renderer.root, 'aria-label', '《雾港纪事》分类').props.value).toBe('script');
    await invoke(find(renderer.root, 'aria-label', '《雾港纪事》分类'), 'onChange', {
      target: { value: '' },
    });
    expect(input.onSetProjectCategory).toHaveBeenLastCalledWith(id, null);
  });

  it('保存分类返回失败或抛错时保留旧值并提供重试', async () => {
    for (const save of [
      vi.fn(async () => false),
      vi.fn(async () => {
        throw new Error('offline');
      }),
    ]) {
      const renderer = await mount(props({ onSetProjectCategory: save }));
      await invoke(find(renderer.root, 'aria-label', '《雾港纪事》分类'), 'onChange', {
        target: { value: 'novel' },
      });
      expect(content(renderer.root)).toContain('分类未保存，请重试。');
      expect(find(renderer.root, 'aria-label', '《雾港纪事》分类').props.value).toBe('');
      expect(find(renderer.root, 'aria-label', '《雾港纪事》分类').props.disabled).toBe(false);
    }
  });

  it('分类保存期间禁止并发操作，完成后解除等待', async () => {
    let finish!: (result: boolean) => void;
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const renderer = await mount(props({ onSetProjectCategory: save }));
    const select = find(renderer.root, 'aria-label', '《雾港纪事》分类');
    await invoke(select, 'onChange', { target: { value: 'novel' } });
    expect(button(renderer.root, '新建创作').props.disabled).toBe(true);
    await invoke(select, 'onChange', { target: { value: 'script' } });
    expect(save).toHaveBeenCalledOnce();
    await act(async () => {
      finish(true);
      await Promise.resolve();
    });
    expect(content(renderer.root)).toContain('分类已保存');
    expect(button(renderer.root, '新建创作').props.disabled).toBe(false);
  });

  it('只读作品允许查看但禁用移动，恢复路径独立可用', async () => {
    const input = props({ activeProject: { ...active, databaseMode: 'read-only' } });
    const renderer = await mount({
      ...input,
      projectCapabilities: { ...input.projectCapabilities, moveAvailable: false },
    });
    expect(button(renderer.root, '移动作品').props.disabled).toBe(true);
    expect(find(renderer.root, 'aria-label', '查看作品：雾港纪事').props.disabled).toBe(false);
    await act(() =>
      renderer.update(createElement(ReferenceProjectsPage, { ...input, activeProject: null })),
    );
    await invoke(button(renderer.root, '恢复受损作品'));
    expect(input.onOpenSelected).toHaveBeenCalledWith(true);
  });

  it('新建、打开目录只触发对应操作，外部等待期间禁用写操作', async () => {
    const input = props();
    const renderer = await mount(input);
    await invoke(button(renderer.root, '新建创作'));
    await invoke(button(renderer.root, '打开作品'));
    expect(input.onNewProject).toHaveBeenCalledOnce();
    expect(input.onOpenSelected).toHaveBeenCalledWith(false);
    await act(() =>
      renderer.update(
        createElement(ReferenceProjectsPage, { ...input, pendingKey: 'project.create' }),
      ),
    );
    expect(button(renderer.root, '新建创作').props.disabled).toBe(true);
    await invoke(find(renderer.root, 'aria-label', '《雾港纪事》分类'), 'onChange', {
      target: { value: 'novel' },
    });
    expect(input.onSetProjectCategory).not.toHaveBeenCalled();
  });

  it('当前作品无法读取时直接进入恢复，不以空白正文代替', async () => {
    const input = props({
      activeProject: { ...active, databaseMode: 'read-only', compatibility: 'integrity-failed' },
    });
    const renderer = await mount({
      ...input,
      projectCapabilities: {
        ...input.projectCapabilities,
        projectReadable: false,
        restoreAvailable: true,
        moveAvailable: false,
      },
    });
    const recovery = find(renderer.root, 'aria-label', '恢复作品：雾港纪事');
    expect(recovery.props.disabled).toBe(false);
    await invoke(recovery);
    expect(input.onOpenRecovery).toHaveBeenCalledOnce();
    expect(input.onContinue).not.toHaveBeenCalled();
  });

  it('当前分类保存错误不会被上一条操作成功消息遮住', async () => {
    const renderer = await mount(
      props({ message: '作品已打开', onSetProjectCategory: vi.fn(async () => false) }),
    );
    await invoke(find(renderer.root, 'aria-label', '《雾港纪事》分类'), 'onChange', {
      target: { value: 'setting' },
    });
    expect(content(find(renderer.root, 'role', 'status'))).toBe('分类未保存，请重试。');
  });

  it('离开页面后到达的分类保存结果不更新后续页面', async () => {
    let finish!: (result: boolean) => void;
    const renderer = await mount(
      props({
        onSetProjectCategory: () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      }),
    );
    await invoke(find(renderer.root, 'aria-label', '《雾港纪事》分类'), 'onChange', {
      target: { value: 'setting' },
    });
    mounted.splice(mounted.indexOf(renderer), 1);
    await act(() => renderer.unmount());
    await act(async () => {
      finish(true);
      await Promise.resolve();
    });
    const next = await mount(props());
    expect(content(next.root)).not.toContain('分类已保存');
    expect(button(next.root, '新建创作').props.disabled).toBe(false);
  });
});
