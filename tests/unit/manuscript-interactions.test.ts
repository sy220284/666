import { PublicationLedger } from '../../apps/desktop/renderer/src/features/data-tools/publication-ledger.js';
import { PublicationPresets } from '../../apps/desktop/renderer/src/features/data-tools/publication-presets.js';
import { ExportScope } from '../../apps/desktop/renderer/src/features/data-tools/export-scope.js';
import { RhythmOverview } from '../../apps/desktop/renderer/src/features/checks/rhythm-overview.js';
import type { ExportVersionCatalog, RhythmDashboard } from '@worldforge/contracts';
import { createRequire } from 'node:module';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Editor } from '@worldforge/editor-core';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { contractInput } from '../testkit/strict-test-doubles.js';
import { ManuscriptTools } from '../../apps/desktop/renderer/src/features/writing/manuscript-tools.js';
import { ChapterReader } from '../../apps/desktop/renderer/src/features/writing/chapter-reader.js';
import { QuickIdea } from '../../apps/desktop/renderer/src/features/writing/quick-idea.js';
const save = vi.hoisted(() => vi.fn());
vi.mock('../../apps/desktop/renderer/src/bridge/idea-capsule-client.js', () => ({
  runIdeaCapsuleOperation: save,
}));
vi.mock('../../apps/desktop/renderer/src/runtime/unsaved-changes.js', () => ({
  useUnsavedChangesGuard: () => ({ markDirty: vi.fn(), clearDirty: vi.fn() }),
}));
const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
const { act, create } = rendererRequire('react-test-renderer') as {
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
  readonly create: (element: ReactElement) => TestRenderer;
};

interface TestInstance {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: readonly (TestInstance | string)[];
  findAll(predicate: (node: TestInstance) => boolean): TestInstance[];
}

interface TestRenderer {
  readonly root: TestInstance;
  update(element: ReactElement): void;
  unmount(): void;
}

let root: TestRenderer;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
async function render(el: ReactElement) {
  await act(async () => {
    root = create(el);
  });
}
function find(type: string, label = '') {
  const node = root.root.findAll((n) => n.type === type && n.children.join('').includes(label))[0];
  if (!node) throw new Error(type + label);
  return node;
}
async function invoke(node: TestInstance, name = 'onClick', event: unknown = {}) {
  await act(async () => {
    await (node.props[name] as (e: unknown) => unknown)(event);
  });
}
const click = (label: string) => invoke(find('button', label));
const input = (type: string, value: string) =>
  invoke(find(type), 'onChange', { target: { value }, currentTarget: { value } });
const status = () => find('p').children.join('');
it('空行和分隔线两侧的正文不算相邻重复', async () => {
  const line = (text: string) => ({
    isTextblock: true,
    attrs: {},
    content: { size: text.length },
    textBetween: () => text,
  });
  const blocks = [line('甲'), line(''), line('甲'), { isTextblock: false }, line('甲'), line('甲')];
  const doc = {
    forEach: (fn: (node: unknown, pos: number) => void) =>
      blocks.forEach((item, index) => fn(item, index * 3)),
  };
  const editor = { current: contractInput<Editor>({ state: { doc, selection: { empty: true } } }) };
  await render(
    createElement(ManuscriptTools, { editor, close: vi.fn(), disabled: false, readOnly: false }),
  );
  await click('检查文字');
  expect(status()).toBe('发现 1 处可核对内容');
  expect(find('button', '相邻段落重复')).toBeDefined();
});

