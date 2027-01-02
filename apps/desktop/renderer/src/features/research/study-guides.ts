import type { StudyItem, StudyMethod } from '@worldforge/contracts';
export const presets = [
  [
    '结构',
    '因果推进',
    '先展示限制，再让人物做有代价的选择',
    '结果必须改变下一步行动',
    '巧合替人物解决问题',
  ],
  ['人物', '关系转折', '让两个人对同一件事作不同取舍', '双方目标明确', '只靠旁白宣布关系改变'],
  [
    '线索',
    '伏笔回收',
    '在低压力情境埋设细节，在关键选择中改变其意义',
    '读者见过细节',
    '临时增加解决条件',
  ],
  ['文风', '视角控制', '用观察者能感知的细节替代全知解释', '明确观察者', '泄露角色不知情的事实'],
  ['网文', '延迟兑现', '先展示承诺，再分层回应并留下新的选择', '有清晰目标与等待理由', '反复拖延'],
  ['网文', '开篇吸引力', '用异常处境连接主角目标与第一步行动', '处境可理解', '堆叠设定'],
  ['网文', '能力代价', '让每次能力使用改变资源或关系', '规则稳定', '代价形同虚设'],
  ['网文', '章末追读', '结算本章行动后引出未决后果', '本章有所推进', '机械截断'],
  ['网文', '阶段高潮', '让前文铺垫在关键决定中同时生效', '兑现可追溯', '仅提高敌人强度'],
] as const;
export function conflict(items: StudyItem[], title: string, m: StudyMethod, id?: string) {
  return items.some(
    (i) =>
      i.id !== id &&
      i.payload.kind === 'method' &&
      i.payload.approved &&
      i.title === title.trim() &&
      i.payload.stages.some((s) => m.stages.includes(s)),
  );
}
export function comparisons(
  rows: {
    i: StudyItem;
    found: { angle: string; n: number; quote: string; mechanism: string }[];
    sequence: unknown[];
  }[],
  angles: string[],
) {
  return angles.map((a) => {
    const points = rows.map((r) => {
      const first = r.found.find((x) => x.angle === a);
      const book = r.i.payload;
      return {
        title: r.i.title,
        own: book.kind === 'book' && book.own,
        first,
        percent: first && book.kind === 'book' ? Math.round((first.n / book.count) * 100) : null,
        analysed: r.sequence.length > 0,
      };
    });
    const refs = points.filter((p) => !p.own && p.first);
    const own = points.filter((p) => p.own && p.analysed);
    const missing = points.filter((p) => p.analysed && !p.first).map((p) => p.title);
    const positions = refs.map((p) => p.percent!).sort((x, y) => x - y);
    const range = positions.length ? [positions[0]!, positions.at(-1)!] : [];
    const advice = own.map(
      (p) =>
        p.title +
        ' · ' +
        (!range.length
          ? '参考证据不足'
          : p.percent === null
            ? '已分析部分未见同类标记，核对是否刻意留白'
            : p.percent > range[1]!
              ? '首次标记较晚，检查前段铺垫是否足够'
              : p.percent < range[0]!
                ? '首次标记较早，检查后续是否延展'
                : '首次标记在参考区间内，核对作用是否相同'),
    );
    return { a, points, missing, range, advice };
  });
}
