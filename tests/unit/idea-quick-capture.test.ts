import { createRequire } from 'node:module';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdeaQuickCapture } from '../../apps/desktop/renderer/src/features/planning/idea-quick-capture.js';

const calls = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('../../apps/desktop/renderer/src/bridge/idea-capsule-client.js', () => ({
  runIdeaCapsuleOperation: calls.save,
}));
const require = createRequire(new URL('../../apps/desktop/renderer/package.json', import.meta.url));
const { createElement } = require('react') as { createElement: typeof createReactElement };
interface Node {
  type: unknown;
  props: Record<string, unknown>;
  children: readonly (Node | string)[];
  findAll(fn: (node: Node) => boolean): Node[];
}
interface Renderer {
  root: Node;
  unmount(): void;
}
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => Renderer;
};
const mounted: Renderer[] = [];
const refreshed = vi.fn(async () => undefined);
async function render(readOnly = false) {
  let view!: Renderer;
  await act(async () => {
    view = create(
      createElement(IdeaQuickCapture, {
        projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        readOnly,
        kinds: [
          ['plot', '情节'],
          ['character', '人物'],
        ],
        onSaved: refreshed,
      }),
    );
  });
  mounted.push(view);
  return view;
}
function field(view: Renderer, name: string) {
  return view.root.findAll((n) => n.props.name === name)[0]!;
}
async function change(view: Renderer, name: string, value: string) {
  await act(async () => {
    (field(view, name).props.onChange as (e: { target: { value: string } }) => void)({
      target: { value },
    });
  });
}
async function save(view: Renderer) {
  const form = view.root.findAll((n) => n.type === 'form')[0]!;
  await act(async () => {
    await (form.props.onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: vi.fn(),
    });
  });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls.save.mockReset();
  calls.save.mockResolvedValue({ state: 'success', data: { id: 'idea-1' } });
  refreshed.mockClear();
});
afterEach(async () => {
  await act(async () => {
    mounted.splice(0).forEach((v) => v.unmount());
  });
  vi.unstubAllGlobals();
});
describe('随手灵感记录', () => {
  it('无需智能连接，保存到既有灵感库后刷新列表', async () => {
    const view = await render();
    await change(view, 'title', '雨中的钟');
    await change(view, 'content', '主角每次撒谎，远处的钟就会响。');
    await save(view);
    expect(calls.save).toHaveBeenCalledWith(
      {
        operation: 'idea.create',
        input: {
          projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          ideaKind: 'plot',
          title: '雨中的钟',
          summary: '主角每次撒谎，远处的钟就会响。',
          content: '主角每次撒谎，远处的钟就会响。',
          divergenceLevel: 'safe',
          depthLevel: 'spark',
          sourceContext: {
            scopeType: 'project',
            scopeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            chapterId: null,
          },
        },
      },
      expect.objectContaining({ mode: 'reject' }),
    );
    expect(refreshed).toHaveBeenCalledOnce();
    expect(field(view, 'content').props.value).toBe('');
  });
  it('写入失败保留原文，不刷新列表', async () => {
    calls.save.mockResolvedValue({
      state: 'failure',
      error: { code: 'COMMON_INTERNAL_999', message: 'failed' },
    });
    const view = await render();
    await change(view, 'title', '雨中的钟');
    await change(view, 'content', '未保存原文');
    await save(view);
    expect(field(view, 'content').props.value).toBe('未保存原文');
    expect(refreshed).not.toHaveBeenCalled();
  });
  it('连续提交只写入一次', async () => {
    let complete!: (outcome: unknown) => void;
    calls.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const view = await render();
    await change(view, 'title', '雨中的钟');
    await change(view, 'content', '主角听见钟响。');
    const submit = view.root.findAll((node) => node.type === 'form')[0]!.props.onSubmit as (event: {
      preventDefault: () => void;
    }) => void;
    await act(async () => {
      submit({ preventDefault: vi.fn() });
      submit({ preventDefault: vi.fn() });
    });
    expect(calls.save).toHaveBeenCalledOnce();
    await act(async () => {
      complete({ state: 'success', data: { id: 'idea-1' } });
      await Promise.resolve();
    });
    expect(refreshed).toHaveBeenCalledOnce();
  });
  it('只读与空白输入均不能创建灵感', async () => {
    const view = await render(true);
    await change(view, 'title', '雨中的钟');
    await change(view, 'content', '原文');
    await save(view);
    expect(calls.save).not.toHaveBeenCalled();
    expect(
      view.root.findAll((n) => n.type === 'button' && n.props.type === 'submit')[0]!.props.disabled,
    ).toBe(true);
    const empty = await render();
    await save(empty);
    expect(calls.save).not.toHaveBeenCalled();
  });
});
