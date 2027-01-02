import { contractInput } from '../testkit/strict-test-doubles.js';
import { createProviderAdapter } from '../../packages/core-service/src/provider-adapter-runtime.js';
import { analyseText } from '../../packages/core-service/src/study/model.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, vi } from 'vitest';
import {
  CoreProjectOperationSchema,
  StudyInputSchema,
  StudyResponseSchema,
  type StudyAction,
  type StudyMethod,
} from '@worldforge/contracts';
import { studyPrompt } from '@worldforge/prompts';
import {
  sample,
  metrics,
  digest,
  observe,
  verifyFindings,
} from '../../packages/core-service/src/study/analysis.js';
import { indexBook, splitBook, manuscript } from '../../packages/core-service/src/study/books.js';
import { runStudy } from '../../packages/core-service/src/study/service.js';
import { parseFeed } from '../../packages/core-service/src/study/feeds.js';
import { stageMethods, chapter } from '../../packages/core-service/src/study/store.js';
import {
  history,
  marketChanges,
  identity,
  median,
  parseBoard,
  summary,
} from '../../apps/desktop/renderer/src/features/research/market.js';

vi.mock('../../packages/core-service/src/provider-adapter-runtime.js', () => ({
  createProviderAdapter: vi.fn(),
  createBoundedProviderFetch: vi.fn(),
}));
const scope = {
  platform: '起点',
  list: '新书榜',
  channel: '男频',
  date: '2026-12-31',
  source: '作者导入',
};
const board = parseBoard(
  '排名,书名,作者,简介,分类,字数\n1,灯,甲,"转身,回头",奇幻,10\n2,灯,甲,,奇幻,10\n3,山,乙,,冒险,20',
  scope,
);
function fixture() {
  const db = new DatabaseSync(':memory:');
  const projectId = randomUUID();
  db.exec(
    'CREATE TABLE projects(id TEXT PRIMARY KEY,schema_version INTEGER);CREATE TABLE project_settings(setting_key TEXT PRIMARY KEY,value_json TEXT);',
  );
  db.prepare('INSERT INTO projects VALUES(?,45)').run(projectId);
  db.exec(readFileSync('migrations/project/0048_creative_study.sql', 'utf8'));
  const services = {
    projectWorkspace: {
      assertActiveProject: () => undefined,
      readProject: (_: string, fn: (db: DatabaseSync) => unknown) => fn(db),
      writeProject: async (_: string, id: string, fn: (db: DatabaseSync) => unknown) => {
        expect(id).toBe(projectId);
        db.exec('BEGIN');
        try {
          const result = fn(db);
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    },
    research: {
      readStudyText: async () => ({
        mediaType: 'text/plain',
        text: '第一章 夜\n他回头，却没有人。\n第二章 日\n有人应答。',
        displayName: '夜.txt',
      }),
    },
  };
  const run = async (action: StudyAction) =>
    StudyResponseSchema.parse(
      await runStudy(
        contractInput<Parameters<typeof runStudy>[0]>(services),
        randomUUID(),
        { projectId, action },
        null,
        null,
      ),
    );
  const enable = () =>
    db.prepare('INSERT INTO project_settings VALUES(?,?)').run(
      'longform.ai',
      JSON.stringify({
        schemaVersion: 1,
        styleProfiles: [],
        taskRoutes: [],
        activeStyleProfileId: null,
        webNovel: {
          enabled: true,
          audience: '',
          reviewOnly: false,
          methods: {
            opening: true,
            hook: true,
            payoff: true,
            pacing: true,
            repetition: true,
            voice: true,
          },
        },
      }),
    );
  return { db, run, enable, projectId };
}
const method: StudyMethod = {
  kind: 'method',
  mechanism: '安排两次相反的选择',
  genre: '通用',
  category: '结构',
  conditions: '建立冲突',
  risks: '重复',
  variants: '改变代价',
  rating: '不入上下文',
  steps: '设置动机',
  evidence: '外书原句',
  approved: true,
  stages: ['chapter', 'validate'],
  origin: null,
};
describe('创作研究', () => {
  it('extracts readable public titles and drops unreadable source text', () => {
    const source =
      '<div class="rank-book-item"><div class="title"><a href="/page/123">夜行</a></div><div class="author"><span>青</span></div><div class="desc abstract">新书</div><div class="book-item-footer">在读 3.2万</div>';
    expect(parseFeed('番茄新书', source, scope.date).entries[0]).toMatchObject({
      title: '夜行',
      value: 32000,
      author: '青',
      intro: '新书',
    });
    expect(() => parseFeed('番茄阅读', source.replace('夜行', '\uE013'), scope.date)).toThrow();
    expect(() =>
      parseFeed('番茄新书', source.replace('/page', 'https://other.example/page'), scope.date),
    ).toThrow();
  });
  it('bounds the model request and rejects incomplete and unsupported citations', async () => {
    const request = vi.fn();
    const config = { model: 'sample' } as Parameters<typeof analyseText>[0];
    const invoke = () =>
      analyseText(config, null, 1024, '深度', false, '节奏', '风突然停了。', 1, 100);
    function stream(quote: string, finishReason: string) {
      vi.mocked(createProviderAdapter).mockReturnValueOnce({
        protocol: 'openai_compatible',
        listModels: vi.fn(),
        testConnection: vi.fn(),
        async *generate(input) {
          request(input);
          yield {
            type: 'delta',
            text: JSON.stringify({
              findings: [
                {
                  angle: '转折',
                  quote,
                  mechanism: '环境变化',
                  observation: '静止',
                  risk: '重复',
                  variation: '改变意象',
                },
              ],
            }),
          };
          yield { type: 'completed', finishReason };
        },
      });
    }
    stream('突然停了', 'stop');
    expect((await invoke())[0]?.offset).toBe(101);
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      maxOutputTokens: 1024,
      model: 'sample',
      metadata: { promptId: 'study.analysis' },
    });
    stream('凭空捏造', 'stop');
    await expect(invoke()).rejects.toThrow('No verified evidence');
    stream('突然停了', 'length');
    await expect(invoke()).rejects.toThrow('Incomplete analysis');
  });
  it('rebuilds chapter summaries, invalidates dependent cards and keeps other sources', async () => {
    const { db, run, projectId } = fixture();
    const book = (await run({ type: 'import', attachmentId: randomUUID(), update: null }))
      .items[0]!;
    const origin = { id: book.id, revision: book.revision };
    const analyse = (ordinal: number, mode: '标准' | '综合') =>
      run({
        type: 'analyse',
        mode,
        ordinal,
        part: 1,
        focus: '',
        commercial: false,
        selection: [],
        provider: null,
        origin,
      });
    await expect(analyse(1, '综合')).rejects.toThrow();
    await analyse(1, '标准');
    const report = (await analyse(1, '综合')).items[0]!;
    await run({
      type: 'method',
      item: null,
      title: '合并',
      commercial: false,
      method: { ...method, origin: { id: report.id, revision: report.revision } },
    });
    expect(stageMethods(db, projectId, false, false, 'chapter')).toHaveLength(1);
    await analyse(2, '标准');
    expect(stageMethods(db, projectId, false, false, 'chapter')).toHaveLength(0);
    const items = (await run({ type: 'list' })).items;
    expect(items.find((i) => i.id === report.id)).toBeUndefined();
    expect(items.filter((i) => i.payload.kind === 'report')).toHaveLength(2);
    db.close();
  });
  it('rejects stale revisions and corrupt sources without rewriting the manuscript', async () => {
    const { db, run, projectId } = fixture();
    const indexed = indexBook(db, projectId, '参考', '附件', false, [
      { title: '章', body: '只在本地。' },
    ]);
    const book = { id: indexed.id, revision: indexed.revision };
    const state = await run({ type: 'read', book, ordinal: 1 });
    expect(state.chapter?.body).toBe('只在本地。');
    db.prepare('UPDATE study_chapters SET body=? WHERE book_id=?').run('新内容', book.id);
    await expect(run({ type: 'read', book, ordinal: 1 })).rejects.toThrow('Invalid chapter hash');
    await expect(
      run({ type: 'remove', item: { ...book, revision: randomUUID() } }),
    ).rejects.toThrow();
    expect((await run({ type: 'list' })).items).toHaveLength(1);
    db.close();
  });
  it('updates subscription state, rejects repeated rank numbers and limits selected data', async () => {
    const { db, run, enable } = fixture();
    enable();
    await run({ type: 'watch', feed: '晋江新晋作者', interval: 12 });
    const result = await run({ type: 'watch', feed: '晋江新晋作者', interval: 24 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.payload).toMatchObject({ interval: 24 });
    await expect(
      run({
        type: 'snapshot',
        snapshot: { ...board, entries: [board.entries[0]!, board.entries[0]!] },
      }),
    ).rejects.toThrow();
    const source = (await run({ type: 'snapshot', snapshot: board })).items.find(
      (x) => x.payload.kind === 'snapshot',
    )!;
    await expect(
      run({
        type: 'analyse',
        origin: { id: source.id, revision: source.revision },
        mode: '扫榜',
        provider: null,
        ordinal: 1,
        part: 1,
        commercial: true,
        focus: '',
        selection: [5],
      }),
    ).rejects.toThrow();
    db.close();
  });
  it('rejects arbitrary URLs, credentials and cross-boundary fields', () => {
    const projectId = randomUUID();
    expect(
      StudyInputSchema.safeParse({ projectId, action: { type: 'fetch', feed: 'http://localhost' } })
        .success,
    ).toBe(false);
    expect(
      StudyInputSchema.safeParse({ projectId, action: { type: 'list' }, credential: 'x' }).success,
    ).toBe(false);
    expect(
      CoreProjectOperationSchema.parse({
        operation: 'research.study',
        input: { projectId, action: { type: 'list' } },
        credential: null,
        provider: null,
      }).operation,
    ).toBe('research.study');
  });
  it('keeps formatting and rejects incomplete records', () => {
    expect(board.entries[0]?.intro).toBe('转身,回头');
    expect(parseBoard(JSON.stringify(board.entries), scope)).toEqual(board);
    expect(() => parseBoard('1,书名', scope)).toThrow();
    expect(() => parseBoard('1,"书名', scope)).toThrow();
    expect(median([1, 20, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(summary(board.entries).join('')).toContain('奇幻');
  });
  it('keeps periods separate and deduplicates cross-chart appearances', () => {
    const h = history(board, [
      board,
      { ...board, list: '月票榜' },
      { ...board, date: '2026-12-30' },
      { ...board, platform: '其他', date: '2026-12-29' },
    ]);
    expect(h.unique).toHaveLength(2);
    expect(h.dates).toHaveLength(1);
    expect(h.appearances.get(identity(board.entries[0]!))?.size).toBe(1);
  });
  it('parses only matching public list links', () => {
    const html =
      '<a href="/book/35/"><h2 title="新书榜第2位">灯</h2><p class="subTitle">甲 · 奇幻 · 5万票</p></a>';
    expect(parseFeed('起点新书', html, scope.date).entries[0]).toMatchObject({
      title: '灯',
      rank: 2,
      author: '甲',
      value: 50000,
    });
    expect(() => parseFeed('起点畅销', html, scope.date)).toThrow();
    expect(
      parseFeed('晋江新晋作者', '<li><a href="/book2/567">云</a></li>', scope.date).entries[0]
        ?.title,
    ).toBe('云');
    expect(() => parseFeed('晋江新晋作者', '登录后查看', scope.date)).toThrow();
  });
  it('keeps Unicode intact and verifies unique source coordinates', () => {
    const text = '青'.repeat(9999) + '😊' + '转身';
    expect(sample(text, 1).body + sample(text, 2).body).toBe(text);
    const f = {
      angle: '选择',
      observation: '观察',
      mechanism: '反转',
      risk: '重复',
      variation: '换视角',
    };
    expect(
      verifyFindings(
        text,
        { findings: ['青青', '转身', '不存在'].map((quote) => ({ ...f, quote })) },
        5,
      ),
    ).toEqual([{ ...f, quote: '转身', offset: 10006 }]);
    expect(metrics('“笑”却哭了？')).toMatchObject({ emotion: 0, turns: 1, suspense: 1 });
    expect(
      observe(text, false, 1, '快速', 0).every(
        (x) => text.slice(x.offset, x.offset + x.quote.length) === x.quote,
      ),
    ).toBe(true);
  });
  it('separates ordinary analysis from serial fiction in model requests', () => {
    const local = studyPrompt('深度', false, '', '材料', digest('材料'), 1);
    expect(local.system).not.toContain('爽点循环');
    expect(local.metadata.promptVersion).toBe(1);
    expect(studyPrompt('扫榜', true, '', '材料', digest('材料'), 1).system).toContain(
      '不可推断销量',
    );
  });
  it('splits Chinese and Markdown chapters and excludes removed drafts', () => {
    const { db, projectId } = fixture();
    expect(splitBook('第一章 夜\n甲\n第二章 天\n乙', '书', false).map((x) => x.body)).toEqual([
      '甲',
      '乙',
    ]);
    expect(splitBook('# 一\n甲\n# 二\n乙', '书', true)).toHaveLength(2);
    db.exec(
      "CREATE TABLE chapters(id,title,volume_id,order_key,active_draft_id,deleted_at);CREATE TABLE drafts(id,status);CREATE TABLE volumes(id,project_id,order_key,deleted_at);CREATE TABLE draft_blocks(id,draft_id,order_key,text);INSERT INTO drafts VALUES(1,'active');INSERT INTO draft_blocks VALUES(2,1,1,'本书');INSERT INTO chapters VALUES(1,'甲',1,1,1,NULL),(2,'乙',1,2,1,'deleted');",
    );
    db.prepare('INSERT INTO volumes VALUES(1,?,1,NULL)').run(projectId);
    expect(manuscript(db, projectId)).toEqual([{ title: '甲', body: '本书' }]);
    db.close();
  });
  it('imports into an isolated index, resumes a batch and invalidates edited chapters', async () => {
    const { db, run, projectId } = fixture();
    const book = (await run({ type: 'import', attachmentId: randomUUID(), update: null }))
      .items[0]!;
    const origin = { id: book.id, revision: book.revision };
    const c = chapter(db, book, 1);
    expect(c.body).toContain('回头');
    const a = {
      type: 'analyse',
      origin,
      ordinal: 1,
      part: 1,
      commercial: false,
      focus: '',
      mode: '快速',
      provider: null,
      selection: [],
    } as const;
    const first = await run({ ...a, selection: [] });
    expect(first.items[0]?.payload.kind).toBe('report');
    expect((await run({ ...a, selection: [] })).notice).toContain('复用');
    const next = indexBook(
      db,
      projectId,
      '夜',
      '附件',
      false,
      [c, { body: '新增', title: '第二章' }],
      book,
    );
    expect((await run({ type: 'list' })).items).toHaveLength(2);
    await expect(run({ type: 'remove', item: origin })).rejects.toThrow();
    indexBook(db, projectId, '夜', '附件', false, [{ body: '变化', title: '第一章' }], next);
    expect((await run({ type: 'list' })).items).toHaveLength(1);
    db.close();
  });
  it('blocks commercial reads and writes in normal mode and checks review-only methods', async () => {
    const { db, run, projectId, enable } = fixture();
    await expect(run({ type: 'snapshot', snapshot: board })).rejects.toThrow();
    enable();
    const s = (await run({ type: 'snapshot', snapshot: board })).items[0]!;
    const source = { id: s.id, revision: s.revision };
    const result = await run({
      type: 'analyse',
      mode: '扫榜',
      origin: source,
      commercial: true,
      selection: [1],
      part: 1,
      ordinal: 1,
      provider: null,
      focus: '',
    });
    expect(JSON.stringify(result.items)).not.toContain('冒险');
    await run({
      type: 'method',
      commercial: true,
      item: null,
      title: '方法',
      method: { ...method, origin: source },
    });
    expect(stageMethods(db, projectId, false, false, 'validate')).toEqual([]);
    expect(stageMethods(db, projectId, true, true, 'chapter')).toEqual([]);
    const guides = stageMethods(db, projectId, true, true, 'validate');
    expect(guides[0]?.content).toContain('改变代价');
    expect(guides[0]?.content).not.toContain('外书原句');
    db.exec('DELETE FROM project_settings');
    expect((await run({ type: 'list' })).items).toEqual([]);
    enable();
    await run({ type: 'remove', item: source });
    expect(stageMethods(db, projectId, true, false, 'validate')).toEqual([]);
    db.close();
  });
});

it('保留百万字章节、非首批证据及未变章节，更新后清理失效的线索', async () => {
  const { db, run, projectId } = fixture();
  const sections = Array.from({ length: 100 }, (_, i) => ({
    title: '章节' + i,
    body: '云'.repeat(10000) + '他终于回来了。',
  }));
  const book = indexBook(db, projectId, '长篇', '附件', false, sections);
  const origin = { id: book.id, revision: book.revision };
  expect(chapter(db, book, 100).body.length).toBeGreaterThan(10000);
  const analyse: StudyAction = {
    type: 'analyse',
    origin,
    ordinal: 100,
    part: 1,
    mode: '深度',
    commercial: false,
    provider: null,
    focus: '',
    selection: [],
  };
  expect((await run(analyse)).nextPart).toBe(2);
  const report = (await run({ ...analyse, part: 2 })).items[0]!;
  const action: Extract<StudyAction, { type: 'trace' }> = {
    type: 'trace',
    item: null,
    trace: {
      kind: 'trace',
      index: 0,
      origin: { id: report.id, revision: report.revision },
      thread: '归来',
      phase: '回收',
      storyOrder: 2,
      actor: '旅人',
      cause: '离开',
      change: '回到故乡',
      emotion: 3,
      decision: '有意设计',
      comment: '慢热',
    },
  };
  const entry = (await run(action)).items.find((i) => i.payload.kind === 'trace')!;
  expect(entry.commercial).toBe(false);
  await expect(run(action)).rejects.toThrow();
  await expect(run({ ...action, trace: { ...action.trace, index: 24 } })).rejects.toThrow();
  await run({
    ...action,
    item: { id: entry.id, revision: entry.revision },
    trace: { ...action.trace, comment: '已修改' },
  });
  indexBook(db, projectId, '长篇', '附件', false, sections.slice(0, 99), book);
  expect((await run({ type: 'list' })).items).toHaveLength(1);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});
it('方法按用途排除重名冲突，修改保留旧版', async () => {
  const { db, run } = fixture();
  const action: Extract<StudyAction, { type: 'method' }> = {
    type: 'method',
    item: null,
    commercial: false,
    method,
    title: '转折',
  };
  const prev = (await run(action)).items[0]!;
  await expect(run(action)).rejects.toThrow();
  const updated = await run({
    ...action,
    item: { id: prev.id, revision: prev.revision },
    method: { ...method, mechanism: '换一个决定' },
  });
  expect(updated.items[0]?.payload).toMatchObject({
    history: [{ title: '转折', card: { mechanism: method.mechanism } }],
  });
  db.close();
});
it('按快照时间比较新人、新书、长篇和组合标签，不推断缺失数据', async () => {
  const { cohort, signals, genreDelta, newcomerReview, sellingPoints } =
    await import('../../apps/desktop/renderer/src/features/research/market.js');
  const row = {
    ...board.entries[0]!,
    title: '重生后我在山间',
    intro: '我成为医生，却必须离开，能否重来？',
    tags: '田园 古代',
    published: '2026-11-11',
    level: '新人',
  };
  for (const group of ['新人作者', '近九十天', '十万字以内'])
    expect(cohort(row, scope.date, group)).toBe(true);
  expect(cohort({ ...row, published: null }, scope.date, '近九十天')).toBe(false);
  expect(cohort({ ...row, words: 500000 }, '2027-12-01', '成熟长篇')).toBe(true);
  expect(signals(Array(6).fill(row)).join('')).toContain('100%');
  const review = newcomerReview([row, { ...row, title: '山海' }], scope.date, [
    { ...row, rank: row.rank + 1 },
  ]).join(' ');
  expect(review).toContain('已署名新人 1 位');
  expect(review).toContain('上升 1 本');
  expect(newcomerReview([], scope.date).join(' ')).toContain('新人样本不足');
  expect(sellingPoints(row).join(' ')).toContain('书名「重生」');
  expect(sellingPoints(row).join(' ')).toContain('必须离开');
  expect(sellingPoints({ ...row, title: '甲', intro: '他会回来吗？' }).join(' ')).toContain('期待');
  expect(sellingPoints({ ...row, title: '甲', intro: '' })).toEqual([]);
  expect(genreDelta([row], [])).toContain('0 → 1');
  expect(genreDelta([row], [])).toContain('无样本 → 100.0%');
  expect(cohort({ ...row, level: '非新人' }, '2026-01-01', '新人作者')).toBe(false);
  const html =
    '<a href="/shuku/12/">1</a><a href="/shuku/12/">春日</a><a href="https://other.example/shuku/13/">外站</a>';
  expect(parseFeed('七猫大热', html, scope.date).entries.map((x) => x.title)).toEqual(['春日']);
});
it('绑定作者选定的上榜书和授权附件，拒绝串用与重复关联，删榜保留书', async () => {
  const { db, run, enable } = fixture();
  const book = (await run({ type: 'import', attachmentId: randomUUID(), update: null })).items[0]!;
  enable();
  const snap = (await run({ type: 'snapshot', snapshot: board })).items.find(
    (x) => x.payload.kind === 'snapshot',
  )!;
  const snapshot = { id: snap.id, revision: snap.revision };
  const link: StudyAction = {
    type: 'benchmark',
    snapshot,
    rank: 1,
    book: { id: book.id, revision: book.revision },
  };
  await expect(run({ ...link, rank: 900 })).rejects.toThrow();
  await expect(run({ ...link, book: snapshot })).rejects.toThrow();
  expect((await run(link)).items.some((i) => i.payload.kind === 'benchmark')).toBe(true);
  await expect(run(link)).rejects.toThrow();
  db.exec('DELETE FROM project_settings');
  expect((await run({ type: 'list' })).items).toHaveLength(1);
  await expect(run(link)).rejects.toThrow();
  enable();
  expect((await run({ type: 'remove', item: snapshot })).items.map((i) => i.id)).toEqual([book.id]);
  db.close();
});
it('按证据生成待核对的双时间线，作者修订优先，跨批次不误报章末', async () => {
  const { chapterPacing, traceRows, threads, comparisons, relationships } =
    await import('../../apps/desktop/renderer/src/features/research/study-guides.js');
  const { db, run } = fixture();
  const book = (await run({ type: 'import', attachmentId: randomUUID(), update: null })).items[0]!;
  const reports = [];
  for (const ordinal of [1, 2]) {
    const i = (
      await run({
        type: 'analyse',
        origin: { id: book.id, revision: book.revision },
        ordinal,
        part: 1,
        mode: '深度',
        commercial: false,
        provider: null,
        selection: [],
        focus: '',
      })
    ).items[0]!;
    if (i.payload.kind !== 'report') throw new Error('没有报告');
    i.payload.findings[0]!.event = {
      thread: '约定',
      storyOrder: 3 - ordinal,
      phase: ordinal === 1 ? '埋设' : '回收',
      actor: '甲乙',
      cause: '约定',
      change: '到达',
      emotion: ordinal,
    };
    reports.push(i);
  }
  const rows = traceRows([book, ...reports], book.id, '约定', true);
  expect(rows.map((x) => x.r.ordinal)).toEqual([2, 1]);
  expect(threads(rows)[0]?.pending).toBe(false);
  expect(threads(rows)[0]?.pairs[0]).toMatchObject({
    distance: 1,
    start: { r: { ordinal: 1 } },
    end: { r: { ordinal: 2 } },
  });
  expect(threads(rows.slice(0, 1))[0]?.unmatched).toHaveLength(1);
  expect(threads(rows.slice(1))[0]?.pending).toBe(true);
  expect(relationships(rows)[0]?.group.map((x) => x.r.ordinal)).toEqual([2, 1]);
  expect(relationships(rows.map((x) => ({ ...x, t: { ...x.t, decision: '忽略' } })))).toEqual([]);
  const pacing = chapterPacing([
    { ...rows[0]!.r, length: 1000, dialogue: 40, emotion: 2, turns: 3 },
    { ...rows[0]!.r, part: 2, length: 3000, dialogue: 20, emotion: -3, turns: 1 },
  ]);
  expect(pacing).toMatchObject([
    { length: 4000, parts: 2, dialogue: 25, emotion: -1, turnsPerThousand: 1 },
  ]);
  const seed = rows[1]!;
  const payoff = rows[0]!;
  const goal = { ...seed, t: { ...seed.t, phase: '目标' as const } };
  expect(threads([payoff, seed, goal])[0]?.goals).toEqual([1]);
  expect(threads([seed, seed, payoff])[0]?.seeds).toEqual([1]);
  expect(threads([seed, { ...payoff, t: { ...payoff.t, decision: '忽略' } }])[0]?.pending).toBe(
    true,
  );
  expect(threads([{ ...seed, t: { ...seed.t, decision: '忽略' } }])).toEqual([]);
  const found = rows.map((x) => ({ ...x.f, n: x.r.ordinal, part: x.r.part }));
  const sequence = rows.map((x) => x.r).reverse();
  const partial = comparisons([{ i: book, found, sequence: sequence.slice(1) }], [found[0]!.angle]);
  expect(partial[0]?.range).toEqual([]);
  expect(partial[0]?.points[0]?.gap).toBe(true);
  expect(comparisons([{ i: book, found, sequence }], [found[0]!.angle])[0]?.range).toEqual([
    100, 100,
  ]);
  expect(
    observe('“我一定要找到你。”', true, 1, '深度', 0, false).map((x) => x.angle),
  ).not.toContain('章末追读');
  expect(observe('终于见面', true, 1, '深度', 10000, true).map((x) => x.angle)).toContain(
    '章末追读',
  );
  expect(observe('青'.repeat(39) + '😊，转折', false, 1, '快速', 0)[0]?.quote).toContain('😊');
  db.close();
});
it('百万字完整逐章分析、复用、综合及校验证据', async () => {
  const { db, run, projectId } = fixture();
  const sections = Array.from({ length: 250 }, (_, i) => ({
    title: '第' + (i + 1) + '章',
    body: '那一年，雨过天晴。他为了赶路决定离开，却记得约定。'.repeat(160),
  }));
  expect(sections.reduce((n, s) => n + s.body.length, 0)).toBeGreaterThanOrEqual(1000000);
  const book = indexBook(db, projectId, '长篇压力验证', '授权附件', false, sections);
  const task: Extract<StudyAction, { type: 'analyse' }> = {
    type: 'analyse',
    origin: { id: book.id, revision: book.revision },
    ordinal: 1,
    part: 1,
    mode: '深度',
    commercial: false,
    provider: null,
    selection: [],
    focus: '',
  };
  for (let i = 0; i < sections.length; i++) {
    const action = { ...task, ordinal: i + 1 };
    const result = (await run(action)).items[0]!.payload;
    if (result.kind !== 'report') throw new Error('缺少报告');
    for (const f of result.findings)
      expect(sections[i]!.body.slice(f.offset, f.offset + f.quote.length)).toBe(f.quote);
  }
  expect((await run(task)).notice).toContain('复用');
  expect((await run({ ...task, mode: '综合' })).nextPart).toBe(2);
  expect((await run({ type: 'list' })).items).toHaveLength(252);
  db.close();
});
it('仅从同站公开书籍页读取可核对标题，固定请求上限并禁用重定向', async () => {
  const { createBoundedProviderFetch } =
    await import('../../packages/core-service/src/provider-adapter-runtime.js');
  const { fetchBoard } = await import('../../packages/core-service/src/study/feeds.js');
  const html =
    Array.from(
      { length: 10 },
      (_, i) =>
        '<div class="rank-book-item"><div class="title"><a href="/page/' +
        i +
        '">\ue011</a></div></div>',
    ).join('') + '<a href="https://other.example/page/22">外站</a>';
  const get = vi.fn(
    async (url: RequestInfo | URL) =>
      new Response(
        String(url).endsWith('/rank') ? html : '<title>原创测试书完整版在线免费阅读_样本</title>',
      ),
  );
  vi.mocked(createBoundedProviderFetch).mockReturnValueOnce(get);
  const data = await fetchBoard('番茄阅读');
  expect(get).toHaveBeenCalledTimes(6);
  expect(data.entries).toHaveLength(5);
  expect(get).toHaveBeenCalledWith(
    'https://fanqienovel.com/page/0',
    expect.objectContaining({ redirect: 'error', credentials: 'omit' }),
  );
  expect(data.entries[0]?.title).toBe('原创测试书');
});
it('只更新作者已授权且到期的榜单，读取失败保留历史，停用后不再请求', async () => {
  const { db, run, enable } = fixture();
  const { createBoundedProviderFetch } =
    await import('../../packages/core-service/src/provider-adapter-runtime.js');
  const get = vi.fn(async () => new Response('<li><a href="/book2/567">云</a></li>'));
  vi.mocked(createBoundedProviderFetch).mockReturnValue(get);
  const refresh = () => run({ type: 'refresh' });
  const expire = () =>
    db.exec("UPDATE creative_studies SET updated_at='2025-01-01T00:00:00.000Z' WHERE kind='watch'");
  await refresh();
  enable();
  await refresh();
  await run({ type: 'watch', feed: '晋江新晋作者', interval: 1 });
  await refresh();
  expect(get).not.toHaveBeenCalled();
  expire();
  await refresh();
  await refresh();
  expect(get).toHaveBeenCalledTimes(1);
  expire();
  get.mockRejectedValueOnce(new Error('offline'));
  await refresh();
  expect(
    db.prepare("SELECT count(*) AS n FROM creative_studies WHERE kind='snapshot'").get()?.n,
  ).toBe(1);
  expect(
    db
      .prepare(
        "SELECT json_extract(payload,'$.lastFailed') AS failed FROM creative_studies WHERE kind='watch'",
      )
      .get()?.failed,
  ).toBe(1);
  expire();
  db.exec('DELETE FROM project_settings');
  await refresh();
  expect(get).toHaveBeenCalledTimes(2);
  vi.mocked(createBoundedProviderFetch).mockReset();
  db.close();
});

it('同一本书的拆书设置独立，忽略和撤销会重建综合材料，不外发私人批注', async () => {
  const { db, run } = fixture();
  const book = (await run({ type: 'import', attachmentId: randomUUID(), update: null })).items[0]!;
  const task: Extract<StudyAction, { type: 'analyse' }> = {
    type: 'analyse',
    origin: { id: book.id, revision: book.revision },
    ordinal: 1,
    part: 1,
    mode: '标准',
    commercial: false,
    focus: '',
    selection: [],
    provider: null,
  };
  const report = (await run(task)).items[0]!;
  if (report.payload.kind !== 'report') throw new Error('没有逐章报告');
  await run({ ...task, ordinal: 2, mode: '深度' });
  const combined = {
    ...task,
    mode: '综合' as const,
    sourceAnalysisKey: report.payload.analysisKey,
  };
  const first = (await run(combined)).items[0]!;
  if (first.payload.kind !== 'report') throw new Error('没有综合报告');
  expect(first.payload.material).toContain('第1章');
  expect(first.payload.material).not.toContain('第2章');
  await expect(run({ ...combined, sourceAnalysisKey: '0'.repeat(64) })).rejects.toThrow();
  const result = await run({
    type: 'trace',
    item: null,
    trace: {
      kind: 'trace',
      origin: { id: report.id, revision: report.revision },
      index: 0,
      phase: '事件',
      storyOrder: 1,
      thread: '不发送',
      actor: '',
      cause: '',
      change: '',
      emotion: 0,
      decision: '忽略',
      comment: '私人评语',
    },
  });
  expect(result.items.some((i) => i.id === first.id)).toBe(false);
  const trace = result.items.find((i) => i.payload.kind === 'trace')!;
  const updated = (await run(combined)).items[0]!;
  if (updated.payload.kind !== 'report') throw new Error('没有更新报告');
  expect(updated.payload.material).not.toContain('私人评语');
  expect(updated.payload.material.length).toBeLessThan(first.payload.material.length);
  await run({ type: 'remove', item: { id: trace.id, revision: trace.revision } });
  expect((await run(combined)).items[0]?.payload).toMatchObject({
    material: first.payload.material,
  });
  db.close();
});
it('榜单支持全角和分组数字，不把布尔值或空白当热度，区分留榜与样本变化', () => {
  const current = parseBoard(
    '排名,书名,作者,字数\r１,甲,某,"１２,３４５"\r２,乙,某,',
    scope,
  ).entries;
  expect(current.map((e) => e.words)).toEqual([12345, null]);
  expect(() => parseBoard('[{"rank":true,"title":"甲","author":"某"}]', scope)).toThrow();
  const old = [
    { ...current[0]!, rank: 3 },
    { ...current[1]!, title: '丙' },
  ];
  expect(marketChanges(current, old)).toMatchObject({
    retained: 1,
    added: 1,
    rising: 1,
    falling: 0,
    unchanged: 0,
    missing: [old[1]],
  });
});
