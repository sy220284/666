import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { createElement as createReactElement, ReactElement } from 'react';
import type {
  GenerationIntent,
  MemoryRecallPreview,
  MemoryRecallResult,
  ProviderSummary,
} from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { SemanticMemoryPanel } from '../../apps/desktop/renderer/src/features/writing/semantic-memory-panel.js';
import { MemoryRecallReceipt } from '../../apps/desktop/renderer/src/features/writing/memory-recall-receipt.js';
import { contractInput } from '../testkit/strict-test-doubles.js';
const req = createRequire(new URL('../../apps/desktop/renderer/package.json', import.meta.url));
const { createElement } = req('react') as { createElement: typeof createReactElement };
interface Node {
  readonly type: string;
  readonly props: {
    readonly onClick: () => void;
    readonly onChange: (event: { currentTarget: { value?: string; checked?: boolean } }) => void;
    readonly maxLength?: number;
    readonly type?: string;
  };
  readonly children: readonly (string | Node)[];
  findAll(predicate: (node: Node) => boolean): Node[];
}
const { act, create } = req('react-test-renderer') as {
  act: (work: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => { root: Node; unmount(): void };
};
const success = (data: unknown) => ({ state: 'success', data, requestId: 'test', generation: 1 });
const intent = contractInput<Extract<GenerationIntent, { runType: 'chapter' }>>({
  runType: 'chapter',
  source: { sourceType: 'direct_chapter_goal', chapterGoal: '两人重逢' },
  targetLanguage: 'zh-CN',
  targetCharacters: 1500,
  styleInstructions: [],
});
const providers = contractInput<ProviderSummary[]>([
  { id: 'model-a', name: '我的连接', model: 'author-choice' },
]);
const preview = contractInput<MemoryRecallPreview>({
  scope: {
    query: '重逢信物',
    intentKey: 'key',
    rangeStart: 1,
    rangeEnd: 20,
    offset: 0,
    maxCharacters: 12000,
  },
  snapshotHash: 'a'.repeat(64),
  priorChapterCount: 5,
  finalizedChapterCount: 1,
  totalPassages: 1,
  nextOffset: null,
  sentCharacters: 12,
  passages: [
    { id: 'source', text: '他把铜铃放在她的掌心。', chapterTitle: '约定', chapterPosition: 1 },
  ],
});
const receipt = contractInput<MemoryRecallResult>({
  runId: 'run-a',
  status: 'current',
  query: '重逢信物',
  evidence: [
    { id: 'source', quote: '他把铜铃放在她的掌心。', chapterTitle: '约定', chapterPosition: 1 },
  ],
});
function setup(empty = false) {
  const project = vi.fn(async (input: { view: string }) =>
    success(
      input.view === 'memory_recall_preview'
        ? { view: input.view, preview }
        : { view: input.view, result: { ...receipt, evidence: empty ? [] : receipt.evidence } },
    ),
  );
  const start = vi.fn(async (_input: unknown) =>
    success({ run: { runId: 'run-a', status: 'running' } }),
  );
  const getRun = vi.fn(async () =>
    success({ runId: 'run-a', status: 'succeeded', inputTokens: 120, outputTokens: 30 }),
  );
  const cancel = vi.fn(async () => success({ runId: 'run-a', status: 'cancelled' }));
  const bridge = contractInput<RendererBridgeAdapter>({
    storyKnowledge: { project },
    generation: { start, getRun, cancel },
  });
  return { project, start, getRun, cancel, bridge };
}
const text = (node: Node): string =>
  node.children.map((c) => (typeof c === 'string' ? c : text(c))).join('');
function button(root: Node, label: string) {
  const node = root.findAll((n) => n.type === 'button' && text(n) === label)[0];
  if (!node) throw Error('Missing button ' + label);
  return node;
}
const flush = async () => {
  for (let n = 0; n < 8; n += 1) await Promise.resolve();
};
afterEach(() => vi.unstubAllGlobals());
describe('author-directed semantic memory UI', () => {
  it('never calls a model on entry/preview and keeps exact selected evidence request-local', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const f = setup();
    const onSelect = vi.fn();
    let tree: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        createElement(SemanticMemoryPanel, {
          bridge: f.bridge,
          projectId: 'p',
          chapterId: 'c',
          providers,
          providerId: 'model-a',
          intent,
          onSelect,
        }),
      );
    });
    expect(f.start).not.toHaveBeenCalled();
    expect(f.project).not.toHaveBeenCalled();
    await act(async () => {
      tree!.root
        .findAll((n) => n.type === 'input' && n.props.maxLength === 500)[0]!
        .props.onChange({ currentTarget: { value: '重逢信物' } });
    });
    await act(async () => {
      button(tree!.root, '预览本次范围').props.onClick();
      await flush();
    });
    expect(f.project).toHaveBeenCalledTimes(1);
    expect(f.start).not.toHaveBeenCalled();
    await act(async () => {
      button(tree!.root, '确认发送并查找').props.onClick();
      await flush();
    });
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.start.mock.calls[0]?.[0]).toMatchObject({
      providerId: 'model-a',
      researchReferences: [],
      intent: {
        memoryRecall: { authorApproved: true, expectedSnapshotHash: preview.snapshotHash },
      },
    });
    expect(f.getRun).toHaveBeenCalledWith('p', 'run-a');
    await act(async () => {
      tree!.root
        .findAll((n) => n.type === 'input' && n.props.type === 'checkbox')[0]!
        .props.onChange({ currentTarget: { checked: true } });
    });
    await act(async () => {
      button(tree!.root, '用于本次写作').props.onClick();
    });
    expect(onSelect).toHaveBeenLastCalledWith({ runId: 'run-a', evidenceIds: ['source'] });
    await act(async () => {
      tree!.root
        .findAll((n) => n.type === 'input' && n.props.maxLength === 500)[0]!
        .props.onChange({ currentTarget: { value: '另一条线索' } });
    });
    expect(onSelect).toHaveBeenLastCalledWith(undefined);
    expect(f.start).toHaveBeenCalledTimes(1);
    await act(async () => tree!.unmount());
  });
  it('does not start a model in a read-only project even after a local preview', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const f = setup();
    let tree: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        createElement(SemanticMemoryPanel, {
          bridge: f.bridge,
          projectId: 'p',
          chapterId: 'c',
          providers,
          providerId: 'model-a',
          intent,
          readOnly: true,
        }),
      );
    });
    await act(async () => {
      tree!.root
        .findAll((n) => n.type === 'input' && n.props.maxLength === 500)[0]!
        .props.onChange({ currentTarget: { value: '重逢信物' } });
    });
    await act(async () => {
      button(tree!.root, '预览本次范围').props.onClick();
      await flush();
    });
    await act(async () => {
      button(tree!.root, '确认发送并查找').props.onClick();
      await flush();
    });
    expect(f.start).not.toHaveBeenCalled();
    await act(async () => tree!.unmount());
  });
  it('shows abstention and persisted usage without restarting a task from history', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const f = setup(true);
    let tree: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        createElement(MemoryRecallReceipt, {
          bridge: f.bridge,
          projectId: 'p',
          chapterId: 'c',
          runId: 'run-a',
        }),
      );
    });
    expect(f.project).not.toHaveBeenCalled();
    await act(async () => {
      button(tree!.root, '查看查找记录').props.onClick();
      await flush();
    });
    expect(text(tree!.root)).toContain('本批未找到相关线索');
    expect(text(tree!.root)).toContain('输入120');
    expect(f.start).not.toHaveBeenCalled();
    await act(async () => tree!.unmount());
  });
});
