import type { DatabaseSync } from 'node:sqlite';

import {
  ForeshadowingSaveInputSchema,
  ForeshadowingTransitionInputSchema,
  type ForeshadowingSaveInput,
  type ForeshadowingStatus,
  type ForeshadowingTransitionInput,
  type NarrativePlanningCatalog,
} from '@worldforge/contracts';

import type { DatabaseClock } from '../database/index.js';
import type { ProjectWorkspaceService } from '../project-workspace.js';
import {
  readNarrativePlanningCatalog,
  unresolvedForeshadowingRelations,
} from './narrative-planning-catalog.js';
import {
  assertForeshadowing,
  assertChapter,
  assertProject,
  authorOnly,
  isActivatedForeshadowing,
  narrativeText,
  validateRevealWindow,
  NarrativePlanningServiceError,
} from './narrative-planning-model.js';
import { sqliteResult } from '../database/sqlite-result.js';

function assertForeshadowingTargets(
  connection: DatabaseSync,
  projectId: string,
  sourceId: string,
  input: ForeshadowingSaveInput,
): void {
  const source = connection
    .prepare('SELECT status FROM foreshadowings WHERE id = ? AND project_id = ?')
    .get(sourceId, projectId) as { readonly status: string } | undefined;
  for (const link of input.chapterLinks) assertChapter(connection, projectId, link.chapterId);
  for (const relation of input.relations) {
    if (relation.targetForeshadowingId === sourceId) {
      throw new NarrativePlanningServiceError(
        'NARRATIVE_INVALID',
        'Foreshadowing cannot relate to itself.',
      );
    }
    const target = assertForeshadowing(connection, projectId, relation.targetForeshadowingId);
    if (
      relation.kind === 'mutually_exclusive' &&
      source &&
      isActivatedForeshadowing(source.status) &&
      isActivatedForeshadowing(target.status)
    ) {
      throw new NarrativePlanningServiceError(
        'NARRATIVE_CONFLICT',
        `Mutually exclusive foreshadowing is already active: ${target.title}.`,
      );
    }
  }
}

function assertForeshadowingDependencyGraph(
  connection: DatabaseSync,
  projectId: string,
  sourceId: string,
  input: ForeshadowingSaveInput,
): void {
  const rows = sqliteResult<
    {
      readonly sourceId: string;
      readonly targetId: string;
    }[]
  >(
    connection
      .prepare(
        `SELECT source_foreshadowing_id AS sourceId, target_foreshadowing_id AS targetId
         FROM foreshadowing_relations
        WHERE project_id = ? AND relation_kind = 'depends_on'
          AND source_foreshadowing_id <> ?`,
      )
      .all(projectId, sourceId),
  );
  const graph = new Map<string, string[]>();
  for (const row of rows) {
    graph.set(row.sourceId, [...(graph.get(row.sourceId) ?? []), row.targetId]);
  }
  graph.set(
    sourceId,
    input.relations
      .filter((relation) => relation.kind === 'depends_on')
      .map((relation) => relation.targetForeshadowingId),
  );
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) {
      throw new NarrativePlanningServiceError(
        'NARRATIVE_CONFLICT',
        'Foreshadowing dependency cycle detected.',
      );
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of graph.get(id) ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  visit(sourceId);
}

function assertNoMutualExclusionConflict(
  connection: DatabaseSync,
  projectId: string,
  foreshadowingId: string,
  nextStatus: string,
): void {
  if (!isActivatedForeshadowing(nextStatus)) return;
  const conflict = connection
    .prepare(
      `SELECT other.title, other.status
         FROM foreshadowing_relations r
         JOIN foreshadowings other
           ON other.project_id = r.project_id
          AND other.id = CASE
            WHEN r.source_foreshadowing_id = ? THEN r.target_foreshadowing_id
            ELSE r.source_foreshadowing_id
          END
        WHERE r.project_id = ? AND r.relation_kind = 'mutually_exclusive'
          AND (r.source_foreshadowing_id = ? OR r.target_foreshadowing_id = ?)
          AND other.status IN ('planted', 'reinforced', 'partially_revealed', 'revealed')
        LIMIT 1`,
    )
    .get(foreshadowingId, projectId, foreshadowingId, foreshadowingId) as
    { readonly title: string; readonly status: string } | undefined;
  if (conflict) {
    throw new NarrativePlanningServiceError(
      'NARRATIVE_CONFLICT',
      `Mutually exclusive foreshadowing is already active: ${narrativeText(conflict.title)}.`,
    );
  }
}

