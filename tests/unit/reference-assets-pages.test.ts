import { createRequire } from 'node:module';

import type { ProjectWorkspaceSummary } from '@worldforge/contracts';
import type { createElement as createReactElement, ReactElement } from 'react';
import type { renderToStaticMarkup as renderReactToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CanonWorkbench as CanonCoreWorkbench } from '../../apps/desktop/renderer/src/features/canon/canon-core-workbench.js';
import { StoryKnowledgeWorkspace } from '../../apps/desktop/renderer/src/features/canon/story-knowledge-workspace.js';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import {
  ReferenceKnowledgePage,
  ReferenceMaterialsPage,
  type ReferenceAssetsPageProps,
} from '../../apps/desktop/renderer/src/features/reference-assets/reference-assets-pages.js';
import { ReferenceStyleTransferPanel } from '../../apps/desktop/renderer/src/features/reference-assets/reference-style-transfer.js';
import { contractInput, strictTestDouble } from '../testkit/strict-test-doubles.js';

const observed = vi.hoisted(() => ({
  calls: [] as { name: string; props: Record<string, unknown> }[],
}));
vi.mock('../../apps/desktop/renderer/src/features/canon/canon-workbench.js', () => ({
  CanonWorkbench: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'canon', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/canon/entity-canon-panel.js', () => ({
  EntityCanonPanel: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'entities', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/canon/story-knowledge-panel.js', () => ({
  StoryKnowledgePanel: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'knowledge', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/checks/checks-workbench.js', () => ({
  ChecksWorkbench: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'checks', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/planning/idea-capsule-panel.js', () => ({
  IdeaCapsulePanel: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'ideas', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/research/research-workbench.js', () => ({
  ResearchWorkbench: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'research', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/settings/longform-ai-settings.js', () => ({
  LongformAiSettingsPanel: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'style', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/planning/outline/plot-tree.js', () => ({
  PlotTree: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'plot', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/planning/outline/plot-node-dialog.js', () => ({
  PlotNodeDialog: () => null,
}));
vi.mock('../../apps/desktop/renderer/src/features/planning/scenes/scene-beat-panel.js', () => ({
  SceneBeatPanel: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'scenes', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/features/writing/candidate-review-panel.js', () => ({
  CandidateReviewPanel: (props: Record<string, unknown>) => {
    observed.calls.push({ name: 'candidate', props });
    return null;
  },
}));
vi.mock('../../apps/desktop/renderer/src/bridge/use-bridge-resource.js', () => ({
  useBridgeQuery: (key: string) => ({
    state: 'success',
    error: null,
    refresh: vi.fn(),
    data: key.startsWith('reference-style-draft:')
      ? { draftId: 'draft-1', revision: 7, blocks: [] }
      : key.startsWith('reference-style-transfer:')
        ? {
            activeStyleProfileId: 'style-1',
            styleProfiles: [{ id: 'style-1', name: '清爽叙事', instructions: ['少用修饰词'] }],
          }
        : {
            entities: [],
            nodes: [],
            volumes: [
              { id: 'volume-1', title: '第一卷', chapters: [{ id: 'chapter-1', title: '第一章' }] },
            ],
          },
  }),
}));

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
const { renderToStaticMarkup } = rendererRequire('react-dom/server') as {
  readonly renderToStaticMarkup: typeof renderReactToStaticMarkup;
};
interface TestNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: readonly (TestNode | string)[];
  findAll(predicate: (node: TestNode) => boolean): TestNode[];
}
const { act, create } = rendererRequire('react-test-renderer') as {
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
  readonly create: (element: ReactElement) => {
    readonly root: TestNode;
    update(element: ReactElement): void;
    unmount(): void;
  };
};
const project = contractInput<ProjectWorkspaceSummary>({
  projectId: 'project-1',
  name: '山海',
  databaseMode: 'read-write',
});
const base: ReferenceAssetsPageProps = {
  bridge: strictTestDouble<RendererBridgeAdapter>('reference assets bridge', {}),
  project,
  providers: [],
  selectedEntityId: 'character-1',
  selectedChapterId: 'chapter-1',
  onNavigate: vi.fn(),
  onNavigateReference: vi.fn(),
  onOpenProjects: vi.fn(),
  onReturn: vi.fn(),
};

beforeEach(() => {
  observed.calls.length = 0;
});

