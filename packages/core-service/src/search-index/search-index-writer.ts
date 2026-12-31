import type { DatabaseSync } from 'node:sqlite';

import { parseStringArrayJson, text, type SearchIndexTarget } from './search-index-model.js';

function deleteTarget(connection: DatabaseSync, target: SearchIndexTarget): void {
  const statements = {
    draft: 'DELETE FROM fts_draft_blocks WHERE draft_id = ?',
    version: 'DELETE FROM fts_version_blocks WHERE version_id = ?',
    entity: 'DELETE FROM fts_entities WHERE entity_id = ?',
    research: 'DELETE FROM fts_research_notes WHERE note_id = ?',
  } as const;
  connection.prepare(statements[target.targetType]).run(target.targetId);
}

function draftRows(connection: DatabaseSync, projectId: string, draftId: string) {
  return connection
    .prepare(
      `SELECT draft.id AS draftId, block.logical_block_id AS logicalBlockId,
              chapter.id AS chapterId, chapter.title, block.text AS body
         FROM drafts draft
         JOIN draft_blocks block ON block.draft_id = draft.id
         JOIN chapters chapter ON chapter.id = draft.chapter_id
         JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE draft.id = ? AND volume.project_id = ? AND draft.status = 'active'
          AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL
        ORDER BY block.order_key, block.id`,
    )
    .all(draftId, projectId)
    .map((row, index) => ({
      draftId: text(row.draftId, 'draftId'),
      logicalBlockId: text(row.logicalBlockId, 'logicalBlockId'),
      chapterId: text(row.chapterId, 'chapterId'),
      title: index === 0 ? text(row.title, 'title') : '',
      body: text(row.body, 'body'),
    }));
}

type DraftIndexRow = ReturnType<typeof draftRows>[number];
type IndexedDraftRow = DraftIndexRow & {
  readonly rowid: bigint | number;
  readonly projectId: string;
};

function insertDraftRows(
  connection: DatabaseSync,
  projectId: string,
  rows: readonly DraftIndexRow[],
): void {
  const insert = connection.prepare(
    `INSERT INTO fts_draft_blocks(
       project_id, draft_id, logical_block_id, chapter_id, title, body
     ) VALUES(?, ?, ?, ?, ?, ?)`,
  );
  for (const row of rows) {
    insert.run(projectId, row.draftId, row.logicalBlockId, row.chapterId, row.title, row.body);
  }
}

function indexDraft(connection: DatabaseSync, projectId: string, draftId: string): void {
  insertDraftRows(connection, projectId, draftRows(connection, projectId, draftId));
}

/** One scan of the unindexed FTS target ID per bounded batch. */
export function readIndexedDraftBatch(
  connection: DatabaseSync,
  draftIds: readonly string[],
): ReadonlyMap<string, readonly IndexedDraftRow[]> {
  const grouped = new Map<string, IndexedDraftRow[]>(draftIds.map((id) => [id, []]));
  if (draftIds.length === 0) return grouped;
  const rows = connection
    .prepare(
      `SELECT rowid, project_id AS projectId, draft_id AS draftId,
            logical_block_id AS logicalBlockId, chapter_id AS chapterId, title, body
       FROM fts_draft_blocks WHERE draft_id IN (${draftIds.map(() => '?').join(',')})`,
    )
    .all(...draftIds);
  for (const row of rows) {
    const draftId = text(row.draftId, 'draftId');
    const target = grouped.get(draftId);
    if (!target) throw new Error('SEARCH_INDEX_UNEXPECTED_DRAFT');
    if (typeof row.rowid !== 'bigint' && typeof row.rowid !== 'number')
      throw new Error('SEARCH_INDEX_INVALID_ROWID');
    target.push({
      rowid: row.rowid,
      projectId: text(row.projectId, 'projectId'),
      draftId,
      logicalBlockId: text(row.logicalBlockId, 'logicalBlockId'),
      chapterId: text(row.chapterId, 'chapterId'),
      title: text(row.title, 'title'),
      body: text(row.body, 'body'),
    });
  }
  return grouped;
}

export function indexDraftIncremental(
  connection: DatabaseSync,
  projectId: string,
  target: SearchIndexTarget,
  indexed: readonly IndexedDraftRow[],
): void {
  const desired =
    target.operation === 'delete' ? [] : draftRows(connection, projectId, target.targetId);
  const old = new Map(indexed.map((row) => [row.logicalBlockId, row]));
  if (
    old.size !== indexed.length ||
    indexed.some((row) => row.projectId !== projectId || row.draftId !== target.targetId)
  ) {
    // Duplicate/cross-project derived rows cannot be safely reconciled by logical ID.
    deleteTarget(connection, target);
    insertDraftRows(connection, projectId, desired);
    return;
  }
  const remove = connection.prepare('DELETE FROM fts_draft_blocks WHERE rowid = ?');
  const toInsert: DraftIndexRow[] = [];
  for (const row of desired) {
    const prior = old.get(row.logicalBlockId);
    if (!prior) {
      toInsert.push(row);
      continue;
    }
    old.delete(row.logicalBlockId);
    if (prior.chapterId === row.chapterId && prior.title === row.title && prior.body === row.body)
      continue;
    remove.run(prior.rowid);
    toInsert.push(row);
  }
  for (const row of old.values()) remove.run(row.rowid);
  insertDraftRows(connection, projectId, toInsert);
}

