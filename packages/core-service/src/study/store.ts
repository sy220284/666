import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  StudyItemSchema,
  StudyChapterSchema,
  type StudyItem,
  type StudyMethod,
} from '@worldforge/contracts';
import { sqliteResult } from '../database/sqlite-result.js';
import { ResearchServiceError } from '../research-service.js';
import { digest } from './analysis.js';

export type Ref = Pick<StudyItem, 'id' | 'revision'>;
type Row = Omit<StudyItem, 'commercial' | 'payload'> & {
  commercial: number | bigint;
  payload: string;
};
export function reject(reason: string): never {
  throw new ResearchServiceError('RESEARCH_INVALID', reason);
}
export function catalog(
  db: DatabaseSync,
  projectId: string,
  commercial: boolean,
  methods = false,
  scope?: { id: string; ordinal: number },
) {
  const rows = sqliteResult<Row[]>(
    db
      .prepare(
        `SELECT id, revision, title, commercial, updated_at AS updatedAt, payload
 FROM creative_studies WHERE project_id=? AND (commercial=0 OR ?=1) AND (?=0 OR kind='method')
 ${scope ? "AND (id=? OR (kind='report' AND json_extract(payload,'$.origin.id')=? AND (json_extract(payload,'$.ordinal')=? OR ?=0)))" : ''}
 ORDER BY updated_at DESC,id`,
      )
      .all(
        projectId,
        Number(commercial),
        Number(methods),
        ...(scope ? [scope.id, scope.id, scope.ordinal, scope.ordinal] : []),
      ),
  );
  return rows.map((row) =>
    StudyItemSchema.parse({
      ...row,
      commercial: Boolean(row.commercial),
      payload: JSON.parse(row.payload),
    }),
  );
}
export function requireItem(items: StudyItem[], ref: Ref) {
  const item = items.find((x) => x.id === ref.id && x.revision === ref.revision);
  if (!item) throw new ResearchServiceError('RESEARCH_CONFLICT', 'Study changed or missing');
  return item;
}
export function save(
  db: DatabaseSync,
  projectId: string,
  title: string,
  commercial: boolean,
  payload: StudyItem['payload'],
  previous?: Ref,
) {
  const item = StudyItemSchema.parse({
    id: previous?.id ?? randomUUID(),
    title: title.slice(0, 240),
    commercial,
    payload,
    revision: randomUUID(),
    updatedAt: new Date().toISOString(),
  });
  const args = [
    item.title,
    Number(commercial),
    JSON.stringify(item.payload),
    item.revision,
    item.updatedAt,
    item.id,
    projectId,
    payload.kind,
  ] as const;
  const result = previous
    ? db
        .prepare(
          'UPDATE creative_studies SET title=?, commercial=?,payload=?,revision=?,updated_at=? WHERE id=? AND project_id=? AND kind=? AND revision=?',
        )
        .run(...args, previous.revision)
    : db
        .prepare(
          'INSERT INTO creative_studies(title,commercial,payload,revision,updated_at,id,project_id,kind) VALUES(?,?,?,?,?,?,?,?)',
        )
        .run(...args);
  if (Number(result.changes) !== 1)
    throw new ResearchServiceError('RESEARCH_CONFLICT', 'Concurrent edit');
  return item;
}
export function chapter(db: DatabaseSync, book: StudyItem, ordinal: number) {
  if (book.payload.kind !== 'book') reject('Not a book');
  const row = db
    .prepare('SELECT title,body,digest FROM study_chapters WHERE book_id=? AND ordinal=?')
    .get(book.id, ordinal);
  const result = StudyChapterSchema.parse({ ...row, ordinal });
  if (digest(result.body) !== result.digest) reject('Invalid chapter hash');
  return result;
}
export function stageMethods(
  db: DatabaseSync,
  projectId: string,
  commercial: boolean,
  reviewOnly: boolean,
  task: string,
) {
  if (!['skeleton', 'chapter', 'validate'].includes(task)) return [];
  const methods = catalog(db, projectId, commercial, true);
  return methods.flatMap((item) => {
    const m = item.payload;
    if (
      m.kind !== 'method' ||
      !m.approved ||
      !m.stages.some((stage) => stage === task) ||
      (item.commercial && reviewOnly && task !== 'validate')
    )
      return [];
    return [{ id: item.id, title: item.title, content: methodGuide(m) }];
  });
}
export function methodGuide(m: StudyMethod) {
  return [
    '作者审核的写作方法，仅作参考，不作为故事事实或强制规则。',
    m.mechanism,
    m.genre,
    m.conditions,
    m.steps,
    m.risks && '注意避免' + m.risks,
    m.variants,
  ]
    .filter(Boolean)
    .join('\n');
}
