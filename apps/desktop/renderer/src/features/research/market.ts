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
  const raw = input.trim().replaceAll('\r', '');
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
        if (['rank', 'words', 'value'].includes(key))
          return [key, value === '' ? null : Number(value)];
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
