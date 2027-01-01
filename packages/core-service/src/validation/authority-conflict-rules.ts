import type { DatabaseSync } from 'node:sqlite';

import {
  compareChapterPosition,
  dependencyDefinitelyOutOfOrder,
  eventTimeRange,
  findDependencyCycle,
} from '@worldforge/domain';

import type { RuleIssue } from './validation-rule-model.js';
import type { VersionRow } from './validation-model.js';
import { sqliteResult } from '../database/sqlite-result.js';

interface TimelineFactRow {
  readonly id: string;
  readonly title: string;
  readonly startValue: string;
  readonly endValue: string | null;
  readonly precision: 'exact' | 'day' | 'month' | 'year' | 'approximate' | 'unknown';
}

type ChapterPosition = readonly [number, number];

export function authorityConflictRules(database: DatabaseSync, version: VersionRow): RuleIssue[] {
  const positions = chapterPositions(database, version.projectId);
  const issues: RuleIssue[] = [];
  issues.push(...timelineConflictRules(database, version));
  issues.push(...foreshadowingConflictRules(database, version, positions));
  return issues;
}

function issue(
  version: VersionRow,
  input: {
    readonly type: string;
    readonly severity: RuleIssue['severity'];
    readonly rationale: string;
    readonly suggestion: string;
    readonly currentEvidenceIds: readonly string[];
    readonly conflictEvidenceIds: readonly string[];
    readonly entityIds?: readonly string[];
  },
): RuleIssue {
  return {
    issueType: input.type,
    severity: input.severity,
    rationale: input.rationale,
    suggestion: input.suggestion,
    logicalBlockId: null,
    expectedBlockHash: null,
    textQuote: null,
    rangeHint: null,
    evidenceIds: unique([...input.currentEvidenceIds, ...input.conflictEvidenceIds]),
    currentEvidenceIds: unique(input.currentEvidenceIds),
    conflictEvidenceIds: unique(input.conflictEvidenceIds),
    ...(input.entityIds ? { entityIds: input.entityIds } : {}),
    ruleId: input.type,
  };
}

function chapterPositions(database: DatabaseSync, projectId: string): Map<string, ChapterPosition> {
  const rows = sqliteResult<
    Array<{
      readonly id: string;
      readonly volumeOrder: number | bigint;
      readonly chapterOrder: number | bigint;
    }>
  >(
    database
      .prepare(
        `SELECT chapter.id, volume.order_key AS volumeOrder, chapter.order_key AS chapterOrder
         FROM chapters chapter
         JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE volume.project_id = ? AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL`,
      )
      .all(projectId),
  );
  return new Map(
    rows.map((row) => [row.id, [Number(row.volumeOrder), Number(row.chapterOrder)] as const]),
  );
}