it('预览仅修改未锁定段，原文变化须重新核对，支持选区及分页', async () => {
  const tr = { docChanged: true, insertText: vi.fn() };
  const dispatch = vi.fn();
  const chain = {
    setTextSelection: vi.fn().mockReturnThis(),
    focus: vi.fn().mockReturnThis(),
    scrollIntoView: vi.fn().mockReturnThis(),
    run: vi.fn(),
  };
  const block = (s: string, locked = false) => ({
    isTextblock: true,
    attrs: { locked },
    content: { size: s.length },
    textBetween: (a: number, b: number) => s.slice(a, b),
  });
  const blocks = [
    block(' 甲 '),
    block(' 乙 ', true),
    { isTextblock: false },
    ...Array.from({ length: 35 }, () => block('丙 ')),
  ];
  const doc = {
    forEach: (fn: (node: unknown, pos: number) => void) =>
      blocks.forEach((item, index) => fn(item, index * 5)),
  };
  const state = { doc, tr, selection: { empty: true, from: 1, to: 4 } };
  const editor = {
    current: contractInput<Editor>({ state, chain: () => chain, view: { dispatch } }),
  };
  const close = vi.fn();
  await render(createElement(ManuscriptTools, { editor, close, disabled: false, readOnly: false }));
  await click('检查文字');
  expect(status()).toContain('发现');
  await click('显示更多');
  await click('不可见字符');
  expect(chain.run).toHaveBeenCalled();
  await click('去除首尾空格');
  expect(status()).toContain('跳过 1');
  await click('应用全部');
  expect(dispatch).toHaveBeenCalledWith(tr);
  expect(tr.insertText).toHaveBeenCalledTimes(36);
  await click('首行缩进');
  state.doc = { ...doc };
  await click('应用全部');
  expect(status()).toContain('重新');
  expect(dispatch).toHaveBeenCalledTimes(1);
  await input('select', 'selection');
  await click('检查文字');
  expect(status()).toContain('请先');
  state.selection.empty = false;
  await click('首行缩进');
  await click('应用全部');
  expect(tr.insertText).toHaveBeenLastCalledWith('　　甲', 1, 4);
  await click('全角字母');
  expect(status()).toContain('调整 0');
  await input('select', 'chapter');
  await click('关闭');
  expect(close).toHaveBeenCalled();
});
const chapters = [
  { id: 'one', title: '雨', finalVersionId: 'v1' },
  { id: 'two', title: '雪', finalVersionId: null },
];
const directory = { state: 'success', data: { volumes: [{ title: '卷', chapters }] } };
const text = (value: string) => ({ state: 'success', data: { blocks: [{ text: value }] } });
const toggle = (open = true) => invoke(find('details'), 'onToggle', { currentTarget: { open } });
it('目录按需读取，可切换定稿和当前稿，加载失败后重试', async () => {
  const listStructure = vi
    .fn()
    .mockResolvedValueOnce({ state: 'failure' })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(directory);
  const get = vi.fn().mockResolvedValue(text('定稿原文'));
  const open = vi
    .fn()
    .mockResolvedValueOnce({ state: 'failure' })
    .mockRejectedValueOnce(new Error('failed'))
    .mockResolvedValue(text('雪夜'));
  const bridge = contractInput<RendererBridgeAdapter>({
    planning: { listStructure },
    version: { get },
    draft: { open },
  });
  await render(createElement(ChapterReader, { bridge, projectId: 'book', previousId: 'one' }));
  await toggle(false);
  expect(listStructure).not.toHaveBeenCalled();
  await toggle();
  expect(status()).toContain('失败');
  await toggle();
  expect(status()).toContain('失败');
  await toggle();
  expect(find('article').children).toContain('定稿原文');
  await toggle();
  expect(listStructure).toHaveBeenCalledTimes(3);
  await input('input', '雪');
  await input('select', 'unknown');
  await click('已保存稿');
  expect(status()).toContain('失败');
  await click('已保存稿');
  expect(status()).toContain('暂时');
  await click('定稿');
  expect(get).toHaveBeenCalledTimes(2);
  await input('select', 'two');
  expect(find('article').children).toContain('雪夜');
  expect(find('button', '定稿').props.disabled).toBe(true);
});
it('前一章迟到的结果不能覆盖当前对照章节', async () => {
  let finish!: (response: unknown) => void;
  const get = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const bridge = contractInput<RendererBridgeAdapter>({
    planning: { listStructure: async () => directory },
    version: { get },
    draft: { open: async () => text('第二章') },
  });
  await render(createElement(ChapterReader, { bridge, projectId: 'book' }));
  await toggle();
  expect(status()).toContain('请选择');
  await input('select', 'one');
  await input('select', 'two');
  await act(async () => {
    finish(text('第一章'));
  });
  expect(find('article').children).toContain('第二章');
});
it('速记组合键隔离输入法，保存失败保留原文', async () => {
  save
    .mockResolvedValueOnce({ state: 'failure' })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ state: 'success' });
  await render(
    createElement(QuickIdea, { projectId: 'book', chapterId: 'chapter', title: '第一章' }),
  );
  const key = {
    key: 'Enter',
    metaKey: false,
    ctrlKey: true,
    nativeEvent: { isComposing: false },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
  await input('textarea', ' ');
  await click('保存到灵感胶囊');
  await input('textarea', '明日再写');
  for (const event of [
    { ...key, key: 'A' },
    { ...key, ctrlKey: false },
    { ...key, nativeEvent: { isComposing: true } },
  ])
    await invoke(find('textarea'), 'onKeyDown', event);
  expect(save).not.toHaveBeenCalled();
  await invoke(find('textarea'), 'onKeyDown', key);
  expect(status()).toContain('重试');
  await click('保存到灵感胶囊');
  expect(find('textarea').props.value).toBe('明日再写');
  await invoke(find('textarea'), 'onKeyDown', { ...key, metaKey: true });
  expect(find('textarea').props.value).toBe('');
  expect(status()).toContain('已存入');
});
const catalog = contractInput<ExportVersionCatalog>({
  projectId: 'book',
  chapters: [
    { chapterId: 'one', volumeTitle: '卷一', chapterTitle: '雨', state: 'revised' },
    { chapterId: 'two', volumeTitle: '卷一', chapterTitle: '雪', state: 'draft' },
  ],
  versions: [
    { versionId: 'v1', chapterId: 'one', finalized: true },
    { versionId: 'v2', chapterId: 'one', finalized: false },
  ],
});
it('交稿按章节统计多版本，修订稿定位对应定稿', async () => {
  const onNavigate = vi.fn();
  await render(
    createElement(ExportScope, { catalog, onNavigate, selected: new Set(['v1', 'v2']) }),
  );
  expect(status()).toContain('已选 1 章');
  await click('比较定稿与当前稿');
  expect(onNavigate).toHaveBeenCalledWith(
    expect.objectContaining({ chapterId: 'one', versionId: 'v1' }),
  );
});
it('交稿模板区分失效版本、跟随定稿、重名和保存失败', async () => {
  const apply = vi.fn();
  const persist = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(true);
  const base = { format: 'txt' as const, fileName: '书', versionIds: ['v0'], followFinals: false };
  const presets = [
    { ...base, name: '过期稿' },
    { ...base, name: '新定稿', followFinals: true },
  ];
  await render(
    createElement(PublicationPresets, {
      catalog,
      selected: new Set(['v1']),
      presets,
      format: 'txt',
      fileName: '书',
      ready: true,
      disabled: false,
      save: persist,
      apply,
    }),
  );
  await click('过期稿');
  expect(apply).not.toHaveBeenCalled();
  await click('新定稿');
  expect(apply).toHaveBeenCalledWith(presets[1], ['v1']);
  const name = (value: string) => invoke(find('input'), 'onChange', { currentTarget: { value } });
  await name('新定稿');
  expect(find('button', '保存当前').props.disabled).toBe(true);
  await name('校对稿');
  await invoke(
    root.root.findAll((n) => n.type === 'input' && n.props.type === 'checkbox')[0]!,
    'onChange',
    { currentTarget: { checked: true } },
  );
  await click('保存当前');
  expect(find('input').props.value).toBe('校对稿');
  await click('保存当前');
  expect(find('input').props.value).toBe('校对稿');
  await click('保存当前');
  expect(find('input').props.value).toBe('');
  expect(persist.mock.calls[2]?.[0].projectPreference.publicationPresets[2]).toMatchObject({
    followFinals: true,
    versionIds: ['v1'],
  });
  await click('移除模板');
  expect(persist.mock.calls[3]?.[0].projectPreference.publicationPresets).toEqual([presets[1]]);
});