describe('素材与知识页真实入口', () => {
  it('无作品时显示打开入口，不启动作品读取或生成', () => {
    const html = renderToStaticMarkup(
      createElement(ReferenceKnowledgePage, {
        ...base,
        project: null,
        destination: 'style-transfer',
      }),
    );
    expect(html).toContain('先打开一部作品');
    expect(html).toContain('选择作品');
    expect(observed.calls).toHaveLength(0);
  });
  it('素材库使用原研究资料组件与真实项目', () => {
    renderToStaticMarkup(
      createElement(ReferenceMaterialsPage, { ...base, selectedNoteId: 'note-1' }),
    );
    expect(observed.calls.at(-1)).toMatchObject({
      name: 'research',
      props: { embedded: true, projectId: project.projectId, selectedNoteId: 'note-1' },
    });
  });
  it.each([
    ['inspiration', 'ideas'],
    ['settings-management', 'canon'],
    ['characters', 'entities'],
    ['scenes', 'scenes'],
    ['plot', 'plot'],
    ['style', 'style'],
    ['evaluation', 'checks'],
  ] as const)('快捷入口 %s 只打开对应业务页', (destination, name) => {
    renderToStaticMarkup(createElement(ReferenceKnowledgePage, { ...base, destination }));
    expect(observed.calls.at(-1)?.name).toBe(name);
    if (destination === 'characters')
      expect(observed.calls.at(-1)?.props.entityTypeFilter).toBe('character');
    if (destination === 'style') expect(observed.calls.at(-1)?.props.section).toBe('style');
  });
  it('设定管理保留连续性、伏笔与智能审阅分区', async () => {
    let view!: ReturnType<typeof create>;
    await act(async () => {
      view = create(
        createElement(ReferenceKnowledgePage, { ...base, destination: 'settings-management' }),
      );
    });
    try {
      expect(observed.calls.at(-1)).toMatchObject({
        name: 'canon',
        props: { section: 'entities', projectId: project.projectId },
      });
      await act(async () => {
        (observed.calls.at(-1)!.props.onSectionChange as (section: string) => void)('proposals');
      });
      expect(observed.calls.at(-1)).toMatchObject({
        name: 'canon',
        props: { section: 'proposals' },
      });
    } finally {
      await act(async () => view.unmount());
    }
  });
  it('只读作品继续传递原有写入保护', () => {
    renderToStaticMarkup(
      createElement(ReferenceKnowledgePage, {
        ...base,
        destination: 'characters',
        project: { ...project, databaseMode: 'read-only' },
      }),
    );
    expect(observed.calls.at(-1)?.props.readOnly).toBe(true);
  });
  it('设定页故事知识入口在没有预选章节时也能选择真实章节', () => {
    const html = renderToStaticMarkup(
      createElement(CanonCoreWorkbench, {
        bridge: base.bridge,
        projectId: project.projectId,
        projectName: project.name,
        readOnly: false,
        section: 'knowledge',
        selectedChapterId: null,
        onSectionChange: vi.fn(),
        onNavigate: base.onNavigate,
      }),
    );
    expect(html).toContain('data-story-knowledge-chapter');
    expect(html).toContain('第一卷 / 第一章');
  });
  it('从知识入口直接选章，按当前作品与明确章节查询，不带入另一作品的选择', async () => {
    const props = {
      bridge: base.bridge,
      projectId: project.projectId,
      readOnly: true,
      selectedEntityId: null,
      selectedChapterId: null,
      onNavigate: base.onNavigate,
    };
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(StoryKnowledgeWorkspace, props));
    });
    try {
      expect(observed.calls.at(-1)?.props.selectedChapterId).toBeNull();
      const selector = renderer.root.findAll(
        (node) => node.props['data-story-knowledge-chapter'] !== undefined,
      )[0]!;
      expect(selector.props.disabled).toBe(false);
      const selectChapter = selector.props.onChange;
      if (typeof selectChapter !== 'function') throw new Error('缺少章节选择操作');
      await act(async () => selectChapter({ target: { value: 'chapter-1' } }));
      expect(observed.calls.at(-1)?.props).toMatchObject({
        projectId: project.projectId,
        selectedChapterId: 'chapter-1',
        readOnly: true,
      });
      await act(async () =>
        renderer.update(
          createElement(StoryKnowledgeWorkspace, { ...props, projectId: 'project-2' }),
        ),
      );
      expect(observed.calls.at(-1)?.props).toMatchObject({
        projectId: 'project-2',
        selectedChapterId: null,
      });
    } finally {
      await act(async () => renderer.unmount());
    }
  });
  it('知识库可从真实人物与章节选择查看范围', () => {
    const html = renderToStaticMarkup(createElement(ReferenceKnowledgePage, base));
    expect(html).toContain('查看范围');
    expect(html).toContain('全书');
    expect(observed.calls.at(-1)).toMatchObject({
      name: 'knowledge',
      props: { embedded: true, projectId: project.projectId, selectedChapterId: 'chapter-1' },
    });
  });
});

describe('风格迁移接入建议稿', () => {
  it('准备要求后进入已有改写审阅，不直接调用模型或改正文', async () => {
    let renderer: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        createElement(ReferenceStyleTransferPanel, {
          bridge: base.bridge,
          project,
          onManageStyle: vi.fn(),
        }),
      );
    });
    try {
      expect(observed.calls).toHaveLength(0);
      const button = renderer!.root.findAll(
        (node) => node.type === 'button' && node.children.includes('准备改写'),
      )[0]!;
      await act(async () => {
        (button.props.onClick as () => void)();
      });
      const candidate = observed.calls.find((entry) => entry.name === 'candidate');
      expect(candidate?.props.initialGenerationMode).toBe('rewrite');
      expect(candidate?.props.initialGenerationInstruction).toContain('清爽叙事');
      expect(candidate?.props.initialGenerationInstruction).toContain('不新增或删除故事事实');
      expect(candidate?.props.draft).toMatchObject({ draftId: 'draft-1', revision: 7 });
    } finally {
      await act(async () => renderer!.unmount());
    }
  });
});