function position(positions: Map<string, ChapterPosition>, chapterId: string): ChapterPosition {
  return positions.get(chapterId) ?? [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
}

function timelineConflictRules(database: DatabaseSync, version: VersionRow): RuleIssue[] {
  const events = sqliteResult<TimelineFactRow[]>(
    database
      .prepare(
        `SELECT id, title, start_value AS startValue, end_value AS endValue, precision
         FROM timeline_events WHERE project_id = ? AND status = 'active'`,
      )
      .all(version.projectId),
  );
  const eventById = new Map(events.map((event) => [event.id, event]));
  const dependencies = sqliteResult<
    Array<{
      readonly eventId: string;
      readonly dependencyId: string;
    }>
  >(
    database
      .prepare(
        `SELECT event_id AS eventId, dependency_event_id AS dependencyId
         FROM timeline_event_dependencies WHERE project_id = ?`,
      )
      .all(version.projectId),
  );
  const issues: RuleIssue[] = [];
  const graph = new Map<string, string[]>();
  for (const relation of dependencies) {
    graph.set(relation.eventId, [...(graph.get(relation.eventId) ?? []), relation.dependencyId]);
    const event = eventById.get(relation.eventId);
    const dependency = eventById.get(relation.dependencyId);
    if (!event || !dependency) {
      issues.push(
        issue(version, {
          type: 'authority.timeline_dependency_missing',
          severity: 'high',
          rationale: '时间线事件引用了不存在或已归档的依赖事件。',
          suggestion: '恢复依赖事件或移除失效依赖。',
          currentEvidenceIds: [relation.eventId],
          conflictEvidenceIds: [relation.dependencyId],
        }),
      );
      continue;
    }
    const eventRange = eventTimeRange(event.startValue, event.endValue, event.precision);
    const dependencyRange = eventTimeRange(
      dependency.startValue,
      dependency.endValue,
      dependency.precision,
    );
    if (
      eventRange &&
      dependencyRange &&
      dependencyDefinitelyOutOfOrder(dependencyRange, eventRange)
    ) {
      issues.push(
        issue(version, {
          type: 'authority.timeline_dependency_reversed',
          severity: 'high',
          rationale: `事件“${event.title}”发生在其依赖事件“${dependency.title}”之前。`,
          suggestion: '调整事件时间或依赖方向。',
          currentEvidenceIds: [dependency.id],
          conflictEvidenceIds: [event.id],
        }),
      );
    }
  }
  const cycle = findDependencyCycle(graph);
  if (cycle) {
    issues.push(
      issue(version, {
        type: 'authority.timeline_dependency_cycle',
        severity: 'high',
        rationale: '时间线事件依赖形成循环，无法确定先后顺序。',
        suggestion: '移除或改向至少一条循环依赖。',
        currentEvidenceIds: [cycle[0]!],
        conflictEvidenceIds: cycle.slice(1),
      }),
    );
  }
  return issues;
}

function foreshadowingConflictRules(
  database: DatabaseSync,
  version: VersionRow,
  positions: Map<string, ChapterPosition>,
): RuleIssue[] {
  const links = sqliteResult<
    Array<{
      readonly id: string;
      readonly title: string;
      readonly status: string;
      readonly revealByChapterId: string | null;
    }>
  >(
    database
      .prepare(
        `SELECT foreshadowing.id, foreshadowing.title, foreshadowing.status,
              foreshadowing.reveal_by_chapter_id AS revealByChapterId
         FROM foreshadowings foreshadowing
        WHERE foreshadowing.project_id = ?`,
      )
      .all(version.projectId),
  );
  const issues: RuleIssue[] = [];
  for (const first of links) {
    const id = first.id;
    if (
      first.revealByChapterId &&
      !['revealed', 'cancelled'].includes(first.status) &&
      compareChapterPosition(
        position(positions, first.revealByChapterId),
        position(positions, version.chapterId),
      ) < 0
    ) {
      issues.push(
        issue(version, {
          type: 'authority.foreshadowing_overdue',
          severity: 'medium',
          rationale: `伏笔“${first.title}”已超过计划回收章节但仍未揭示。`,
          suggestion: '核对作者设置的提醒章节和当前记录。',
          currentEvidenceIds: [id, first.revealByChapterId],
          conflictEvidenceIds: [version.versionId, version.chapterId],
        }),
      );
    }
  }
  const unmet = sqliteResult<
    Array<{
      readonly sourceId: string;
      readonly sourceTitle: string;
      readonly targetId: string;
      readonly targetStatus: string;
    }>
  >(
    database
      .prepare(
        `SELECT source.id AS sourceId, source.title AS sourceTitle,
              target.id AS targetId, target.status AS targetStatus
         FROM foreshadowing_relations relation
         JOIN foreshadowings source ON source.id = relation.source_foreshadowing_id
         JOIN foreshadowings target ON target.id = relation.target_foreshadowing_id
        WHERE relation.project_id = ? AND relation.relation_kind = 'depends_on'
          AND source.status IN ('planted', 'reinforced', 'partially_revealed', 'revealed')
          AND target.status IN ('planned', 'cancelled')`,
      )
      .all(version.projectId),
  );
  for (const row of unmet) {
    issues.push(
      issue(version, {
        type: 'authority.foreshadowing_dependency_unmet',
        severity: 'high',
        rationale: `伏笔“${row.sourceTitle}”已推进，但其依赖伏笔尚未满足。`,
        suggestion: '核对已登记的依赖关系。',
        currentEvidenceIds: [row.targetId],
        conflictEvidenceIds: [row.sourceId],
      }),
    );
  }
  return issues;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}
