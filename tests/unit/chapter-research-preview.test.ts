import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { createElement as createReactElement, ReactElement } from 'react';
import type { GenerationIntent } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { ChapterContextPreview } from '../../apps/desktop/renderer/src/features/writing/chapter-context-preview.js';
import {
  removeResearchReferenceSelection,
  setResearchReferenceSelected,
} from '../../apps/desktop/renderer/src/bridge/research-reference-selection.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const requireRenderer = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = requireRenderer('react') as { createElement: typeof createReactElement };
interface Node {
  type: string;
  props: Record<string, unknown>;
  children: readonly (string | Node)[];
  findAll(fn: (node: Node) => boolean): Node[];
}
const { act, create } = requireRenderer('react-test-renderer') as {
  act: (fn: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => { root: Node; unmount(): void };
};
const text = (node: Node): string =>
  node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
const projectId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const note = { sourceType: 'note' as const, sourceId: '33333333-3333-4333-8333-333333333333' };
const message = '【作者显式研究资料】选中素材正文';
const intent = contractInput<Extract<GenerationIntent, { runType: 'chapter' }>>({
  runType: 'chapter',
  source: { sourceType: 'direct_chapter_goal', chapterGoal: '景物' },
  targetCharacters: 1000,
  targetLanguage: 'zh-CN',
  styleInstructions: [],
});
afterEach(() => {
  removeResearchReferenceSelection(projectId, note);
  vi.unstubAllGlobals();
});
describe('chapter research preview', () => {
  it('previews the current explicit selection, invalidates on removal and never sends a model request', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const start = vi.fn();
    let estimatedTokens = 100;
    const project = vi.fn().mockImplementation(async () => ({
      state: 'success',
      data: {
        view: 'chapter_assist',
        chapterTitle: '本章',
        context: {
          source: 'source',
          chapters: [],
          constraints: {
            sections: { P0: [], P1: [], P2: [], P3: [], P4: [] },
            budget: { usableTokens: 5000 },
            estimatedTokens,
            trimLog: [],
            conflicts: [],
          },
          researchMessage: message,
        },
      },
    }));
    const bridge = contractInput<RendererBridgeAdapter>({
      storyKnowledge: { project },
      generation: { start },
    });
    let view!: ReturnType<typeof create>;
    try {
      setResearchReferenceSelected(projectId, note, true);
      await act(async () => {
        view = create(
          createElement(ChapterContextPreview, {
            bridge,
            projectId,
            chapterId,
            revision: 1,
            providers: [],
            providerId: '',
            intent,
            onAddNote: vi.fn(),
          }),
        );
      });
      expect(project).not.toHaveBeenCalled();
      const read = view.root.findAll(
        (node) => node.type === 'button' && text(node) === '预览将引用的资料',
      )[0]!;
      await act(async () => {
        (read.props.onClick as () => void)();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(project).toHaveBeenCalledWith(
        expect.objectContaining({
          preview: expect.objectContaining({ researchReferences: [note] }),
        }),
        expect.anything(),
      );
      expect(text(view.root)).toContain(message);
      const meter = view.root.findAll((node) => node.type === 'meter')[0];
      expect(meter?.props).toMatchObject({
        min: 0,
        max: 5000,
        value: 100,
        'aria-label': '故事资料预计用量',
      });
      expect(text(view.root)).toContain('剩余 4900');
      // An oversized estimate must remain truthful while the visual meter stays bounded.
      estimatedTokens = 5050;
      const refresh = view.root.findAll(
        (node) => node.type === 'button' && text(node) === '重新核对资料',
      )[0]!;
      await act(async () => {
        (refresh.props.onClick as () => void)();
        await Promise.resolve();
        await Promise.resolve();
      });
      const full = view.root.findAll((node) => node.type === 'meter')[0];
      expect(full?.props).toMatchObject({
        max: 5000,
        value: 5000,
        'aria-valuetext': '预计使用 5050 / 5000 词元',
      });
      expect(text(view.root)).toContain('超出 50');
      expect(text(view.root)).toContain('资料接近或超出本次预算');
      await act(async () => {
        removeResearchReferenceSelection(projectId, note);
      });
      expect(text(view.root)).not.toContain(message);
      expect(view.root.findAll((node) => node.type === 'meter')).toHaveLength(0);
      expect(text(view.root)).toContain('所选素材已改变');
      expect(start).not.toHaveBeenCalled();
    } finally {
      if (view) await act(async () => view.unmount());
    }
  });
});