const transitions: Readonly<Record<ForeshadowingStatus, readonly ForeshadowingStatus[]>> = {
  planned: ['planted', 'cancelled'],
  planted: ['reinforced', 'partially_revealed', 'revealed', 'cancelled'],
  reinforced: ['partially_revealed', 'revealed', 'cancelled'],
  partially_revealed: ['reinforced', 'revealed', 'cancelled'],
  revealed: [],
  cancelled: [],
};

function assertTransition(current: ForeshadowingStatus, next: ForeshadowingStatus): void {
  if (!transitions[current].includes(next)) {
    throw new NarrativePlanningServiceError(
      'NARRATIVE_CONFLICT',
      `Illegal foreshadowing transition: ${current} -> ${next}.`,
    );
  }
}

export function applyForeshadowingSaveInTransaction(
  connection: DatabaseSync,
  valid: ForeshadowingSaveInput,
  now: string,
  idFactory: () => string,
): string {
  assertProject(connection, valid.projectId);
  if (valid.evidenceChange) {
    const id = valid.foreshadowingId;
    if (!id)
      throw new NarrativePlanningServiceError(
        'NARRATIVE_INVALID',
        'Evidence requires an existing link.',
      );
    authorOnly(valid.authority);
    assertForeshadowing(connection, valid.projectId, id);
    const { chapterId, role, expected, next } = valid.evidenceChange;
    assertChapter(connection, valid.projectId, chapterId);
    if (
      next &&
      !connection
        .prepare(
          `SELECT 1 FROM chapters c JOIN versions v ON v.chapter_id=c.id AND v.id=c.final_version_id
      JOIN version_blocks b ON b.version_id=v.id WHERE c.id=? AND v.id=? AND b.logical_block_id=? AND b.content_hash=? AND length(trim(b.text))>0`,
        )
        .get(chapterId, next.versionId, next.blockId, next.contentHash)
    ) {
      throw new NarrativePlanningServiceError(
        'NARRATIVE_CONFLICT',
        'Evidence must match the current final paragraph.',
      );
    }
    const changed = connection
      .prepare(
        `UPDATE foreshadowing_chapters SET evidence_version_id=?, evidence_block_id=?, evidence_hash=?
      WHERE project_id=? AND foreshadowing_id=? AND chapter_id=? AND role=? AND evidence_version_id IS ? AND evidence_block_id IS ? AND evidence_hash IS ?`,
      )
      .run(
        next?.versionId ?? null,
        next?.blockId ?? null,
        next?.contentHash ?? null,
        valid.projectId,
        id,
        chapterId,
        role,
        expected?.versionId ?? null,
        expected?.blockId ?? null,
        expected?.contentHash ?? null,
      );
    if (Number(changed.changes) !== 1)
      throw new NarrativePlanningServiceError('NARRATIVE_CONFLICT', 'Evidence link has changed.');
    connection.prepare('UPDATE foreshadowings SET updated_at=? WHERE id=?').run(now, id);
    return id;
  }
  validateRevealWindow(
    connection,
    valid.projectId,
    valid.revealFromChapterId,
    valid.revealByChapterId,
  );
  const id = valid.foreshadowingId ?? idFactory();
  if (valid.foreshadowingId) assertForeshadowing(connection, valid.projectId, id);
  assertForeshadowingTargets(connection, valid.projectId, id, valid);
  assertForeshadowingDependencyGraph(connection, valid.projectId, id, valid);
  if (valid.foreshadowingId) {
    connection
      .prepare(
        `UPDATE foreshadowings
            SET title = ?, description = ?, reveal_from_chapter_id = ?,
                reveal_by_chapter_id = ?, updated_at = ?
          WHERE id = ? AND project_id = ?`,
      )
      .run(
        valid.title.trim(),
        valid.description.trim(),
        valid.revealFromChapterId,
        valid.revealByChapterId,
        now,
        id,
        valid.projectId,
      );
  } else {
    connection
      .prepare(
        `INSERT INTO foreshadowings(
           id, project_id, title, description, status,
           reveal_from_chapter_id, reveal_by_chapter_id, created_at, updated_at
         ) VALUES(?, ?, ?, ?, 'planned', ?, ?, ?, ?)`,
      )
      .run(
        id,
        valid.projectId,
        valid.title.trim(),
        valid.description.trim(),
        valid.revealFromChapterId,
        valid.revealByChapterId,
        now,
        now,
      );
  }
  const previous = connection
    .prepare(
      'SELECT chapter_id,role,evidence_version_id,evidence_block_id,evidence_hash FROM foreshadowing_chapters WHERE foreshadowing_id = ? AND evidence_version_id IS NOT NULL',
    )
    .all(id);
  const anchors = new Map(
    previous.map((row) => [String(row.chapter_id) + ':' + String(row.role), row]),
  );
  connection.prepare('DELETE FROM foreshadowing_chapters WHERE foreshadowing_id = ?').run(id);
  connection
    .prepare('DELETE FROM foreshadowing_relations WHERE source_foreshadowing_id = ?')
    .run(id);
  const insertChapter = connection.prepare(
    `INSERT INTO foreshadowing_chapters(
       project_id, foreshadowing_id, chapter_id, role, created_at, evidence_version_id,evidence_block_id,evidence_hash
     ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const link of valid.chapterLinks) {
    const anchor = anchors.get(link.chapterId + ':' + link.role);
    insertChapter.run(
      valid.projectId,
      id,
      link.chapterId,
      link.role,
      now,
      anchor?.evidence_version_id ?? null,
      anchor?.evidence_block_id ?? null,
      anchor?.evidence_hash ?? null,
    );
  }
  const insertRelation = connection.prepare(
    `INSERT INTO foreshadowing_relations(
       project_id, source_foreshadowing_id, target_foreshadowing_id,
       relation_kind, created_at
     ) VALUES(?, ?, ?, ?, ?)`,
  );
  for (const relation of valid.relations) {
    insertRelation.run(valid.projectId, id, relation.targetForeshadowingId, relation.kind, now);
  }
  return id;
}

export class ForeshadowingOperations {
  readonly #workspace: ProjectWorkspaceService;
  readonly #clock: DatabaseClock;
  readonly #idFactory: () => string;

  constructor(workspace: ProjectWorkspaceService, clock: DatabaseClock, idFactory: () => string) {
    this.#workspace = workspace;
    this.#clock = clock;
    this.#idFactory = idFactory;
  }

  save(requestId: string, input: ForeshadowingSaveInput): Promise<NarrativePlanningCatalog> {
    const valid = ForeshadowingSaveInputSchema.parse(input);
    authorOnly(valid.authority);
    return this.#workspace.writeProject(requestId, valid.projectId, (connection) => {
      applyForeshadowingSaveInTransaction(
        connection,
        valid,
        this.#clock.now().toISOString(),
        this.#idFactory,
      );
      return readNarrativePlanningCatalog(connection, {
        projectId: valid.projectId,
        query: '',
        includeResolved: true,
        referenceChapterId: null,
      });
    });
  }

  transition(
    requestId: string,
    input: ForeshadowingTransitionInput,
  ): Promise<NarrativePlanningCatalog> {
    const valid = ForeshadowingTransitionInputSchema.parse(input);
    authorOnly(valid.authority);
    return this.#workspace.writeProject(requestId, valid.projectId, (connection) => {
      applyForeshadowingTransition(connection, valid, this.#clock.now().toISOString());
      return readNarrativePlanningCatalog(connection, {
        projectId: valid.projectId,
        query: '',
        includeResolved: true,
        referenceChapterId: null,
      });
    });
  }
}

export function applyForeshadowingTransition(
  connection: DatabaseSync,
  valid: ForeshadowingTransitionInput,
  now: string,
): void {
  const current = assertForeshadowing(connection, valid.projectId, valid.foreshadowingId);
  assertTransition(current.status as ForeshadowingStatus, valid.status);
  assertNoMutualExclusionConflict(connection, valid.projectId, valid.foreshadowingId, valid.status);
  if (valid.status === 'revealed') {
    const unresolved = unresolvedForeshadowingRelations(
      connection,
      valid.projectId,
      valid.foreshadowingId,
    );
    if (unresolved.length > 0) {
      throw new NarrativePlanningServiceError(
        'NARRATIVE_CONFLICT',
        'Foreshadowing cannot be revealed while dependencies remain unresolved.',
      );
    }
  }
  connection
    .prepare(
      `UPDATE foreshadowings SET status = ?, updated_at = ?
        WHERE id = ? AND project_id = ?`,
    )
    .run(valid.status, now, valid.foreshadowingId, valid.projectId);
}
