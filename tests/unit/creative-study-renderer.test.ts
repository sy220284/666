import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { createElement as createReactElement, ReactElement } from 'react';
import type { StudyAction, StudyItem, StudyResponse } from '@worldforge/contracts';
import { CreativeStudy } from '../../apps/desktop/renderer/src/features/research/creative-study.js';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const ui = createRequire(new URL('../../apps/desktop/renderer/package.json', import.meta.url));
const { createElement } = ui('react') as { createElement: typeof createReactElement };
interface Instance {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(match: (node: Instance) => boolean): Instance[];
}
interface Tree {
  root: Instance;
  unmount(): void;
}
const { act, create } = ui('react-test-renderer') as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (element: ReactElement) => Tree;
};
function text(n: Instance): string {
  return n.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
}
const projectId = randomUUID();
function record(title: string, payload: StudyItem['payload'], commercial = false): StudyItem {
  return {
    id: randomUUID(),
    revision: randomUUID(),
    title,
    commercial,
    payload,
    updatedAt: new Date().toISOString(),
  };
}
let tree: Tree | undefined;
afterEach(async () => {
  await act(async () => {
    tree?.unmount();
  });
  tree = undefined;
  vi.unstubAllGlobals();
});
async function render(commercial: boolean) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { setInterval, clearInterval, confirm: () => true });
  const body = '他停住了。';
  const digest = 'a'.repeat(64);
  const chapters = { kind: 'book', source: '附件', count: 1, digest, own: false } as const;
  const entries = [record('参考', chapters), record('已保存稿', { ...chapters, own: true })];
  const requests: StudyAction[] = [];
  const study = async ({ action: a }: { action: StudyAction }) => {
    requests.push(a);
    let data: StudyResponse = { commercial, items: [...entries] };
    if (a.type === 'read') data.chapter = { body, title: '第一章', digest, ordinal: 1 };
    if (a.type === 'analyse') {
      const row = record(
        '分析',
        {
          kind: 'report',
          origin: a.origin,
          ordinal: 1,
          part: 1,
          mode: a.mode,
          digest,
          material: '',
          sampleStart: 0,
          analysisKey: digest,
          model: '本地统计',
          focus: '',
          selection: a.selection,
          findings: [
            {
              angle: '转折',
              offset: 0,
              quote: '他停住了',
              observation: '动作',
              mechanism: '改变方向',
              risk: '重复',
              variation: '新的处境',
            },
          ],
          length: 5,
          dialogue: 0,
          turns: 0,
          suspense: 0,
          emotion: 0,
        },
        a.commercial,
      );
      entries.unshift(row);
      data.items = [row];
    }
    if (a.type === 'method') data.items = [record(a.title, a.method, a.commercial), ...entries];
    if (a.type === 'snapshot') data.items = [record('市场', a.snapshot, true), ...entries];
    return { state: 'success', data };
  };
  const bridge = contractInput<RendererBridgeAdapter>({
    research: { study },
    providers: { list: async () => ({ state: 'success', data: { providers: [] } }) },
  });
  await act(async () => {
    tree = create(
      createElement(CreativeStudy, { bridge, projectId, attachments: [], close: vi.fn() }),
    );
  });
  function find(type: string, name: string) {
    const result = tree!.root.findAll(
      (n) => n.type === type && (text(n) === name || n.props['aria-label'] === name),
    )[0];
    if (!result) throw new Error('找不到控件 ' + name);
    return result;
  }
  async function fire(node: Instance, key: string, value?: unknown) {
    const handler = node.props[key];
    if (typeof handler !== 'function') throw new Error(key);
    await act(async () => {
      await handler(value);
    });
  }
  const click = (name: string) => fire(find('button', name), 'onClick');
  const check = (index: number) =>
    fire(
      tree!.root.findAll((n) => n.type === 'input' && n.props.type === 'checkbox')[index]!,
      'onChange',
      { target: { checked: true } },
    );
  return { requests, click, check, find, fire, content: () => text(tree!.root) };
}
it('keeps ordinary research free of market controls and gates use on review', async () => {
  const page = await render(false);
  expect(page.content()).not.toContain('扫榜中心');
  expect(page.find('button', '导入参考书').props.disabled).toBe(true);
  await page.click('预览起章');
  expect(page.content()).toContain('他停住了');
  await page.click('全书');
  await page.click('开始或续跑');
  expect(page.requests.find((a) => a.type === 'analyse')).toMatchObject({
    provider: null,
    commercial: false,
  });
  await page.click('核对「他停住了」');
  expect(page.content()).toContain('【他停住了】');
  await page.click('提炼为方法或原创选题');
  await page.click('已核对，保存并启用');
  expect(page.requests.some((a) => a.type === 'method')).toBe(false);
  await page.check(1);
  await page.click('已核对，保存并启用');
  expect(page.requests.at(-1)).toMatchObject({
    type: 'method',
    method: { stages: ['chapter'], approved: true, mechanism: '改变方向' },
  });
  await page.click('多书对照');
  await page.check(0);
  await page.check(1);
  expect(page.content()).toContain('未见标记');
});
it('scopes commercial reports, validates pasted data and sends only selected ranks', async () => {
  const page = await render(true);
  await page.click('黄金三章');
  await page.click('开始或续跑');
  expect(page.requests.find((a) => a.type === 'analyse')).toMatchObject({
    mode: '深度',
    commercial: true,
  });
  await page.click('扫榜中心');
  const paste = (value: string) =>
    page.fire(page.find('textarea', '榜单内容'), 'onChange', { target: { value } });
  await paste('1,无作者');
  await page.click('保存快照');
  expect(page.content()).toContain('无法识别榜单');
  await paste('1,第一本,甲\n2,第二本,乙');
  await page.click('保存快照');
  expect(page.content()).toContain('只有一期');
  await page.click('勾选前百本');
  await page.click('清空');
  await page.check(1);
  await page.click('分析已选作品');
  expect(page.requests.at(-1)).toMatchObject({ type: 'analyse', mode: '扫榜', selection: [2] });
});