it('日历分辨未写、删改、净增与达标，按目录定位章节', async () => {
  const onOpen = vi.fn();
  const dashboard = contractInput<RhythmDashboard>({
    today: { day: '2026-03-01' },
    profile: { timeZone: 'Asia/Shanghai', targetDailyCharacters: 1000 },
    days: ['2026-02-27', '2026-02-28', '2026-03-01'].map((day, index) => ({
      day,
      manualNetCharacters: [-2, 100, 1200][index],
      effectiveSeconds: 480,
    })),
    chapters: Array.from({ length: 13 }, (_, i) => ({
      chapterId: String(i),
      ordinal: i + 1,
      characterCount: i,
      title: '章节' + i,
    })),
  });
  await render(createElement(RhythmOverview, { dashboard, onOpen }));
  expect(status()).toContain('1298');
  const dates = root.root.findAll((n) => n.type === 'button' && Boolean(n.props['data-level']));
  expect(dates.slice(-4).map((n) => n.props['data-level'])).toEqual([
    'none',
    'edit',
    'gain',
    'goal',
  ]);
  await invoke(dates[0]!);
  expect(find('p', '无人工编辑记录')).toBeDefined();
  await click('02-28');
  expect(find('p', '输入 8 分钟')).toBeDefined();
  const range = () => root.root.findAll((n) => n.props.className === 'rhythm-range')[0]!;
  await invoke(range());
  await click('打开第 2 章');
  expect(onOpen).toHaveBeenCalledWith('1');
  await invoke(range());
  expect(range().props['aria-pressed']).toBe(false);
});

