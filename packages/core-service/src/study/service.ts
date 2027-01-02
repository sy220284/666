import type { DatabaseSync } from 'node:sqlite';
import {
  LongformAiSettingsSchema,
  StudyInputSchema,
  StudyItemSchema,
  type ProviderConfig,
  type StudyAction,
  type StudyInput,
  type StudyItem,
  type StudyReport,
  type StudyResponse,
} from '@worldforge/contracts';
import type { UtilityProjectServices } from '../utility-project-services.js';
import { indexBook, invalidateSummaries, manuscript, removeStudy, splitBook } from './books.js';
import { digest, metrics, observe, sample } from './analysis.js';
import { fetchBoard } from './feeds.js';
import { analyseText } from './model.js';
import { catalog, chapter, reject, requireItem, save } from './store.js';

type Analysis = Extract<StudyAction, { type: 'analyse' }>;
function commercialMode(db: DatabaseSync) {
  const row = db
    .prepare("SELECT value_json FROM project_settings WHERE setting_key='longform.ai'")
    .get();
  if (!row) return false;
  return (
    LongformAiSettingsSchema.parse({ ...JSON.parse(String(row.value_json)), updatedAt: null })
      .webNovel?.enabled === true
  );
}
function context(db: DatabaseSync, id: string, a?: Analysis) {
  const commercial = commercialMode(db);
  return {
    commercial,
    items: catalog(
      db,
      id,
      commercial,
      false,
      a ? { id: a.origin.id, ordinal: a.mode === '综合' ? 0 : a.ordinal } : undefined,
    ),
  };
}
function source(db: DatabaseSync, list: StudyItem[], action: Analysis, actionProjectId: string) {
  const item = requireItem(list, action.origin);
  const data = item.payload;
  if (data.kind === 'snapshot' && action.mode === '扫榜' && action.commercial) {
    const selected = data.entries.filter((e) => action.selection.includes(e.rank));
    if (!selected.length || selected.length !== action.selection.length)
      reject('Check selected ranks');
    const text = selected
      .map((e) =>
        [
          e.rank,
          e.title,
          e.author,
          e.genre,
          e.tags,
          e.level,
          e.words,
          e.published,
          e.metric,
          e.value,
          e.intro,
        ].join(' · '),
      )
      .join('\n');
    return { text, hash: digest(text), title: item.title };
  }
  if (data.kind !== 'book' || action.mode === '扫榜' || action.selection.length)
    reject('Invalid source');
  if (action.mode === '综合') {
    const ignored = new Set(
      db
        .prepare(
          `SELECT json_extract(t.payload,'$.origin.id') AS reportId, json_extract(t.payload,'$.index') AS findingIndex
       FROM creative_studies t JOIN creative_studies r ON r.id=json_extract(t.payload,'$.origin.id') AND r.project_id=t.project_id
       WHERE t.project_id=? AND t.kind='trace' AND t.commercial=? AND r.kind='report'
         AND json_extract(r.payload,'$.origin.id')=? AND json_extract(t.payload,'$.decision')='忽略'`,
        )
        .all(actionProjectId, Number(action.commercial), item.id)
        .map((row) => String(row.reportId) + ':' + String(row.findingIndex)),
    );
    const notes = list
      .flatMap((x) => {
        const r = x.payload;
        return r.kind === 'report' &&
          r.origin.id === item.id &&
          r.mode !== '综合' &&
          x.commercial === action.commercial
          ? [{ ...r, findings: r.findings.filter((_, index) => !ignored.has(x.id + ':' + index)) }]
          : [];
      })
      .sort((a, b) => a.ordinal - b.ordinal || a.part - b.part);
    const key = action.sourceAnalysisKey ?? notes[0]?.analysisKey;
    if (!key || !notes.some((note) => note.analysisKey === key)) reject('Missing analysis group');
    const latest = new Map<string, StudyReport>();
    for (const note of notes) {
      if (note.analysisKey !== key) continue;
      const partKey = note.ordinal + '-' + note.part;
      if (!latest.has(partKey)) latest.set(partKey, note);
    }
    const text = Array.from(latest.values())
      .filter((note) => note.findings.length)
      .map(
        (n) =>
          '第' +
          n.ordinal +
          '章 · ' +
          n.findings
            .map(
              (f) =>
                f.angle +
                ' ' +
                f.observation +
                ' ' +
                (f.event ? JSON.stringify(f.event) : '') +
                ' ' +
                f.quote,
            )
            .join(' / '),
      )
      .join('\n');
    return { text, hash: digest(JSON.stringify([key, text])), title: item.title };
  }
  const c = chapter(db, item, action.ordinal);
  return {
    text: c.body,
    hash: c.digest,
    title: item.title + ' · 第' + action.ordinal + '章 · ' + c.title,
  };
}
function analysisKey(a: Analysis) {
  return digest(JSON.stringify(['study.analysis', 3, a.provider, a.commercial, a.focus, a.mode]));
}
function sameSample(r: StudyReport, a: Analysis, hash: string) {
  return (
    r.analysisKey === analysisKey(a) &&
    r.origin.id === a.origin.id &&
    r.digest === hash &&
    r.ordinal === a.ordinal &&
    r.part === a.part &&
    r.mode === a.mode &&
    r.focus === a.focus &&
    r.model === (a.provider?.model ?? '本地统计') &&
    JSON.stringify(r.selection) === JSON.stringify(a.selection)
  );
}
function authorize(action: StudyAction, enabled: boolean) {
  if (
    !enabled &&
    (['fetch', 'watch', 'snapshot', 'benchmark'].includes(action.type) ||
      ('commercial' in action && action.commercial))
  )
    reject('Web mode required');
}
export async function runStudy(
  services: Pick<UtilityProjectServices, 'projectWorkspace' | 'research'>,
  requestId: string,
  raw: StudyInput,
  config: ProviderConfig | null,
  credential: string | null,
): Promise<StudyResponse> {
  const { projectId: id, action } = StudyInputSchema.parse(raw);
  const ws = services.projectWorkspace;
  const read = <T>(fn: (db: DatabaseSync) => T) => ws.readProject(id, fn);
  const write = (fn: (db: DatabaseSync, state: StudyResponse) => void) =>
    ws.writeProject(
      requestId,
      id,
      (db) => {
        const state = context(db, id);
        authorize(action, state.commercial);
        fn(db, state);
        return context(db, id);
      },
      { study: action },
    );
  if (action.type === 'list') return read((db) => context(db, id));
  if (action.type === 'read')
    return read((db) => {
      const state = context(db, id);
      return {
        commercial: state.commercial,
        items: [],
        chapter: chapter(db, requireItem(state.items, action.book), action.ordinal),
      };
    });
  ws.assertActiveProject(id, true);
  read((db) => authorize(action, commercialMode(db)));
  switch (action.type) {
    case 'remove':
      return write((db, s) => {
        const item = requireItem(s.items, action.item);
        if (item.payload.kind === 'report' && item.payload.mode !== '综合')
          invalidateSummaries(db, id, item.payload.origin.id, item.commercial);
        if (item.payload.kind === 'trace' && item.payload.decision === '忽略') {
          const report = requireItem(s.items, item.payload.origin);
          if (report.payload.kind === 'report')
            invalidateSummaries(db, id, report.payload.origin.id, report.commercial);
        }
        removeStudy(db, id, item);
      });
    case 'benchmark':
      return write((db, s) => {
        const snapshot = requireItem(s.items, action.snapshot);
        const book = requireItem(s.items, action.book);
        if (
          snapshot.payload.kind !== 'snapshot' ||
          book.payload.kind !== 'book' ||
          book.payload.own
        )
          reject('Invalid benchmark');
        const entry = snapshot.payload.entries.find((e) => e.rank === action.rank);
        if (!entry) reject('Rank not found');
        const previous = s.items.find(
          (i) =>
            i.payload.kind === 'benchmark' &&
            i.payload.snapshot.id === snapshot.id &&
            i.payload.rank === entry.rank,
        );
        if (previous) reject('Already linked');
        save(db, id, entry.title, true, {
          kind: 'benchmark',
          snapshot: action.snapshot,
          rank: action.rank,
          bookId: book.id,
        });
      });
    case 'trace':
      return write((db, s) => {
        const t = action.trace;
        const report = requireItem(s.items, t.origin);
        if (
          report.payload.kind !== 'report' ||
          report.payload.material ||
          !report.payload.findings[t.index]
        )
          reject('Missing chapter evidence');
        const prev = action.item ? requireItem(s.items, action.item) : undefined;
        const existing = s.items.find(
          (i) =>
            i.payload.kind === 'trace' &&
            i.payload.origin.id === report.id &&
            i.payload.index === t.index,
        );
        if (prev !== existing) reject('Trace changed');
        if (
          (prev?.payload.kind === 'trace' && prev.payload.decision === '忽略') !==
          (t.decision === '忽略')
        )
          invalidateSummaries(db, id, report.payload.origin.id, report.commercial);
        save(db, id, t.thread, report.commercial, t, prev);
      });
    case 'method':
      return write((db, s) => {
        const prev = action.item ? requireItem(s.items, action.item) : undefined;
        const origin = action.method.origin
          ? requireItem(s.items, action.method.origin)
          : undefined;
        if (
          (prev && prev.payload.kind !== 'method') ||
          (origin && origin.payload.kind !== 'report' && origin.payload.kind !== 'snapshot') ||
          ((prev?.commercial || origin?.commercial) && !action.commercial)
        )
          reject('Incompatible method');
        if (action.method.approved && !action.method.stages.length) reject('Select a stage');
        const old = prev?.payload.kind === 'method' ? prev.payload : undefined;
        const history = old?.history?.slice(0, 9) ?? [];
        if (old && prev) {
          const card = { ...old };
          delete card.history;
          history.unshift({ title: prev.title, updatedAt: prev.updatedAt, card });
        }
        if (
          action.method.approved &&
          s.items.some(
            (i) =>
              i.id !== prev?.id &&
              i.payload.kind === 'method' &&
              i.payload.approved &&
              i.title.trim() === action.title.trim() &&
              i.payload.stages.some((stage) => action.method.stages.includes(stage)),
          )
        )
          reject('Duplicate active method');
        save(db, id, action.title, action.commercial, { ...action.method, history }, prev);
      });
    case 'own':
      return write((db, s) =>
        indexBook(
          db,
          id,
          '我的作品 · 已保存稿',
          '本作品快照',
          true,
          manuscript(db, id),
          action.update ? requireItem(s.items, action.update) : undefined,
        ),
      );
    case 'import': {
      const input = await services.research.readStudyText(
        { projectId: id, attachmentId: action.attachmentId },
        true,
      );
      if (!['text/plain', 'text/markdown'].includes(input.mediaType))
        reject('Unsupported attachment');
      const sections = splitBook(
        input.text,
        input.displayName,
        input.mediaType === 'text/markdown',
      );
      return write((db, s) =>
        indexBook(
          db,
          id,
          input.displayName,
          action.attachmentId,
          false,
          sections,
          action.update ? requireItem(s.items, action.update) : undefined,
        ),
      );
    }
    case 'refresh': {
      const due = read((db) => {
        if (!commercialMode(db)) return;
        const row = db
          .prepare(
            "SELECT id,revision,title,updated_at AS updatedAt,payload FROM creative_studies WHERE project_id=? AND commercial=1 AND kind='watch' AND unixepoch(updated_at)+json_extract(payload,'$.interval')*3600<=unixepoch() ORDER BY updated_at,id LIMIT 1",
          )
          .get(id);
        if (row)
          return StudyItemSchema.parse({
            ...row,
            commercial: true,
            payload: JSON.parse(String(row.payload)),
          });
        return;
      });
      if (!due || due.payload.kind !== 'watch')
        return { commercial: read(commercialMode), items: [] };
      const watch = due.payload;
      const board = await fetchBoard(watch.feed).catch(() => null);
      const valid =
        board && new Set(board.entries.map((e) => e.rank)).size === board.entries.length;
      await ws.writeProject(
        requestId,
        id,
        (db) => {
          if (!commercialMode(db)) reject('Subscription inactive');
          // A revoked or edited subscription cannot accept an in-flight result.
          save(db, id, due.title, true, { ...watch, lastFailed: !valid }, due);
          if (
            valid &&
            board &&
            !db
              .prepare(
                "SELECT 1 FROM creative_studies WHERE project_id=? AND kind='snapshot' AND payload=?",
              )
              .get(id, JSON.stringify(board))
          )
            save(
              db,
              id,
              [board.platform, board.channel, board.list, board.date].join(' · '),
              true,
              board,
            );
        },
        { study: action },
      );
      return {
        commercial: true,
        items: [],
        notice: valid ? '已检查公开榜单。' : '榜单暂不可用，已保留历史。',
      };
    }
    case 'watch':
      return write((db, s) => {
        const previous = s.items.find(
          (i) => i.payload.kind === 'watch' && i.payload.feed === action.feed,
        );
        save(
          db,
          id,
          action.feed,
          true,
          { kind: 'watch', interval: action.interval, feed: action.feed },
          previous,
        );
      });
    case 'snapshot':
    case 'fetch': {
      const board = action.type === 'fetch' ? await fetchBoard(action.feed) : action.snapshot;
      if (new Set(board.entries.map((x) => x.rank)).size !== board.entries.length)
        reject('Duplicate rank');
      return write((db, s) => {
        if (
          !s.items.some(
            (x) =>
              x.payload.kind === 'snapshot' && JSON.stringify(x.payload) === JSON.stringify(board),
          )
        )
          save(
            db,
            id,
            [board.platform, board.channel, board.list, board.date].join(' · '),
            true,
            board,
          );
      });
    }
    case 'analyse': {
      if (action.sourceAnalysisKey && action.mode !== '综合') reject('Invalid analysis group');
      const { provider, part, ordinal, commercial, focus, mode } = action;
      if (
        provider
          ? !config ||
            provider.id !== config.id ||
            provider.model !== config.model ||
            provider.updatedAt !== config.updatedAt ||
            config.protocol === 'custom'
          : config !== null
      )
        reject('Model mismatch');
      const state = read((db) => context(db, id, action));
      const data = read((db) => source(db, state.items, action, id));
      const { body, start, more } = sample(data.text, part);
      if (!body.trim()) reject('No material');
      const exists = (s: StudyResponse) =>
        s.items.some(
          (x) =>
            x.commercial === commercial &&
            x.payload.kind === 'report' &&
            sameSample(x.payload, action, data.hash),
        );
      const next = more ? { nextPart: part + 1 } : {};
      if (exists(state))
        return { commercial: state.commercial, items: [], ...next, notice: '已复用相同分析。' };
      let usage: StudyReport['usage'];
      const findings =
        config && provider
          ? await analyseText(
              config,
              credential,
              provider.tokens,
              mode,
              commercial,
              focus,
              body,
              ordinal,
              start,
              (input, output) => {
                usage = { input, output };
              },
            )
          : observe(body, commercial, ordinal, mode, start, !more);
      const result = await ws.writeProject(
        requestId,
        id,
        (db) => {
          const s = context(db, id, action);
          authorize(action, s.commercial);
          if (source(db, s.items, action, id).hash !== data.hash) reject('Source changed');
          if (exists(s)) return { commercial: s.commercial, items: [] };
          if (mode !== '综合' && mode !== '扫榜')
            invalidateSummaries(db, id, action.origin.id, commercial);
          const created = save(db, id, data.title + ' · ' + mode + ' · ' + part, commercial, {
            kind: 'report',
            origin: action.origin,
            ordinal,
            part,
            mode,
            digest: data.hash,
            focus,
            model: config?.model ?? '本地统计',
            findings,
            ...metrics(body),
            usage,
            selection: action.selection,
            sampleStart: start,
            analysisKey: analysisKey(action),
            material: mode === '综合' || mode === '扫榜' ? body : '',
          });
          return { commercial: s.commercial, items: [created] };
        },
        { study: action },
      );
      return { ...result, ...next };
    }
  }
}
