import { refreshOutsideStudy } from '../../apps/desktop/renderer/src/runtime/study-refresh.js';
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function render(commercial: boolean, connected = false, fault = '') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { setInterval, clearInterval, confirm: () => true });
  const body = '他停住了。';
  const digest = 'a'.repeat(64);
  const chapters = { kind: 'book', source: '附件', count: 1, digest, own: false } as const;
  const entries = [record('参考', chapters), record('已保存稿', { ...chapters, own: true })];
  const requests: StudyAction[] = [];
  const study = async ({ action: a }: { action: StudyAction }) => {
    requests.push(a);
    if (fault === 'network' && a.type === 'fetch') return { state: 'failure' };
    if (fault === 'network' && a.type === 'analyse')
      return { state: 'failure', error: { code: 'RESEARCH_INVALID', message: '分析失败' } };
    if (fault === 'network' && a.type === 'own') throw new Error('offline');
    if (fault === 'network' && a.type === 'import') return { state: 'cancelled' };
    if (a.type === 'snapshot') entries.unshift(record('市场', a.snapshot, true));
    if (a.type === 'watch')
      entries.unshift(record(a.feed, { kind: 'watch', feed: a.feed, interval: a.interval }, true));
    if (a.type === 'benchmark')
      entries.unshift(
        record(
          '对标',
          { kind: 'benchmark', snapshot: a.snapshot, rank: a.rank, bookId: a.book.id },
          true,
        ),
      );
    if (a.type === 'remove') {
      const ix = entries.findIndex((i) => i.id === a.item.id);
      if (ix >= 0) entries.splice(ix, 1);
    }
    const data: StudyResponse = { commercial, items: [...entries] };
    if (a.type === 'read')
      data.chapter = {
        body,
        title: '第一章',
        digest: fault === 'stale' ? '0'.repeat(64) : digest,
        ordinal: 1,
      };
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
          material: a.mode === '扫榜' ? '他停住了' : '',
          sampleStart: 0,
          analysisKey: digest,
          model: '本地统计',
          focus: '',
          selection: a.selection,
          findings: [
            {
              event:
                fault === 'event'
                  ? {
                      thread: '归程',
                      actor: '少年',
                      cause: '出发',
                      change: '归来',
                      phase: '埋设',
                      storyOrder: 2,
                      emotion: -2,
                    }
                  : null,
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
      if (fault === 'pause') data.nextPart = 2;
    }
    if (a.type === 'trace') {
      entries.unshift(record(a.trace.thread, a.trace));
      data.items = [...entries];
    }
    if (a.type === 'method') data.items = [record(a.title, a.method, a.commercial), ...entries];

    return { state: 'success', data };
  };
  const bridge = contractInput<RendererBridgeAdapter>({
    research: { study },
    providers: {
      list: async () => ({
        state: 'success',
        data: {
          providers: connected
            ? [{ id: 'local', name: '本地连接', model: 'small', protocol: 'openai_compatible' }]
            : [],
        },
      }),
    },
  });
  await act(async () => {
    tree = create(
      createElement(CreativeStudy, {
        bridge,
        projectId,
        attachments: connected
          ? [
              contractInput<Parameters<typeof CreativeStudy>[0]['attachments'][number]>({
                id: randomUUID(),
                mediaType: 'text/plain',
                displayName: '甲.txt',
              }),
            ]
          : [],
        close: vi.fn(),
      }),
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
      if (text(node) === '更新索引') void handler(value);
      else await handler(value);
    });
  }
  const click = (name: string) => fire(find('button', name), 'onClick');
  const check = (index: number) =>
    fire(
      tree!.root.findAll((n) => n.type === 'input' && n.props.type === 'checkbox')[index]!,
      'onChange',
      { target: { checked: true } },
    );
  const change = (type: string, label: string, value: string) =>
    fire(find(type, label), 'onChange', { target: { value } });
  const controls = (type: string) => tree!.root.findAll((n) => n.type === type);
  return {
    bridge,
    requests,
    change,
    controls,
    click,
    check,
    find,
    fire,
    content: () => text(tree!.root),
  };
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
  expect(page.content()).toContain('已保存稿 · 没有同组报告');
  expect(page.content()).not.toContain('未见标记');
  expect(page.content()).not.toContain('参考区间');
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
  const before = page.requests.length;
  await page.click('核对「他停住了」');
  expect(page.content()).toContain('【他停住了】');
  expect(page.requests.slice(before).some((a) => a.type === 'read')).toBe(false);
});

