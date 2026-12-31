import { createRequire } from 'node:module';

import type { AppSettings } from '@worldforge/contracts';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ReferenceSkillsPage,
  ReferenceWorkflowPage,
  type ReferenceSkillsPageProps,
} from '../../apps/desktop/renderer/src/features/reference-skills/reference-skills-page.js';

import { registeredUnsavedChangeLabels } from '../../apps/desktop/renderer/src/runtime/unsaved-changes.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
interface TestNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  findAll(predicate: (node: TestNode) => boolean): TestNode[];
}
interface TestRenderer {
  readonly root: TestNode;
  unmount(): void;
  update(element: ReactElement): void;
}
const { act, create } = rendererRequire('react-test-renderer') as {
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
  readonly create: (element: ReactElement) => TestRenderer;
};
const renderers: TestRenderer[] = [];
const projectId = '11111111-1111-4111-8111-111111111111';
const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: 1,
  language: 'zh-CN',
  startupBehavior: 'show-home',
  defaultMode: 'beginner',
  creativePath: 'autonomous',
  onboardingCompleted: false,
  onboardingTipsSeen: [],
  onboardingScaffoldDismissed: false,
  themeId: 'theme-a',
  themeVariant: 'light',
  reduceMotion: false,
  shortcutOverrides: [],
  typewriterMode: false,
  typewriterAnchorPercent: 45,
  themeSealText: '',
  projectPreferences: [],
};
const props = (): ReferenceSkillsPageProps => ({
  projectId,
  projectName: '云海行舟',
  readOnly: false,
  providerAvailable: true,
  pending: false,
  onNavigate: vi.fn(),
  onWritingAction: vi.fn(),
  onOpenDelivery: vi.fn(),
  onOpenJournal: vi.fn(),
  onOpenStateReview: vi.fn(),
});
async function render(element: ReactElement): Promise<TestRenderer> {
  let instance!: TestRenderer;
  await act(async () => {
    instance = create(element);
  });
  renderers.push(instance);
  return instance;
}
function find(renderer: TestRenderer, key: string, value: unknown): TestNode {
  const node = renderer.root.findAll((item) => item.props[key] === value)[0];
  if (!node) throw new Error(`Missing ${key}: ${String(value)}`);
  return node;
}
async function click(node: TestNode): Promise<void> {
  await act(async () => {
    (node.props.onClick as () => void)();
  });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  for (const renderer of renderers.splice(0)) await act(async () => renderer.unmount());
  vi.unstubAllGlobals();
});

describe('技能中心操作', () => {
  it('状态提取按钮只打开确认页', async () => {
    const input = props();
    const page = await render(createElement(ReferenceSkillsPage, input));
    expect(input.onOpenStateReview).not.toHaveBeenCalled();
    await click(find(page, 'data-reference-skill-open', 'state'));
    expect(input.onOpenStateReview).toHaveBeenCalledOnce();
    expect(input.onNavigate).not.toHaveBeenCalled();
  });

  it('首次打开不执行任务，选择扩写才进入章节生成工具', async () => {
    const input = props();
    const page = await render(createElement(ReferenceSkillsPage, input));
    expect(input.onWritingAction).not.toHaveBeenCalled();
    await click(find(page, 'data-reference-skill-open', 'chapter'));
    expect(input.onWritingAction).toHaveBeenCalledWith('chapter');
  });

  it('无作品时引导打开作品，只读作品不允许生成', async () => {
    const input = { ...props(), projectId: null };
    const page = await render(createElement(ReferenceSkillsPage, input));
    await click(find(page, 'data-reference-skill-open', 'chapter'));
    expect(input.onNavigate).toHaveBeenCalledWith('projects');
    const protectedPage = await render(
      createElement(ReferenceSkillsPage, { ...props(), readOnly: true }),
    );
    expect(find(protectedPage, 'data-reference-skill-open', 'chapter').props.disabled).toBe(true);
    expect(find(protectedPage, 'data-reference-skill-open', 'materials').props.disabled).toBe(
      false,
    );
  });
});