it('存稿区分平台、排期与已发布，撤销须确认，旧版需提醒', async () => {
  const persist = vi.fn().mockResolvedValue(undefined);
  const book = {
    ...catalog,
    publications: [
      {
        platform: '甲站',
        chapterId: 'one',
        versionId: 'v1',
        day: '2026-03-02',
        state: 'scheduled' as const,
      },
      {
        platform: '乙站',
        chapterId: 'one',
        versionId: 'v2',
        day: '2026-02-02',
        state: 'published' as const,
      },
    ],
  };
  await render(createElement(PublicationLedger, { catalog: book, disabled: false, save: persist }));
  await toggle();
  expect(find('button', '登记已发布').props.disabled).toBe(true);
  await input('select', 'v1');
  await input('input', '');
  expect(find('button', '登记排期').props.disabled).toBe(true);
  await input('input', '新站');
  const field = (type: string) =>
    root.root.findAll((n) => n.type === 'input' && n.props.type === type)[0]!;
  await invoke(field('number'), 'onChange', { currentTarget: { value: '1' } });
  await invoke(field('date'), 'onChange', { currentTarget: { value: '2999-12-12' } });
  expect(find('button', '登记已发布').props.disabled).toBe(true);
  await click('登记排期');
  await click('取消');
  expect(persist).not.toHaveBeenCalled();
  await click('登记排期');
  await click('确认');
  expect(persist).toHaveBeenCalledWith(
    expect.objectContaining({ state: 'scheduled', platform: '新站', versionId: 'v1' }),
  );
  await input('input', '甲站');
  await invoke(field('date'), 'onChange', { currentTarget: { value: '2026-01-02' } });
  await click('登记已发布');
  await click('确认');
  expect(persist).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: 'published', platform: '甲站' }),
  );
  await input('input', '乙站');
  expect(find('span', '非当前定稿')).toBeDefined();
  await click('撤销记录');
  await click('确认');
  expect(persist).toHaveBeenLastCalledWith(
    expect.objectContaining({ versionId: 'v2', remove: true, platform: '乙站' }),
  );
});