function indexVersion(connection: DatabaseSync, projectId: string, versionId: string): void {
  const rows = connection
    .prepare(
      `SELECT version.id AS versionId, block.logical_block_id AS logicalBlockId,
              chapter.id AS chapterId, chapter.title, block.text AS body
         FROM versions version
         JOIN version_blocks block ON block.version_id = version.id
         JOIN chapters chapter ON chapter.id = version.chapter_id
         JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE version.id = ? AND volume.project_id = ?
          AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL
        ORDER BY block.order_key, block.logical_block_id`,
    )
    .all(versionId, projectId);
  const insert = connection.prepare(
    `INSERT INTO fts_version_blocks(
       project_id, version_id, logical_block_id, chapter_id, title, body
     ) VALUES(?, ?, ?, ?, ?, ?)`,
  );
  for (const [index, row] of rows.entries()) {
    insert.run(
      projectId,
      text(row.versionId, 'versionId'),
      text(row.logicalBlockId, 'logicalBlockId'),
      text(row.chapterId, 'chapterId'),
      index === 0 ? text(row.title, 'title') : '',
      text(row.body, 'body'),
    );
  }
}

function indexEntity(connection: DatabaseSync, projectId: string, entityId: string): void {
  const row = connection
    .prepare(
      `SELECT id, entity_type, status, name, aliases_json, summary
         FROM entities WHERE id = ? AND project_id = ?`,
    )
    .get(entityId, projectId);
  if (!row) return;
  const aliases = parseStringArrayJson(row.aliases_json, 'aliasesJson');
  const facts = connection
    .prepare(
      `SELECT fact_key, value_json, description
         FROM canon_facts
        WHERE entity_id = ? AND project_id = ? AND status = 'current'
        ORDER BY fact_key, id`,
    )
    .all(entityId, projectId)
    .map(
      (fact) =>
        `${text(fact.fact_key, 'factKey')} ${text(fact.value_json, 'factValue')} ${text(
          fact.description,
          'factDescription',
        )}`,
    )
    .join('\n');
  connection
    .prepare(
      `INSERT INTO fts_entities(
         project_id, entity_id, entity_type, status, name, aliases, summary, facts
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      projectId,
      text(row.id, 'entityId'),
      text(row.entity_type, 'entityType'),
      text(row.status, 'entityStatus'),
      text(row.name, 'entityName'),
      aliases.join('\n'),
      text(row.summary, 'entitySummary'),
      facts,
    );
}

function indexResearch(connection: DatabaseSync, projectId: string, noteId: string): void {
  const row = connection
    .prepare(
      `SELECT id, status, title, body, tags_json AS tagsJson, source_type AS sourceType,
              source_label AS sourceLabel, source_uri AS sourceUri
         FROM research_notes WHERE id = ? AND project_id = ?`,
    )
    .get(noteId, projectId);
  if (!row) return;
  connection
    .prepare(
      `INSERT INTO fts_research_notes(
         project_id, note_id, status, title, body, tags, source_type, source_label, source_uri
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      projectId,
      text(row.id, 'researchNoteId'),
      text(row.status, 'researchStatus'),
      text(row.title, 'researchTitle'),
      text(row.body, 'researchBody'),
      parseStringArrayJson(row.tagsJson, 'researchTags').join(' '),
      row.sourceType === null ? '' : text(row.sourceType, 'researchSourceType'),
      row.sourceLabel === null ? '' : text(row.sourceLabel, 'researchSourceLabel'),
      row.sourceUri === null ? '' : text(row.sourceUri, 'researchSourceUri'),
    );
}

export function indexTarget(
  connection: DatabaseSync,
  projectId: string,
  target: SearchIndexTarget,
  mode: 'incremental' | 'rebuild' = 'incremental',
): void {
  // A rebuild clears all four FTS tables once and visits each primary key once.
  // Deleting by an unindexed ID for every row would rescan the growing index.
  if (mode === 'incremental' || target.operation === 'delete') deleteTarget(connection, target);
  if (target.operation === 'delete') return;
  if (target.targetType === 'draft') {
    indexDraft(connection, projectId, target.targetId);
  } else if (target.targetType === 'version') {
    indexVersion(connection, projectId, target.targetId);
  } else if (target.targetType === 'entity') {
    indexEntity(connection, projectId, target.targetId);
  } else {
    indexResearch(connection, projectId, target.targetId);
  }
}