describe('自定义流程保存', () => {
  it('保存当前作品选择，不直接启动模型或采用内容', async () => {
    const input = props();
    const onSaveSettings = vi.fn().mockResolvedValue(true);
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...input,
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings,
      }),
    );
    await click(find(page, 'data-reference-workflow-preset', 'draft-ready'));
    await click(find(page, 'data-reference-workflow-save', true));
    expect(onSaveSettings).toHaveBeenCalledWith({
      projectPreference: { projectId, workflowStages: ['writing', 'review', 'delivery'] },
    });
    expect(input.onWritingAction).not.toHaveBeenCalled();
    expect(find(page, 'data-reference-workflow-toggle', 'review').props.disabled).toBe(true);
    expect(find(page, 'data-reference-workflow-toggle', 'delivery').props.disabled).toBe(true);
  });

  it('保存失败保留选择并允许重试', async () => {
    const onSaveSettings = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...props(),
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings,
      }),
    );
    await click(find(page, 'data-reference-workflow-preset', 'review-only'));
    await click(find(page, 'data-reference-workflow-save', true));
    expect(find(page, 'role', 'status').props.children).toBe('保存失败，修改仍在，可重试。');
    expect(find(page, 'data-reference-workflow-toggle', 'writing').props['aria-pressed']).toBe(
      false,
    );
    await click(find(page, 'data-reference-workflow-save', true));
    expect(onSaveSettings).toHaveBeenCalledTimes(2);
  });
});

describe('技能与流程的恢复状态', () => {
  it('无模型时显示可操作的连接入口，搜索无结果可恢复全部', async () => {
    const input = { ...props(), providerAvailable: false };
    const page = await render(createElement(ReferenceSkillsPage, input));
    await click(find(page, 'data-reference-skill-open', 'chapter'));
    expect(input.onNavigate).toHaveBeenCalledWith('agents');
    const search = find(page, 'aria-label', '搜索技能');
    await act(async () => {
      (search.props.onChange as (event: unknown) => void)({ target: { value: '不存在的工具' } });
    });
    expect(
      page.root.findAll((node) => node.props['data-reference-skill-open'] !== undefined),
    ).toHaveLength(0);
    const reset = page.root.findAll(
      (node) => node.type === 'button' && node.props.children === '查看全部',
    )[0]!;
    await click(reset);
    expect(
      page.root.findAll((node) => node.props['data-reference-skill-open'] !== undefined),
    ).toHaveLength(14);
  });

  it('关闭作品显示入口，没有保存按钮；只读流程不能编辑', async () => {
    const onSaveSettings = vi.fn();
    const input = props();
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...input,
        projectId: null,
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings,
      }),
    );
    expect(
      page.root.findAll((node) => node.props['data-reference-workflow-save'] !== undefined),
    ).toHaveLength(0);
    const open = page.root.findAll(
      (node) => node.type === 'button' && node.props.children === '打开作品',
    )[0]!;
    await click(open);
    expect(input.onNavigate).toHaveBeenCalledWith('projects');
    const readonly = await render(
      createElement(ReferenceWorkflowPage, {
        ...input,
        readOnly: true,
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings,
      }),
    );
    expect(find(readonly, 'data-reference-workflow-toggle', 'writing').props.disabled).toBe(true);
    expect(find(readonly, 'data-reference-workflow-save', true).props.disabled).toBe(true);
    expect(onSaveSettings).not.toHaveBeenCalled();
  });

  it('双击只保存一次，失败后仍能保存原选择', async () => {
    let release!: (value: boolean) => void;
    const onSaveSettings = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...props(),
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings,
      }),
    );
    await click(find(page, 'data-reference-workflow-preset', 'review-only'));
    const button = find(page, 'data-reference-workflow-save', true);
    await act(async () => {
      (button.props.onClick as () => void)();
      (button.props.onClick as () => void)();
    });
    expect(onSaveSettings).toHaveBeenCalledTimes(1);
    await act(async () => release(false));
    expect(find(page, 'data-reference-workflow-save', true).props.disabled).toBe(false);
    expect(find(page, 'data-reference-workflow-toggle', 'writing').props['aria-pressed']).toBe(
      false,
    );
  });

  it('切换作品不沿用上一部未保存选择，网络异常有重试状态', async () => {
    const onSaveSettings = vi.fn().mockRejectedValue(new Error('bridge unavailable'));
    const input = { ...props(), settings: DEFAULT_APP_SETTINGS, onSaveSettings };
    const page = await render(createElement(ReferenceWorkflowPage, input));
    await click(find(page, 'data-reference-workflow-preset', 'review-only'));
    await click(find(page, 'data-reference-workflow-save', true));
    expect(find(page, 'role', 'status').props.children).toBe('保存失败，修改仍在，可重试。');
    await act(async () =>
      page.update(
        createElement(ReferenceWorkflowPage, {
          ...input,
          projectId: '22222222-2222-4222-8222-222222222222',
        }),
      ),
    );
    expect(find(page, 'data-reference-workflow-toggle', 'writing').props['aria-pressed']).toBe(
      true,
    );
    expect(find(page, 'data-reference-workflow-save', true).props.disabled).toBe(true);
  });
});

