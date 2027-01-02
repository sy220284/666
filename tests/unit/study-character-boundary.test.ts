import { createRequire } from 'node:module';
import type { createElement as reactCreate, ReactElement } from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { contractInput } from '../testkit/strict-test-doubles.js';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';

const ui = createRequire(new URL('../../apps/desktop/renderer/package.json', import.meta.url));
const { createElement } = ui('react') as { createElement: typeof reactCreate };
interface NodeView {
  type: string;
  children: (string | NodeView)[];
  props: Record<string, unknown>;
  findAll: (match: (n: NodeView) => boolean) => NodeView[];
}
interface View {
  root: NodeView;
  toJSON: () => unknown;
  unmount: () => void;
}
const { act, create } = ui('react-test-renderer') as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (el: ReactElement) => View;
};
let view: View | undefined;
afterEach(async () => {
  await act(async () => {
    view?.unmount();
  });
  view = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('从研究切回正文，只显示本作品的有效人物和知情范围，不能回退到同名参考人物', async () => {
  vi.useFakeTimers();
  const portal = ui('react-dom') as { createPortal: (child: ReactElement) => ReactElement };
  vi.spyOn(portal, 'createPortal').mockImplementation((child) => child);
  const { CharacterPeek } =
    await import('../../apps/desktop/renderer/src/features/writing/character-peek.js');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = new EventTarget();
  const doc = new EventTarget();
  class SampleText {
    data = '林青';
    get length() {
      return this.data.length;
    }
  }
  const node = new SampleText();
  const caret = vi.fn(() => ({ offsetNode: node, offset: 2 }));
  vi.stubGlobal('Text', SampleText);
  vi.stubGlobal(
    'document',
    Object.assign(doc, {
      body: {},
      caretPositionFromPoint: caret,
      createRange: () => ({
        setStart: vi.fn(),
        setEnd: vi.fn(),
        getBoundingClientRect: () => ({ left: 5, right: 25, top: 0, bottom: 20 }),
      }),
    }),
  );
  vi.stubGlobal('window', {
    setTimeout,
    clearTimeout,
    innerWidth: 30,
    getSelection: () => ({ isCollapsed: true }),
  });
  const el = Object.assign(host, { matches: () => true, contains: () => false });
  const study = vi.fn();
  const person = {
    name: '林青',
    entityType: 'character',
    aliases: [],
    status: 'active',
    id: 'author',
  };
  const project = vi.fn(async ({ characterId }: { characterId: string }) => ({
    state: 'success',
    data: {
      view: 'character_card',
      character: { ...person, id: characterId, summary: '本书旅人' },
      states: [{ id: 'a', key: '行程', value: 2 }],
      knowledge: [
        { information: '书信', status: 'knows', sourceChapter: '上章' },
        { information: '密道', status: 'unknown' },
      ],
      relationships: [
        { id: 'r', fromCharacterName: '林青', toCharacterName: '赵琪', label: '师徒' },
      ],
      facts: [{ id: 'f', key: '家乡', value: '云城' }],
    },
  }));
  const list = vi.fn(async () => ({
    state: 'success',
    data: {
      entities: [
        person,
        { ...person, id: 'other', aliases: ['小青'] },
        { ...person, status: 'archived', id: '旧人物' },
        { ...person, id: '非人物', entityType: 'location' },
      ],
    },
  }));
  const bridge = contractInput<RendererBridgeAdapter>({
    research: { study },
    canon: { list },
    storyKnowledge: { project },
  });
  const navigate = vi.fn();
  await act(async () => {
    view = create(
      createElement(CharacterPeek, {
        bridge,
        projectId: 'own',
        chapterId: 'now',
        chapterTitle: '起程',
        host: { current: contractInput<HTMLDivElement>(el) },
        onNavigate: navigate,
      }),
    );
  });
  const move = async (type = 'pointermove', extra: Record<string, unknown> = {}) =>
    act(async () => {
      host.dispatchEvent(
        Object.assign(new Event(type), { clientX: 18, clientY: 8, detail: 1, ...extra }),
      );
      await vi.advanceTimersByTimeAsync(410);
    });
  const fire = async (type: string, label: string, event = 'onClick') =>
    act(async () => {
      const n = view!.root.findAll(
        (v) => v.type === type && v.children.join('').includes(label),
      )[0]!;
      await (n.props[event] as () => void)();
    });
  const output = () => JSON.stringify(view!.toJSON());
  await move('pointermove', { buttons: 1 });
  await move('pointermove', { pointerType: 'touch' });
  await move('pointermove', { clientY: 25 });
  expect(list).not.toHaveBeenCalled();
  await move('click');
  expect(output()).toContain('同名人物');
  expect(output()).not.toContain('旧人物');
  expect(output()).not.toContain('非人物');
  await fire('button', 'author');
  expect(output()).toContain('云城');
  expect(output()).toContain('书信');
  expect(output()).toContain('师徒');
  await fire('button', '打开人物设定');
  expect(navigate).toHaveBeenCalledWith({
    type: 'entity',
    projectId: 'own',
    entityId: 'author',
    query: null,
  });
  await fire('aside', '', 'onPointerLeave');
  await fire('aside', '', 'onPointerEnter');
  await fire('aside', '', 'onFocus');
  await act(async () => {
    doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  });
  expect(output()).toBe('null');
  node.data = '小青';
  project.mockRejectedValueOnce(new Error('offline'));
  await move();
  expect(output()).toContain('人物卡暂时无法读取');
  await act(async () => {
    doc.dispatchEvent(new Event('scroll'));
  });
  expect(output()).toBe('null');
  node.data = '外书';
  await move();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(550);
  });
  expect(output()).toBe('null');
  expect(study).not.toHaveBeenCalled();
  expect(project).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: 'own', chapterId: 'now', characterId: 'other' }),
    expect.anything(),
  );
});
