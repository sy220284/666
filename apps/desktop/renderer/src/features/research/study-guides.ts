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
export function reportGroups(items: StudyItem[], books: string[], commercial?: boolean) {
  const groups = new Map<string, { label: string; sources: Set<string>; parts: number }>();
  const selected = new Set(books);
  for (const item of items) {
    const report = item.payload;
    if (
      report.kind !== 'report' ||
      report.material ||
      !selected.has(report.origin.id) ||
      (commercial !== undefined && item.commercial !== commercial)
    )
      continue;
    const group = groups.get(report.analysisKey) ?? {
      label: [
        item.commercial ? '网文' : '通用',
        report.mode,
        report.model,
        report.focus || '默认关注点',
      ].join(' · '),
      sources: new Set<string>(),
      parts: 0,
    };
    group.sources.add(report.origin.id);
    group.parts++;
    groups.set(report.analysisKey, group);
  }
  return [...groups].sort((a, b) => b[1].sources.size - a[1].sources.size);
}
export function chapterPacing(reports: Report[]) {
  const chapters = new Map<
    number,
    {
      length: number;
      dialogue: number;
      turns: number;
      suspense: number;
      emotion: number;
      parts: number;
    }
  >();
  for (const r of reports) {
    const chapter = chapters.get(r.ordinal) ?? {
      length: 0,
      dialogue: 0,
      turns: 0,
      suspense: 0,
      emotion: 0,
      parts: 0,
    };
    chapter.length += r.length;
    chapter.dialogue += r.dialogue * r.length;
    chapter.turns += r.turns;
    chapter.suspense += r.suspense;
    chapter.emotion += r.emotion;
    chapter.parts++;
    chapters.set(r.ordinal, chapter);
  }
  return [...chapters].map(([ordinal, chapter]) => ({
    ...chapter,
    ordinal,
    dialogue: chapter.length ? Math.round(chapter.dialogue / chapter.length) : 0,
    turnsPerThousand: chapter.length
      ? Math.round((10000 * chapter.turns) / chapter.length) / 10
      : 0,
  }));
}
export function comparisons(
  rows: {
    i: StudyItem;
    found: { angle: string; n: number; part: number; quote: string; mechanism: string }[];
    sequence: { ordinal: number; part: number }[];
  }[],
  angles: string[],
) {
  const coverage = rows.map((r) => {
    let chapter = 0;
    let part = 0;
    for (const batch of r.sequence) {
      if (batch.ordinal === chapter + 1 && batch.part === 1) {
        chapter++;
        part = 1;
      } else if (batch.ordinal === chapter && batch.part === part + 1) part++;
      else break;
    }
    const firstByAngle = new Map<string, (typeof r.found)[number]>();
    for (const f of r.found) if (!firstByAngle.has(f.angle)) firstByAngle.set(f.angle, f);
    return { r, chapter, part, firstByAngle };
  });
  return angles.map((a) => {
    const points = coverage.map(({ r, chapter, part, firstByAngle }) => {
      const first = firstByAngle.get(a);
      const book = r.i.payload;
      return {
        title: r.i.title,
        own: book.kind === 'book' && book.own,
        first,
        percent: first && book.kind === 'book' ? Math.round((first.n / book.count) * 100) : null,
        analysed: r.sequence.length > 0,
        gap: first ? first.n > chapter || (first.n === chapter && first.part > part) : false,
      };
    });
    const refs = points.filter((p) => !p.own && p.first && !p.gap);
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
          : p.gap
            ? '前文分析有空缺，补齐后再判断早晚'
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

type ChapterTrace = Extract<StudyItem['payload'], { kind: 'trace' }>;
type Report = Extract<StudyItem['payload'], { kind: 'report' }>;
type Point = {
  i: StudyItem;
  t: ChapterTrace;
  r: Report;
  f: Report['findings'][number];
  title: string;
  key: string;
  proposed: boolean;
};
export function traceRows(items: StudyItem[], book: string, filter: string, story: boolean) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const confirmed = new Map<string, StudyItem>();
  for (const item of items)
    if (item.payload.kind === 'trace')
      confirmed.set(item.payload.origin.id + ':' + item.payload.index, item);
  const rows: Point[] = [];
  for (const report of items) {
    const r = report.payload;
    if (r.kind !== 'report' || r.material || (book && book !== r.origin.id)) continue;
    r.findings.forEach((f, index) => {
      const key = report.id + ':' + index;
      const saved = confirmed.get(key);
      const t: ChapterTrace | undefined =
        saved?.payload.kind === 'trace'
          ? saved.payload
          : f.event
            ? {
                kind: 'trace',
                origin: { id: report.id, revision: report.revision },
                index,
                ...f.event,
                decision: '待核对',
                comment: '',
              }
            : undefined;
      if (!t || ![t.actor, t.thread, t.decision, t.phase].some((v) => v.includes(filter))) return;
      rows.push({
        i: saved ?? report,
        t,
        r,
        f,
        title: byId.get(r.origin.id)?.title ?? '来源已变化',
        key,
        proposed: !saved,
      });
    });
  }
  return rows.sort(
    (a, b) =>
      a.r.origin.id.localeCompare(b.r.origin.id) ||
      (story ? a.t.storyOrder - b.t.storyOrder : 0) ||
      a.r.ordinal - b.r.ordinal ||
      a.f.offset - b.f.offset,
  );
}
export function relationships(rows: Point[]) {
  const groups = new Map<string, Point[]>();
  for (const row of rows) {
    if (row.t.decision === '忽略' || !row.t.actor) continue;
    const key = JSON.stringify([row.r.origin.id, row.i.commercial, row.t.actor]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => ({ key, group, first: group[0]! }));
}
export function threads(rows: Point[]) {
  const groups = new Map<string, Point[]>();
  for (const row of rows) {
    if (row.t.decision === '忽略') continue;
    const key = JSON.stringify([row.r.origin.id, row.t.thread, row.i.commercial]);
    const g = groups.get(key) ?? [];
    g.push(row);
    groups.set(key, g);
  }
  return [...groups].map(([key, group]) => {
    const first = group[0]!;
    const narration = [...group].sort(
      (a, b) => a.r.ordinal - b.r.ordinal || a.f.offset - b.f.offset,
    );
    const seeds: Point[] = [];
    const goals: Point[] = [];
    const pairs: { start: Point; end: Point; distance: number }[] = [];
    const unmatched: Point[] = [];
    for (const end of narration) {
      const phase = end.t.phase;
      if (phase === '埋设') seeds.push(end);
      if (phase === '目标') goals.push(end);
      if (phase !== '回收' && phase !== '兑现') continue;
      const start = phase === '回收' ? seeds.pop() : goals.pop();
      if (start) pairs.push({ start, end, distance: end.r.ordinal - start.r.ordinal });
      else unmatched.push(end);
    }
    return {
      key,
      title: first.title,
      name: first.t.thread,
      pending: seeds.length + goals.length > 0,
      seeds: seeds.map((p) => p.r.ordinal),
      goals: goals.map((p) => p.r.ordinal),
      pairs,
      unmatched,
      tentative: group.some((x) => x.t.decision === '待核对'),
      path: group.map((x) => '第' + x.r.ordinal + '章 ' + x.t.phase).join(' → '),
      curve: group
        .map((x, i) => [(i * 100) / Math.max(1, group.length - 1), 12 - 2 * x.t.emotion].join(','))
        .join(' '),
      emotions: group.map((x) => x.t.emotion).join(' → '),
    };
  });
}