describe('流程的未保存保护', () => {
  it('默认流程不冒充已保存，未提交的选择进入全局离开保护', async () => {
    const onSaveSettings = vi.fn().mockResolvedValue(true);
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...props(),
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings,
      }),
    );
    expect(
      page.root.findAll((node) => node.type === 'span' && node.props.children === '使用默认流程'),
    ).toHaveLength(1);
    await click(find(page, 'data-reference-workflow-preset', 'review-only'));
    expect(registeredUnsavedChangeLabels()).toContain('创作流程');
    await click(find(page, 'data-reference-workflow-save', true));
    expect(registeredUnsavedChangeLabels()).not.toContain('创作流程');
  });
});

describe('撤销流程调整', () => {
  it('恢复已保存选择并解除离开保护', async () => {
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...props(),
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings: vi.fn(),
      }),
    );
    await click(find(page, 'data-reference-workflow-preset', 'review-only'));
    const reset = page.root.findAll(
      (node) => node.type === 'button' && node.props.children === '撤销调整',
    )[0]!;
    await click(reset);
    expect(registeredUnsavedChangeLabels()).not.toContain('创作流程');
    expect(find(page, 'data-reference-workflow-toggle', 'writing').props['aria-pressed']).toBe(
      true,
    );
  });
});

function progressBridge() {
  const chapter = { id: 'chapter-a', title: '渡口', activeDraftId: 'draft-a' };
  return {
    planning: {
      listStructure: vi.fn(async () => ({
        state: 'success',
        data: { projectId, volumes: [{ chapters: [chapter] }] },
      })),
      getBrief: vi.fn(async () => ({
        state: 'success',
        data: {
          id: null,
          concept: '渡口重逢',
          readingPromise: '',
          protagonistGoal: '',
          coreConflict: '',
          endingIntent: '',
        },
      })),
      listPlotNodes: vi.fn(async () => ({
        state: 'success',
        data: { nodes: [{ id: 'plot-a', title: '重逢' }] },
      })),
    },
    candidate: { list: vi.fn(async () => ({ state: 'success', data: { candidates: [] } })) },
    version: {
      list: vi.fn(async () => ({
        state: 'success',
        data: {
          finalVersionId: 'version-a',
          versions: [
            {
              versionId: 'version-a',
              projectId,
              chapterId: chapter.id,
              title: '第一稿',
              createdAt: '2026-12-31T00:00:00Z',
            },
          ],
        },
      })),
    },
    validation: {
      list: vi.fn(async () => ({ state: 'success', data: { batches: [], issues: [] } })),
    },
  };
}