it('记录原文证据、切换双时间线和复盘选择', async () => {
  const p = await render(false);
  await p.click('开始或续跑');
  await p.click('记录线索与复盘');
  await p.change('input', '线索名称', '归程');
  await p.change('input', '故事顺序', '-1');
  await p.change('input', '情绪', '4');
  await p.change('select', '阶段', '埋设');
  await p.change('select', '作者决定', '有意设计');
  await p.click('保存线索与复盘');
  expect(p.requests.at(-1)).toMatchObject({
    type: 'trace',
    trace: { phase: '埋设', storyOrder: -1, emotion: 4, decision: '有意设计' },
  });
  await p.click('按故事顺序');
  await p.change('input', '筛选线索', '归程');
  await p.click('原文 · 他停住了');
  expect(p.content()).toContain('【他停住了】');
  await p.click('记录线索与复盘');
  await p.click('记录线索与复盘');
  await p.click('删除标记');
  await p.click('取消');
  await p.click('移除报告');
  await p.click('确认移除');
  expect(p.requests.at(-1)?.type).toBe('remove');
});
it('选择附件、快照、更新、范围、连接和费用预算，发送前允许拒绝', async () => {
  const p = await render(true, true);
  await p.click('导入参考书');
  await p.click('保存本书快照');
  await p.click('已保存稿 · 1 章');
  await p.click('更新索引');
  await p.click('取消操作');
  await p.click('更新索引');
  await p.click('确认继续');
  expect(p.requests.at(-1)?.type).toBe('own');
  await p.click('参考 · 1 章');
  await p.click('更新索引');
  await p.click('确认继续');
  await p.click('移除参考书');
  await p.click('取消');
  await p.change('select', '拆书深度', '综合');
  await p.click('开始或续跑');
  expect(p.content()).toContain('请先');
  await p.change('select', '拆书深度', '标准');
  await p.change('select', '分析方式', 'local');
  await p.change('input', '输入单价', '1');
  await p.change('input', '输出单价', '2');
  await p.change('input', '费用预算', '0.001');
  await p.click('故事结构');
  await p.click('故事结构');
  await p.click('开始或续跑');
  await p.click('取消操作');
  await p.click('开始或续跑');
  await p.click('确认继续');
  expect(p.content()).toContain('预算能容纳一批');
  await p.change('input', '费用预算', '2');
  await p.click('开始或续跑');
  await p.click('确认继续');
  expect(p.requests.find((a) => a.type === 'analyse')).toMatchObject({ provider: { id: 'local' } });
  expect(p.content()).toContain('本轮已调用');
  await p.click('参考书库');
  await p.change('select', '拆书深度', '综合');
  expect(p.find('select', '综合依据').props.value).toBe('a'.repeat(64));
  await p.click('开始或续跑');
  await p.click('确认继续');
  expect(p.requests.at(-1)).toMatchObject({ sourceAnalysisKey: 'a'.repeat(64) });
  await p.click('返回资料');
});
it('作者筛选内置方法，编辑审核并可停止使用', async () => {
  const p = await render(true);
  await p.click('方法库');
  await p.click('新建方法');
  await p.click('延迟兑现');
  await p.change('input', '筛选方法', '延迟');
  await p.fire(p.controls('textarea')[1]!, 'onChange', { target: { value: '改为主动选择' } });
  await p.check(1);
  await p.click('已核对，保存并启用');
  expect(p.requests.at(-1)).toMatchObject({
    type: 'method',
    commercial: true,
    method: { mechanism: '改为主动选择' },
  });
  await p.click('延迟兑现 · 已启用 · 网文');
  await p.click('移除此方法');
  await p.click('取消');
  await p.click('保存并停用');
  expect(p.requests.at(-1)).toMatchObject({ type: 'method', method: { approved: false } });
});
it('市场分组、追踪、选题和订阅', async () => {
  const p = await render(true);
  await p.click('扫榜中心');
  await p.change('select', '公开榜单', '七猫大热');
  await p.click('允许定期更新');
  await p.click('读取公开榜单');
  await p.change('textarea', '榜单内容', '1,新书,甲\n2,其他,乙');
  await p.click('保存快照');
  await p.change('input', '追踪书名或作者', '甲');
  await p.click('市场');
  await p.change('select', '分组观察', '新人作者');
  expect(p.content()).toContain('符合条件 0 本');
  await p.change('select', '分组观察', '全部');
  await p.click('勾选前百本');
  await p.click('用样本构思选题');
  expect(p.content()).toContain('选题对照');
  expect(p.content()).toContain('开书前核对');
  expect(p.content()).toContain('首个目标达成后如何继续推进');
});
it('同榜连续两期分开计算，筛选与参考书关联后打开对应书籍', async () => {
  const p = await render(true);
  await p.click('扫榜中心');
  const file = p.controls('input').find((n) => n.props.type === 'file')!;
  await p.fire(file, 'onChange', { target: { files: [] } });
  expect(p.content()).toContain('八兆');
  await p.fire(file, 'onChange', {
    target: {
      files: [
        {
          size: 2,
          text: async () => {
            throw new Error('read');
          },
        },
      ],
    },
  });
  expect(p.content()).toContain('读取文件失败');
  for (const [date, order] of [
    ['2026-10-01', '甲乙丙丁'],
    ['2026-11-01', '乙甲丙戊'],
  ] as const) {
    await p.change('input', '日期', date);
    const rows = Array.from(order, (k, i) =>
      [
        i + 1,
        k,
        '某',
        '文学',
        '群像',
        date === '2026-10-01' && k === '甲' ? 5 : 100,
        '新人',
        '2026-09-30',
        '一句',
        '收藏',
        0,
      ].join(','),
    ).join('\n');
    await p.fire(file, 'onChange', {
      target: { files: [{ size: rows.length, text: async () => rows }] },
    });
    await p.click('保存快照');
  }
  expect(p.content()).toContain('持平');
  expect(p.content()).toContain('上升 1');
  expect(p.content()).toContain('明示新人 4 本');
  expect(p.content()).toContain('连续出现 3 本');
  expect(p.content()).toContain('本期未采到');
  expect(p.content()).toContain('下降 1');
  expect(p.content()).toContain('新出现');
  await p.change('input', '最低字数', '10');
  expect(p.content()).toContain('上期不在筛选范围');
  expect(p.content()).toContain('1（不在筛选范围）');
  await p.change('input', '最高字数', '300');
  await p.change('input', '发布不早于', '2026-01-01');
  await p.change('input', '追踪书名或作者', '甲');
  await p.check(0);
  const ref = p.find('select', '关联参考书');
  const option = p.controls('option').find((n) => text(n) === '参考')!;
  await p.fire(ref, 'onChange', { target: { value: option.props.value } });
  await p.click('确认关联');
  expect(p.requests.at(-1)?.type).toBe('benchmark');
  await p.click('解除关联');
  await p.click('确认关联');
  await p.click('进入拆书');
  expect(p.content()).toContain('预览起章');
  await p.click('扫榜中心');
  await p.check(0);
  await p.click('分析已选作品');
  await p.click('核对「他停住了」');
  expect(p.content()).toContain('本批材料');
});
it('来源失效和请求失败不覆盖正文或提示虚假的成功', async () => {
  const p = await render(true, true, 'network');
  await p.click('导入参考书');
  expect(p.content()).toContain('操作未完成');
  await p.click('保存本书快照');
  expect(p.content()).toContain('已保存的结果仍可使用');
  await p.click('开始或续跑');
  expect(p.content()).toContain('本批未能完成');
  await p.click('扫榜中心');
  await p.click('读取公开榜单');
  expect(p.content()).toContain('保留历史快照');
  await p.click('允许定期更新');
  await p.click('停止更新 起点新书 · 每 24 小时');
  expect(p.requests.at(-1)?.type).toBe('remove');
});
it('对比多个章节报告，过滤来源，拒绝定位变更原文', async () => {
  const p = await render(false, false, 'stale');
  await p.click('开始或续跑');
  await p.click('核对「他停住了」');
  expect(p.content()).toContain('未能核对出处');
  await p.change('select', '报告来源', 'missing');
  expect(p.content()).toContain('0 份');
  await p.click('参考书库');
  await p.click('开始或续跑');
  await p.click('参考书库');
  await p.click('已保存稿 · 1 章');
  await p.click('开始或续跑');
  await p.click('多书对照');
  await p.check(0);
  await p.check(1);
  expect(p.content()).toContain('参考区间');
  expect(p.content()).toContain('未见标记');
  expect(p.content()).toContain('按章合并已分析批次');
  expect(p.find('select', '对照依据').props.value).toBe('a'.repeat(64));
  await p.fire(p.controls('input').at(-1)!, 'onChange', { target: { value: '不存在' } });
  await p.fire(p.controls('input')[0]!, 'onChange', { target: { checked: false } });
  expect(p.content()).toContain('请选择至少两本');
});
it('模型批次达到作者上限后暂停', async () => {
  const p = await render(true, true, 'pause');
  await p.change('select', '分析方式', 'local');
  const numbers = p.controls('input').filter((n) => n.props.type === 'number');
  await p.fire(numbers[0]!, 'onChange', { target: { value: '0' } });
  await p.click('开始或续跑');
  expect(p.content()).toContain('请检查章节范围');
  await p.fire(numbers[0]!, 'onChange', { target: { value: '1' } });
  await p.fire(numbers[1]!, 'onChange', { target: { value: '1024' } });
  await p.click('开始或续跑');
  await p.click('确认继续');
  expect(p.requests.filter((x) => x.type === 'analyse')).toHaveLength(1);
  expect(p.content()).toContain('已暂停');
  expect(p.content()).toContain('未填写完整单价');
  expect(p.content()).toContain('第2批');
});
it('方法草稿切换页面保留，退出与替换须经作者确认', async () => {
  const p = await render(false);
  await p.click('方法库');
  await p.fire(p.controls('textarea')[1]!, 'onChange', { target: { value: '人物决定了变化方向' } });
  await p.click('参考书库');
  await p.click('方法库');
  expect(p.controls('textarea')[1]?.props.value).toBe('人物决定了变化方向');
  await p.click('返回资料');
  await p.click('取消操作');
  await p.click('新建方法');
  await p.click('取消操作');
  expect(p.controls('textarea')[1]?.props.value).toBe('人物决定了变化方向');
  await p.click('新建方法');
  await p.click('确认继续');
  expect(p.controls('textarea')[1]?.props.value).toBe('');
});
it('研究窗口接管定期更新，关闭后交回作品，未授权不发起轮询请求', async () => {
  vi.useFakeTimers();
  const p = await render(true);
  const count = () => p.requests.filter((a) => a.type === 'refresh').length;
  await refreshOutsideStudy(p.bridge, projectId);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(count()).toBe(0);
  await p.click('扫榜中心');
  await p.click('允许定期更新');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  await refreshOutsideStudy(p.bridge, projectId);
  expect(count()).toBe(1);
  await act(async () => {
    tree!.unmount();
  });
  tree = undefined;
  await vi.advanceTimersByTimeAsync(120000);
  expect(count()).toBe(1);
  await refreshOutsideStudy(p.bridge, projectId);
  expect(count()).toBe(2);
});
it('模型推测的伏笔由作者核对后可改判为回收', async () => {
  const p = await render(false, true, 'event');
  await p.change('select', '分析方式', 'local');
  await p.click('开始或续跑');
  await p.click('确认继续');
  expect(p.content()).toContain('模型推测 · 待核对');
  expect(p.content()).toContain('当前范围未见回收或兑现');
  await p.click('记录线索与复盘');
  expect(p.find('input', '线索名称').props.value).toBe('归程');
  await p.change('select', '阶段', '回收');
  await p.change('select', '作者决定', '采纳');
  await p.change('input', '复盘意见与修改效果', '已结合前文核对');
  await p.click('保存线索与复盘');
  expect(p.content()).not.toContain('模型推测 · 待核对');
  expect(p.content()).not.toContain('当前范围未见回收或兑现');
  expect(p.content()).toContain('已结合前文核对');
  await p.click('保存线索与复盘');
  expect(p.requests.at(-1)).toMatchObject({
    type: 'trace',
    item: { id: expect.any(String) },
    trace: { phase: '回收', decision: '采纳' },
  });
});

it('忽略推测后保留原文入口并移出伏笔统计', async () => {
  const p = await render(false, true, 'event');
  await p.change('select', '分析方式', 'local');
  await p.click('开始或续跑');
  await p.click('确认继续');
  expect(p.content()).toContain('待回收的埋设在第1章');
  expect(p.content()).toContain('人物与关系演变');
  await p.click('核对关系 · 他停住了');
  expect(p.content()).toContain('【他停住了】');
  await p.click('记录线索与复盘');
  await p.change('select', '作者决定', '忽略');
  await p.click('保存线索与复盘');
  expect(p.content()).not.toContain('待回收的埋设');
  await p.click('原文 · 他停住了');
  expect(p.content()).toContain('【他停住了】');
});
