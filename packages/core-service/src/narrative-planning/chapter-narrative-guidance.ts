import type { DatabaseSync } from 'node:sqlite';

import { sqliteResult } from '../database/sqlite-result.js';
import { chapterPosition } from '../continuity-validation.js';
import { compareChapterPosition } from '@worldforge/domain';

type Position = readonly [number, number];

interface LinkedChapter {
  readonly chapterId: string;
  readonly role: string;
}

interface RelatedForeshadowing {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly status: string;
}

function chapterLinks(
  connection: DatabaseSync,
  projectId: string,
  foreshadowingId: string,
): LinkedChapter[] {
  return sqliteResult<LinkedChapter[]>(
    connection
      .prepare(
        `SELECT link.chapter_id AS chapterId, link.role
          FROM foreshadowing_chapters link
          JOIN chapters chapter ON chapter.id = link.chapter_id
          JOIN volumes volume ON volume.id = chapter.volume_id
         WHERE link.project_id = ? AND link.foreshadowing_id = ?
           AND volume.project_id = link.project_id
           AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL
         ORDER BY volume.order_key, chapter.order_key, link.role`,
      )
      .all(projectId, foreshadowingId),
  );
}

function relationRows(
  connection: DatabaseSync,
  projectId: string,
  foreshadowingId: string,
): RelatedForeshadowing[] {
  return sqliteResult<RelatedForeshadowing[]>(
    connection
      .prepare(
        `SELECT target.id, target.title, target.status, relation.relation_kind AS kind
           FROM foreshadowing_relations relation
           JOIN foreshadowings target
             ON target.project_id = relation.project_id
            AND target.id = CASE WHEN relation.source_foreshadowing_id = ?
                              THEN relation.target_foreshadowing_id
                              ELSE relation.source_foreshadowing_id END
          WHERE relation.project_id = ? AND
            (relation.source_foreshadowing_id = ? OR
              (relation.target_foreshadowing_id = ? AND
                relation.relation_kind = 'mutually_exclusive'))
          ORDER BY relation.relation_kind, target.id
          LIMIT 101`,
      )
      .all(foreshadowingId, projectId, foreshadowingId, foreshadowingId),
  );
}

function atOrBefore(
  connection: DatabaseSync,
  projectId: string,
  chapterId: string,
  reference: Position,
): boolean {
  const row = connection
    .prepare(
      `SELECT volume.order_key AS volumeOrder, chapter.order_key AS chapterOrder
         FROM chapters chapter JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE chapter.id = ? AND volume.project_id = ?
          AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL`,
    )
    .get(chapterId, projectId);
  return (
    row !== undefined &&
    compareChapterPosition([Number(row.volumeOrder), Number(row.chapterOrder)], reference) <= 0
  );
}

/**
 * Author plans and their linked chapters are evidence, not automatically fulfilled
 * reader-visible facts. Keep prerequisite and alternative information beside the
 * source foreshadowing in the existing generation context.
 */
export function readForeshadowingGuidance(
  connection: DatabaseSync,
  projectId: string,
  chapterId: string,
  id: string,
  revealFromChapterId: string | null,
  revealByChapterId: string | null,
) {
  const target = chapterPosition(connection, projectId, chapterId);
  const links = chapterLinks(connection, projectId, id).map((link) => ({
    ...link,
    temporalStatus: atOrBefore(connection, projectId, link.chapterId, target)
      ? 'current'
      : 'upcoming',
  }));
  const relatedRows = relationRows(connection, projectId, id);
  const relations = relatedRows.slice(0, 100).map((relation) => {
    const revealEvidence = chapterLinks(connection, projectId, relation.id)
      .filter((link) => link.role === 'reveal')
      .map((link) => link.chapterId);
    const confirmedBeforeTarget =
      relation.status === 'revealed' &&
      revealEvidence.some((chapter) => atOrBefore(connection, projectId, chapter, target));
    return {
      id: relation.id,
      title: relation.title,
      kind: relation.kind,
      confirmedBeforeTarget,
      revealEvidence,
    };
  });
  const warnings: string[] = [];
  if (revealFromChapterId && !atOrBefore(connection, projectId, revealFromChapterId, target)) {
    warnings.push('当前章节早于计划揭示窗口，不应提前兑现秘密。');
  }
  const hasReveal = links.some(
    (link) => link.role === 'reveal' && link.temporalStatus === 'current',
  );
  if (
    !hasReveal &&
    revealByChapterId &&
    compareChapterPosition(chapterPosition(connection, projectId, revealByChapterId), target) < 0
  ) {
    warnings.push('已超过计划揭示截止章节，核对是否需要回收或由作者调整计划。');
  }
  if (
    relations.some(
      (relation) =>
        ['depends_on', 'blocks'].includes(relation.kind) && !relation.confirmedBeforeTarget,
    )
  ) {
    warnings.push('存在尚无当前时点兑现证据的前置伏笔；确认前不得写成已兑现。');
  }
  if (relations.some((relation) => relation.kind === 'mutually_exclusive')) {
    warnings.push('互斥伏笔属于备选路线，不得将不同路线同时写成已发生事实。');
  }
  return {
    linkedChapterPlan: links,
    relationPlan: relations,
    relationsTruncated: relatedRows.length > relations.length,
    warnings,
  };
}

interface TimelineGuidanceRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly chapterId: string;
  readonly startValue: string;
  readonly endValue: string | null;
  readonly precision: string;
  readonly locationId: string | null;
}

interface TimelineRelationRow {
  readonly id: string;
  readonly title: string;
  readonly chapterId: string | null;
  readonly status: string;
}

export function readChapterTimelineGuidance(
  connection: DatabaseSync,
  projectId: string,
  chapterId: string,
) {
  const rows = sqliteResult<TimelineGuidanceRow[]>(
    connection
      .prepare(
        `SELECT id, title, description, chapter_id AS chapterId, start_value AS startValue,
                end_value AS endValue, precision, location_id AS locationId
           FROM timeline_events
          WHERE project_id = ? AND chapter_id = ? AND status = 'active'
          ORDER BY start_value, id LIMIT 50`,
      )
      .all(projectId, chapterId),
  );
  const target = chapterPosition(connection, projectId, chapterId);
  const relationQuery = connection.prepare(
    `SELECT event.id, event.title, event.chapter_id AS chapterId, event.status
       FROM timeline_event_dependencies link
       JOIN timeline_events event ON event.project_id = link.project_id
         AND event.id = CASE WHEN ? = 'prerequisite' THEN link.dependency_event_id
                             ELSE link.event_id END
      WHERE link.project_id = ? AND
        CASE WHEN ? = 'prerequisite' THEN link.event_id ELSE link.dependency_event_id END = ?
      ORDER BY event.id LIMIT 50`,
  );
  return rows.map((row) => {
    const related = (kind: 'prerequisite' | 'consequence') =>
      sqliteResult<TimelineRelationRow[]>(relationQuery.all(kind, projectId, kind, row.id)).map(
        (relation) => ({
          ...relation,
          temporalStatus:
            relation.status !== 'active' || relation.chapterId === null
              ? 'unconfirmed'
              : atOrBefore(connection, projectId, relation.chapterId, target)
                ? 'current'
                : 'upcoming',
        }),
      );
    return {
      ...row,
      prerequisites: related('prerequisite'),
      consequences: related('consequence'),
    };
  });
}