describe('自定义流程真实进度与产物', () => {
  it('进入只读进度不生成，作者点击下一步才按精确章节打开检查', async () => {
    const input = props();
    const onOpenReview = vi.fn();
    const onNavigateTarget = vi.fn();
    const bridge = progressBridge();
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...input,
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings: vi.fn(),
        progress: { bridge, chapterId: 'chapter-a', onOpenReview, onNavigateTarget },
      }),
    );
    expect(bridge.version.list).toHaveBeenCalledWith(projectId, 'chapter-a');
    expect(
      page.root.findAll((node) => node.props['data-reference-workflow-open'] !== undefined),
    ).toHaveLength(0);
    expect(input.onWritingAction).not.toHaveBeenCalled();
    expect(onOpenReview).not.toHaveBeenCalled();
    await click(find(page, 'data-workflow-next', 'review'));
    expect(onOpenReview).toHaveBeenCalledWith('chapter-a', 'version-a');
    await click(find(page, 'data-workflow-artifact', 'delivery'));
    expect(onNavigateTarget).toHaveBeenCalledWith({
      type: 'version',
      projectId,
      chapterId: 'chapter-a',
      versionId: 'version-a',
      query: null,
    });
  });

  it('未保存流程和只读作品不执行下一步，当前记录仍可查看', async () => {
    const onOpenReview = vi.fn();
    const input = {
      ...props(),
      settings: DEFAULT_APP_SETTINGS,
      onSaveSettings: vi.fn(),
      progress: {
        bridge: progressBridge(),
        chapterId: 'chapter-a',
        onOpenReview,
        onNavigateTarget: vi.fn(),
      },
    };
    const page = await render(createElement(ReferenceWorkflowPage, input));
    await click(find(page, 'data-reference-workflow-preset', 'review-only'));
    expect(find(page, 'data-workflow-next', 'review').props.disabled).toBe(true);
    await act(async () =>
      page.update(createElement(ReferenceWorkflowPage, { ...input, readOnly: true })),
    );
    expect(find(page, 'data-workflow-next', 'review').props.disabled).toBe(true);
    expect(onOpenReview).not.toHaveBeenCalled();
  });

  it('指定章节已删除时不产生下一步，可选其他章节恢复', async () => {
    const input = props();
    const onOpenReview = vi.fn();
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...input,
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings: vi.fn(),
        progress: {
          bridge: progressBridge(),
          chapterId: 'deleted',
          onOpenReview,
          onNavigateTarget: vi.fn(),
        },
      }),
    );
    expect(
      page.root.findAll((node) => node.props['data-workflow-next'] !== undefined),
    ).toHaveLength(0);
    await act(async () =>
      (find(page, 'aria-label', '流程章节').props.onChange as (event: unknown) => void)({
        target: { value: 'chapter-a' },
      }),
    );
    await click(find(page, 'data-workflow-next', 'review'));
    expect(onOpenReview).toHaveBeenCalledWith('chapter-a', 'version-a');
  });
});

