import { StudySnapshotSchema, type StudyEntry, type StudySnapshot } from '@worldforge/contracts';
type Scope = Pick<StudySnapshot, 'date' | 'list' | 'channel' | 'platform' | 'source'>;
export const headings = [
  '排名',
  '书名',
  '作者',
  '分类',
  '标签',
  '字数',
  '作者等级',
  '发布日期',
  '简介',
  '指标',
  '数值',
  '链接',
];
const keys = [
  'rank',
  'title',
  'author',
  'genre',
  'tags',
  'words',
  'level',
  'published',
  'intro',
  'metric',
  'value',
  'url',
];
function csv(raw: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    inQuote = false;
  const sep = raw.split('\n')[0]?.includes('\t') ? '\t' : ',';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') {
      if (inQuote && raw[i + 1] === '"') {
        cell += '"';
        i++;
      } else inQuote = !inQuote;
    } else if (!inQuote && (c === sep || c === '\n')) {
      row.push(cell.trim());
      cell = '';
      if (c === '\n') {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else cell += c;
  }
  if (inQuote) throw new Error('请补全引号');
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
export function parseBoard(input: string, scope: Scope) {
  const raw = input.trim().replace(/\r\n?/gu, '\n');
  let rows: unknown;
  if (raw.startsWith('[') || raw.startsWith('{')) {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return StudySnapshotSchema.parse(data);
    rows = data;
  } else {
    const table = csv(raw);
    const header =
      table[0]?.includes('排名') || table[0]?.includes('rank') ? table.shift() : headings;
    rows = table.map((row) =>
      Object.fromEntries(row.map((value, i) => [header?.[i] ?? '', value])),
    );
  }
  if (!Array.isArray(rows)) throw new Error('榜单格式无效');
  const entries = rows.map((v: unknown) => {
    if (typeof v !== 'object' || !v) throw new Error('榜单条目格式无效');
    const fields = new Map(Object.entries(v));
    return Object.fromEntries(
      keys.map((key, i) => {
        const value = fields.get(key) ?? fields.get(headings[i]!) ?? '';
        if (['rank', 'words', 'value'].includes(key)) {
          if (typeof value === 'number') return [key, value];
          if (typeof value !== 'string') throw new Error('榜单数字无效');
          const rawNumber = value.normalize('NFKC').trim();
          if (!rawNumber) return [key, null];
          if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/u.test(rawNumber))
            throw new Error('榜单数字无效');
          return [key, Number(rawNumber.replaceAll(',', ''))];
        }
        return [key, key === 'published' && !value ? null : value];
      }),
    );
  });
  return StudySnapshotSchema.parse({ ...scope, kind: 'snapshot', entries });
}
const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase();
export function identity(e: StudyEntry) {
  return e.author === '未标注' && e.url
    ? e.url
    : JSON.stringify([normalize(e.title), normalize(e.author)]);
}
export function counts(values: string[]) {
  const map = new Map<string, number>();
  for (const v of values) if (v) map.set(v, (map.get(v) ?? 0) + 1);
  return (
    [...map]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([k, n]) => k + ' × ' + n)
      .join('、') || '无数据'
  );
}
export function median(values: number[]) {
  values.sort((a, b) => a - b);
  return values.length
    ? (values[Math.floor(values.length / 2)]! + values[Math.floor((values.length - 1) / 2)]!) / 2
    : null;
}
export function bestRanks(entries: StudyEntry[]) {
  const unique = new Map<string, StudyEntry>();
  for (const e of entries) {
    const key = identity(e);
    if (e.rank < (unique.get(key)?.rank ?? Infinity)) unique.set(key, e);
  }
  return [...unique.values()].sort((a, b) => a.rank - b.rank);
}
export function history(current: StudySnapshot, all: StudySnapshot[]) {
  const series = all
    .filter(
      (s) =>
        s.platform === current.platform &&
        s.channel === current.channel &&
        s.list === current.list &&
        s.date < current.date,
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  const dates = new Map<string, StudySnapshot>();
  for (const s of series) if (!dates.has(s.date)) dates.set(s.date, s);
  const parallel = all.filter(
    (s) =>
      s.platform === current.platform &&
      s.channel === current.channel &&
      s.date === current.date &&
      s.list !== current.list,
  );
  const unique = bestRanks(current.entries);
  const appearances = new Map<string, Set<string>>();
  for (const s of parallel)
    for (const e of s.entries) {
      const k = identity(e),
        lists = appearances.get(k) ?? new Set<string>();
      lists.add(s.list);
      appearances.set(k, lists);
    }
  return { dates: [...dates.values()], unique, appearances };
}
export function summary(entries: StudyEntry[]) {
  const words = entries.flatMap((e) => (e.words === null ? [] : [e.words]));
  const metrics = Array.from(new Set(entries.map((e) => e.metric).filter(Boolean))).map((m) => {
    const values = entries.flatMap((e) => (e.metric === m && e.value !== null ? [e.value] : []));
    return m + '中位数 ' + (median(values) ?? '未知') + '（' + values.length + ' 本）';
  });
  const patterns = entries.map((e) =>
    /[？?]/u.test(e.title)
      ? '提问'
      : /[：:]/u.test(e.title)
        ? '分段'
        : /\d/u.test(e.title)
          ? '数字'
          : e.title.length >= 10
            ? '长标题'
            : '短标题',
  );
  return [
    '题材 ' + counts(entries.map((e) => e.genre)),
    '标签 ' + counts(entries.flatMap((e) => e.tags.split(/[,，、\s|]+/u))),
    '标题 ' + counts(patterns),
    '简介开头 ' + counts(entries.flatMap((e) => (e.intro ? [e.intro.slice(0, 4)] : []))),
    '字数中位数 ' + (median(words) ?? '未知'),
    '字数分布 ' +
      counts(
        words.map((n) => (n < 100000 ? '不足十万' : n < 300000 ? '十万至三十万' : '三十万以上')),
      ),
    '作者等级 ' + counts(entries.map((e) => e.level)),
    ...metrics,
  ];
}

// Compare the same cohort on each snapshot's own observation date.
export function cohort(e: StudyEntry, date: string, group: string) {
  const age = e.published ? (Date.parse(date) - Date.parse(e.published)) / 86400000 : null;
  switch (group) {
    case '新人作者':
      return (
        /新人|新晋|新手|签约新秀/u.test(e.level) &&
        !/(?:非|不是|不属于?)\s*(?:新人|新晋|新手|签约新秀)/u.test(e.level)
      );
    case '近九十天':
      return age !== null && age >= 0 && age <= 90;
    case '十万字以内':
      return e.words !== null && e.words <= 100000;
    case '成熟长篇':
      return e.words !== null && e.words >= 300000 && age !== null && age > 90;
    default:
      return true;
  }
}
const promises = [
  ['身份', /成为|身为|本是|原是|穿成|重生/u],
  ['冲突', /却|危机|追杀|被迫|背叛|必须/u],
  ['机制', /系统|绑定|能力|获得|规则|只要/u],
  ['期待', /能否|终将|究竟|如何|逆袭|[?？]/u],
] as const;
export function signals(entries: StudyEntry[]) {
  const terms = entries.flatMap((e) => [
    ...new Set(
      e.title.match(
        /穿越|重生|系统|开局|末世|修仙|直播|逆袭|签到|觉醒|我在|成为|离婚|全家|求生|副本|年代|逃荒|种田|无限|绑定/gu,
      ) ?? [],
    ),
  ]);
  const joins = entries.flatMap((e) => {
    const tags = [...new Set(e.tags.split(/[,，、\s|]+/u).filter(Boolean))].sort().slice(0, 8);
    return tags.flatMap((t, i) => tags.slice(i + 1).map((u) => t + ' × ' + u));
  });
  const profiles = entries.filter((e) => e.intro.trim());
  const common = new Map<string, number>();
  for (const e of entries) if (e.genre) common.set(e.genre, (common.get(e.genre) ?? 0) + 1);
  const n = [...common.values()].reduce((a, b) => a + b, 0);
  const overlap = [...common.values()].reduce((a, b) => a + b * (b - 1), 0);
  return [
    '书名词组 ' + counts(terms),
    '组合标签 ' + counts(joins),
    '简介线索（有简介 ' +
      profiles.length +
      ' 本）' +
      promises
        .map(([k, p]) => k + ' ' + profiles.filter((e) => p.test(e.intro)).length)
        .join(' · '),
    n < 5
      ? '分类样本不足，暂不判断集中程度'
      : '随机取两本同分类的比例 ' +
        Math.round((100 * overlap) / (n * (n - 1))) +
        '%（已标分类 ' +
        n +
        ' 本）',
    '仅统计明示词与分类。可保持核心期待，尝试改变人物身份、选择代价或冲突场景，另行验证。',
  ];
}

export function newcomerReview(rows: StudyEntry[], date: string, previous?: StudyEntry[]) {
  const known = rows.filter((e) => e.level && e.level !== '未标注' && e.level !== '未知');
  const entrants = known.filter((e) => cohort(e, date, '新人作者'));
  const prior = new Map(
    previous?.filter((e) => cohort(e, date, '新人作者')).map((e) => [identity(e), e.rank]),
  );
  const movement = entrants.flatMap((e) => {
    const rank = prior.get(identity(e));
    return rank === undefined ? [] : [rank - e.rank];
  });
  const authors = new Set(
    entrants.filter((e) => e.author !== '未标注').map((e) => normalize(e.author)),
  );
  const ranks = entrants.map((e) => e.rank);
  return [
    '作者等级有记录 ' +
      known.length +
      ' / ' +
      rows.length +
      ' 本，明示新人 ' +
      entrants.length +
      ' 本，已署名新人 ' +
      authors.size +
      ' 位（按署名去重）',
    '新人名次中位数 ' +
      (median(ranks) ?? '无数据') +
      ' · 新人题材 ' +
      counts(entrants.map((e) => e.genre)),
    ...(previous
      ? [
          '两期均明示新人且同范围可比 ' +
            movement.length +
            ' 本 · 上升 ' +
            movement.filter((n) => n > 0).length +
            ' 本 · 持平 ' +
            movement.filter((n) => n === 0).length +
            ' 本 · 下降 ' +
            movement.filter((n) => n < 0).length +
            ' 本',
        ]
      : []),
    entrants.length < 5
      ? '新人样本不足，请补充等级记录或扩大范围。'
      : '仅观察已上榜作品，无法据此估算新人的上榜概率。',
  ];
}

export function sellingPoints(entry: StudyEntry) {
  const sentences = entry.intro.match(/[^。！？!?\n]+[。！？!?]?/gu) ?? [];
  return promises.flatMap(([label, pattern]) => {
    const title = entry.title.match(pattern)?.[0];
    const sentence = sentences.find((s) => pattern.test(s));
    if (!title && !sentence) return [];
    const start = sentence ? Math.max(0, sentence.search(pattern) - 16) : 0;
    const snippet = sentence?.slice(start).replace(/^[\uDC00-\uDFFF]/u, '') ?? '';
    return [
      label +
        ' · ' +
        (title ? '书名「' + title + '」' : '书名未见明示词') +
        (sentence
          ? ' · 简介「' + Array.from(snippet).slice(0, 48).join('') + '」'
          : ' · 简介未见对应词'),
    ];
  });
}
export function marketChanges(current: StudyEntry[], prior: StudyEntry[]) {
  const now = new Map(current.map((e) => [identity(e), e]));
  const before = new Map(prior.map((e) => [identity(e), e]));
  const matched = current.filter((e) => before.has(identity(e)));
  const missing = prior.filter((e) => !now.has(identity(e)));
  const movement = matched.map((e) => before.get(identity(e))!.rank - e.rank);
  return {
    retained: matched.length,
    added: current.length - matched.length,
    missing,
    rising: movement.filter((d) => d > 0).length,
    falling: movement.filter((d) => d < 0).length,
    unchanged: movement.filter((d) => d === 0).length,
  };
}
export function genreDelta(now: StudyEntry[], prev: StudyEntry[]) {
  const tally = (rows: StudyEntry[]) => {
    const m = new Map<string, number>();
    for (const e of rows) if (e.genre) m.set(e.genre, 1 + (m.get(e.genre) ?? 0));
    return m;
  };
  const a = tally(now),
    b = tally(prev);
  const share = (n: number, rows: StudyEntry[]) =>
    rows.length ? ((100 * n) / rows.length).toFixed(1) + '%' : '无样本';
  return [...new Set([...a.keys(), ...b.keys()])]
    .map((k) => ({ k, n: a.get(k) ?? 0, p: b.get(k) ?? 0 }))
    .sort((l, r) => Math.abs(r.n - r.p) - Math.abs(l.n - l.p))
    .slice(0, 8)
    .map(
      ({ k, n, p }) =>
        k +
        ' ' +
        p +
        ' → ' +
        n +
        ' 本 · 占比 ' +
        share(p, prev) +
        ' → ' +
        share(n, now) +
        (Math.min(n, p) < 5 ? '（小样本）' : ''),
    )
    .join('　');
}
