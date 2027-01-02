import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { StudyItem } from '@worldforge/contracts';
import { parseMarkdown, parseTxt } from '../import-export/chapter-parser.js';
import { sqliteResult } from '../database/sqlite-result.js';
import { digest } from './analysis.js';
import { reject, save } from './store.js';

interface Section {
  title: string;
  body: string;
}
export function splitBook(text: string, title: string, markdown: boolean) {
  const normalized = text.replace(/\r\n?/gu, '\n');
  const raw = markdown
    ? parseMarkdown(normalized, title, randomUUID)
    : parseTxt(
        normalized.replace(
          /^[ \t]*(第[〇零一二三四五六七八九十百千万两\d]+[章节回卷部][^\n]{0,80}|序章|楔子|尾声|番外[^\n]{0,60})[ \t]*$/gmu,
          '=== $1 ===',
        ),
        title,
        randomUUID,
      );
  return raw
    .map((c) => ({ title: c.title, body: c.blocks.map((b) => b.text).join('\n\n') }))
    .filter((c) => c.body.trim());
}
export function manuscript(db: DatabaseSync, id: string) {
  const rows = sqliteResult<{ id: string; title: string; text: string }[]>(
    db
      .prepare(
        "SELECT c.id,c.title,b.text FROM chapters c JOIN volumes v ON v.id=c.volume_id JOIN drafts d ON d.id=c.active_draft_id AND d.status='active' JOIN draft_blocks b ON b.draft_id=d.id WHERE v.project_id=? AND c.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY v.order_key,v.id,c.order_key,c.id,b.order_key,b.id",
      )
      .all(id),
  );
  const chapters = new Map<string, { title: string; blocks: string[] }>();
  for (const row of rows) {
    const c = chapters.get(row.id) ?? { title: row.title, blocks: [] };
    c.blocks.push(row.text);
    chapters.set(row.id, c);
  }
  return Array.from(chapters.values(), (c) => ({
    title: c.title,
    body: c.blocks.join('\n\n'),
  })).filter((c) => c.body.trim());
}
export function invalidateSummaries(
  db: DatabaseSync,
  projectId: string,
  origin: string,
  commercial: boolean,
) {
  const stale = sqliteResult<{ id: string; revision: string }[]>(
    db
      .prepare(
        "SELECT id, revision FROM creative_studies WHERE project_id=? AND commercial=? AND kind='report' AND json_extract(payload,'$.origin.id')=? AND json_extract(payload,'$.mode')='综合'",
      )
      .all(projectId, Number(commercial), origin),
  );
  for (const entry of stale) removeStudy(db, projectId, entry);
}
export function removeStudy(
  db: DatabaseSync,
  id: string,
  root: Pick<StudyItem, 'id' | 'revision'>,
) {
  db.prepare(
    "DELETE FROM creative_studies WHERE project_id=? AND kind='trace' AND (json_extract(payload,'$.origin.id')=? OR json_extract(payload,'$.origin.id') IN (SELECT id FROM creative_studies WHERE project_id=? AND kind='report' AND json_extract(payload,'$.origin.id')=?))",
  ).run(id, root.id, id, root.id);
  db.prepare(
    "DELETE FROM creative_studies WHERE project_id=? AND kind='benchmark' AND (json_extract(payload,'$.bookId')=? OR json_extract(payload,'$.snapshot.id')=?)",
  ).run(id, root.id, root.id);
  // Invalidate all derived reports, including hidden commercial ones. Keep author cards as inactive drafts.
  db.prepare(
    "UPDATE creative_studies SET payload=json_set(payload,'$.approved',json('false'),'$.origin',NULL),revision=?,updated_at=? WHERE project_id=? AND kind='method' AND (json_extract(payload,'$.origin.id')=? OR json_extract(payload,'$.origin.id') IN (SELECT id FROM creative_studies WHERE project_id=? AND kind='report' AND json_extract(payload,'$.origin.id')=?))",
  ).run(randomUUID(), new Date().toISOString(), id, root.id, id, root.id);
  db.prepare(
    "DELETE FROM creative_studies WHERE project_id=? AND kind='report' AND json_extract(payload,'$.origin.id')=?",
  ).run(id, root.id);
  db.prepare('DELETE FROM creative_studies WHERE project_id=? AND id=? AND revision=?').run(
    id,
    root.id,
    root.revision,
  );
}
export function indexBook(
  db: DatabaseSync,
  id: string,
  title: string,
  source: string,
  own: boolean,
  sections: Section[],
  previous?: StudyItem,
) {
  if (!sections.length || sections.some((c) => !c.body.trim() || c.body.length > 500000))
    reject('Empty book or oversized chapter');
  const indexed = sections.map((c) => ({ ...c, digest: digest(c.body) }));
  const hash = digest(JSON.stringify(indexed.map((c) => [c.title, c.digest])));
  if (previous) {
    if (previous.payload.kind !== 'book' || previous.payload.own !== own)
      reject('Incompatible source');
    if (previous.payload.digest === hash) return previous;
  }
  const book = save(
    db,
    id,
    title,
    false,
    { kind: 'book', own, count: indexed.length, source: source.slice(0, 240), digest: hash },
    previous,
  );
  const old = sqliteResult<{ title: string; digest: string }[]>(
    db
      .prepare('SELECT title,digest FROM study_chapters WHERE book_id=? ORDER BY ordinal')
      .all(book.id),
  );
  const put = db.prepare(
    'INSERT OR REPLACE INTO study_chapters(book_id,ordinal,title,body,digest) VALUES(?,?,?,?,?)',
  );
  db.prepare('DELETE FROM study_chapters WHERE book_id=? AND ordinal>?').run(
    book.id,
    indexed.length,
  );
  indexed.forEach((c, i) => {
    if (c.digest !== old[i]?.digest || c.title !== old[i]?.title)
      put.run(book.id, i + 1, c.title, c.body, c.digest);
  });
  if (previous) {
    const rows = sqliteResult<{ id: string; revision: string; payload: string }[]>(
      db
        .prepare(
          "SELECT id,revision,payload FROM creative_studies WHERE project_id=? AND kind='report' AND json_extract(payload,'$.origin.id')=?",
        )
        .all(id, book.id),
    );
    for (const row of rows) {
      const r = JSON.parse(row.payload) as { ordinal: number; mode: string; digest: string };
      if (
        r.mode === '综合' ||
        indexed[r.ordinal - 1]?.digest !== r.digest ||
        old[r.ordinal - 1]?.title !== indexed[r.ordinal - 1]?.title
      ) {
        removeStudy(db, id, row);
      } else
        db.prepare(
          "UPDATE creative_studies SET payload=json_set(payload,'$.origin.revision',?) WHERE id=?",
        ).run(book.revision, row.id);
    }
  }
  return book;
}