describe('流程异步读取保护', () => {
  it('切换章节后旧响应不覆盖新章节进度', async () => {
    let finishOld!: (value: {
      state: string;
      data: {
        projectId: string;
        volumes: { chapters: { id: string; title: string; activeDraftId: string }[] }[];
      };
    }) => void;
    const oldBridge = {
      ...progressBridge(),
      planning: {
        ...progressBridge().planning,
        listStructure: vi.fn(
          () =>
            new Promise<{
              state: string;
              data: {
                projectId: string;
                volumes: { chapters: { id: string; title: string; activeDraftId: string }[] }[];
              };
            }>((resolve) => {
              finishOld = resolve;
            }),
        ),
      },
    };
    const callbacks = { onOpenReview: vi.fn(), onNavigateTarget: vi.fn() };
    const input = { ...props(), settings: DEFAULT_APP_SETTINGS, onSaveSettings: vi.fn() };
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...input,
        progress: { ...callbacks, bridge: oldBridge, chapterId: 'old-chapter' },
      }),
    );
    await act(async () =>
      page.update(
        createElement(ReferenceWorkflowPage, {
          ...input,
          progress: { ...callbacks, bridge: progressBridge(), chapterId: 'chapter-a' },
        }),
      ),
    );
    await act(async () =>
      finishOld({
        state: 'success',
        data: {
          projectId,
          volumes: [
            { chapters: [{ id: 'old-chapter', title: '旧章', activeDraftId: 'old-draft' }] },
          ],
        },
      }),
    );
    expect(find(page, 'aria-label', '流程章节').props.value).toBe('chapter-a');
    await click(find(page, 'data-workflow-next', 'review'));
    expect(callbacks.onOpenReview).toHaveBeenCalledWith('chapter-a', 'version-a');
  });

  it('读取失败显示重试，不显示虚假完成或下一步', async () => {
    const base = progressBridge();
    const listStructure = vi
      .fn()
      .mockResolvedValueOnce({ state: 'failure' })
      .mockImplementation(base.planning.listStructure);
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...props(),
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings: vi.fn(),
        progress: {
          bridge: { ...base, planning: { ...base.planning, listStructure } },
          chapterId: 'chapter-a',
          onOpenReview: vi.fn(),
          onNavigateTarget: vi.fn(),
        },
      }),
    );
    expect(
      page.root.findAll((node) => node.props['data-workflow-next'] !== undefined),
    ).toHaveLength(0);
    expect(find(page, 'role', 'alert').props.children).toBe('暂时无法读取章节，请重试。');
    await click(find(page, 'data-workflow-refresh', true));
    expect(find(page, 'data-workflow-next', 'review').props.disabled).toBe(false);
  });
});

describe('未定稿的建议稿入口', () => {
  const noFinalBridge = () => ({
    ...progressBridge(),
    version: {
      list: vi.fn(async () => ({ state: 'success', data: { finalVersionId: null, versions: [] } })),
    },
  });
  it('只在作者点击后打开同章逐章生成工具，不启动生成或定稿', async () => {
    const input = props();
    const onNavigateTarget = vi.fn();
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...input,
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings: vi.fn(),
        progress: {
          bridge: noFinalBridge(),
          chapterId: 'chapter-a',
          onOpenReview: vi.fn(),
          onNavigateTarget,
        },
      }),
    );
    expect(onNavigateTarget).not.toHaveBeenCalled();
    await click(find(page, 'data-workflow-generate', true));
    expect(onNavigateTarget).toHaveBeenCalledWith({
      type: 'writing-action',
      projectId,
      chapterId: 'chapter-a',
      generationMode: 'chapter',
    });
    expect(input.onWritingAction).not.toHaveBeenCalled();
  });
  it.each([true, false])('尊重只读/模型未连接状态 (%s)', async (readOnly) => {
    const input = { ...props(), providerAvailable: false, readOnly };
    const onNavigateTarget = vi.fn();
    const page = await render(
      createElement(ReferenceWorkflowPage, {
        ...input,
        settings: DEFAULT_APP_SETTINGS,
        onSaveSettings: vi.fn(),
        progress: {
          bridge: noFinalBridge(),
          chapterId: 'chapter-a',
          onOpenReview: vi.fn(),
          onNavigateTarget,
        },
      }),
    );
    const action = find(page, 'data-workflow-generate', true);
    expect(action.props.disabled).toBe(readOnly);
    if (!readOnly) {
      await click(action);
      expect(input.onNavigate).toHaveBeenCalledWith('agents');
    }
    expect(onNavigateTarget).not.toHaveBeenCalled();
  });
});
