import { stageMethods } from './study/store.js';
import { webNovelGuide } from './web-novel.js';
import { selectedMemoryEvidence } from './semantic-memory.js';
import {
  isCurrentSupplementalEvidence,
  recallStoryMemory,
  type HistoricalEvidence,
} from './story-recall.js';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import {
  ConstraintPackageBuildInputSchema,
  ConstraintSourceSchema,
  LongformAiSettingsSchema,
  type LongformAiSettings,
  type ConstraintPackage,
  type ConstraintPackageBuildInput,
  type ConstraintPriority,
  type ConstraintSource,
  type ConstraintSourceType,
  type ConstraintTemporalStatus,
  type EndingSnapshotContent,
  type SearchResultItem,
} from '@worldforge/contracts';
import {
  ConstraintBudgetError,
  estimateConstraintTokens,
  stableSerialize,
} from '@worldforge/domain';

import { finalizeConstraints, type ConstraintInput } from './constraint-package-authority.js';
import type { ProjectWorkspaceService } from './project-workspace.js';
import { SearchIndexService } from './search-index.js';
import { StateProposalService } from './state-proposal.js';
import { sqliteResult } from './database/sqlite-result.js';
import {
  readChapterTimelineGuidance,
  readForeshadowingGuidance,
} from './narrative-planning/chapter-narrative-guidance.js';

export type ConstraintPackageServiceErrorCode =
  | 'CONSTRAINT_PACKAGE_NOT_FOUND'
  | 'CONSTRAINT_PACKAGE_BUDGET_EXCEEDED'
  | 'CONSTRAINT_PACKAGE_INVARIANT';

export class ConstraintPackageServiceError extends Error {
  readonly code: ConstraintPackageServiceErrorCode;

  constructor(code: ConstraintPackageServiceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ConstraintPackageServiceError';
    this.code = code;
  }
}

export interface ConstraintPackageServiceOptions {
  readonly searchIndex?: SearchIndexService;
  readonly stateProposal?: StateProposalService;
}

interface SourceInput {
  readonly priority: ConstraintPriority;
  readonly sourceType: ConstraintSourceType;
  readonly sourceId: string;
  readonly sourceVersionId?: string | null;
  readonly chapterId?: string | null;
  readonly entityId?: string | null;
  readonly semanticKey: string;
  readonly label: string;
  readonly content: unknown;
  readonly relevance: number;
  readonly required?: boolean;
  readonly temporalStatus?: ConstraintTemporalStatus;
}

interface ChapterRow extends Record<string, unknown> {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly targetWordMin: number | null;
  readonly targetWordMax: number | null;
  readonly previousChapterId: string | null;
  readonly volumeId: string;
}

interface BaseContext {
  readonly project: Record<string, unknown>;
  readonly chapter: ChapterRow;
  readonly eligibleChapterIds: readonly string[];
  readonly brief: Record<string, unknown> | null;
  readonly beats: readonly Record<string, unknown>[];
  readonly linkedEntities: readonly Record<string, unknown>[];
  readonly canonFacts: readonly Record<string, unknown>[];
  readonly foreshadowings: readonly Record<string, unknown>[];
  readonly arcs: readonly Record<string, unknown>[];
  readonly timeline: ReturnType<typeof readChapterTimelineGuidance>;
  readonly validationExceptions: readonly Record<string, unknown>[];
  readonly draftBlocks: readonly Record<string, unknown>[];
  readonly storyDigests: readonly Record<string, unknown>[];
  readonly historicalEvidence: readonly HistoricalEvidence[];
  readonly finalVersionIds: ReadonlyMap<string, string>;
  readonly methods: ReturnType<typeof stageMethods>;
  readonly webNovel: LongformAiSettings['webNovel'];
  readonly ordinal: number;
  readonly activeStyleProfile: LongformAiSettings['styleProfiles'][number] | null;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new ConstraintPackageServiceError(
      'CONSTRAINT_PACKAGE_INVARIANT',
      `Persisted field ${field} is not text.`,
    );
  }
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return text(value, field);
}

function numberOrNull(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' && typeof value !== 'bigint') {
    throw new ConstraintPackageServiceError(
      'CONSTRAINT_PACKAGE_INVARIANT',
      `Persisted field ${field} is not numeric.`,
    );
  }
  return Number(value);
}

function parseJson(value: unknown, field: string): unknown {
  try {
    return JSON.parse(text(value, field)) as unknown;
  } catch (error) {
    throw new ConstraintPackageServiceError(
      'CONSTRAINT_PACKAGE_INVARIANT',
      `Persisted field ${field} is not valid JSON.`,
      { cause: error },
    );
  }
}

function parseStringArray(value: unknown, field: string): string[] {
  const parsed = parseJson(value, field);
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === 'string')) {
    throw new ConstraintPackageServiceError(
      'CONSTRAINT_PACKAGE_INVARIANT',
      `Persisted field ${field} is not a string array.`,
    );
  }
  return parsed;
}

function normalizedContent(value: unknown): string {
  const serialized = typeof value === 'string' ? value.trim() : stableSerialize(value);
  if (!serialized) {
    throw new ConstraintPackageServiceError(
      'CONSTRAINT_PACKAGE_INVARIANT',
      'Constraint source content cannot be empty.',
    );
  }
  return serialized;
}

function makeSource(input: SourceInput): ConstraintSource {
  const content = normalizedContent(input.content);
  const id = `${input.sourceType}:${input.sourceId}:${input.semanticKey}`;
  return ConstraintSourceSchema.parse({
    id,
    priority: input.priority,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    sourceVersionId: input.sourceVersionId ?? null,
    chapterId: input.chapterId ?? null,
    entityId: input.entityId ?? null,
    semanticKey: input.semanticKey,
    label: input.label,
    content,
    relevance: input.relevance,
    required: (input.required ?? input.priority === 'P0') || input.priority === 'P1',
    temporalStatus: input.temporalStatus ?? 'current',
    estimatedTokens: estimateConstraintTokens(`${input.label}\n${content}`),
    contentHash: sha256(content),
  });
}

function loadBaseContext(
  connection: DatabaseSync,
  projectId: string,
  chapterId: string,
  query: string,
  task: string,
): BaseContext {
  const project = connection
    .prepare('SELECT id, name, channel FROM projects WHERE id = ?')
    .get(projectId) as Record<string, unknown> | undefined;
  if (!project) {
    throw new ConstraintPackageServiceError('CONSTRAINT_PACKAGE_NOT_FOUND', 'Project not found.');
  }
  const chapters = sqliteResult<Record<string, unknown>[]>(
    connection
      .prepare(
        `SELECT chapter.id, chapter.title, chapter.final_version_id AS finalVersionId, chapter.status, chapter.volume_id AS volumeId,
              chapter.target_word_min AS targetWordMin,
              chapter.target_word_max AS targetWordMax,
              LAG(chapter.id) OVER (
                ORDER BY volume.order_key, chapter.order_key, chapter.id
              ) AS previousChapterId
         FROM chapters chapter
         JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE volume.project_id = ? AND volume.deleted_at IS NULL
          AND chapter.deleted_at IS NULL
        ORDER BY volume.order_key, chapter.order_key, chapter.id`,
      )
      .all(projectId),
  );
  const chapterIndex = chapters.findIndex((row) => row.id === chapterId);
  const rawChapter = chapters[chapterIndex];
  if (chapterIndex < 0 || !rawChapter) {
    throw new ConstraintPackageServiceError(
      'CONSTRAINT_PACKAGE_NOT_FOUND',
      'Chapter not found in the project.',
    );
  }
  const chapter: ChapterRow = {
    id: text(rawChapter.id, 'chapter.id'),
    title: text(rawChapter.title, 'chapter.title'),
    status: text(rawChapter.status, 'chapter.status'),
    targetWordMin: numberOrNull(rawChapter.targetWordMin, 'chapter.targetWordMin'),
    targetWordMax: numberOrNull(rawChapter.targetWordMax, 'chapter.targetWordMax'),
    previousChapterId: nullableText(rawChapter.previousChapterId, 'chapter.previousChapterId'),
    volumeId: text(rawChapter.volumeId, 'chapter.volumeId'),
  };
  const brief = connection
    .prepare(
      `SELECT concept, reading_promise AS readingPromise,
              protagonist_goal AS protagonistGoal, core_conflict AS coreConflict,
              ending_intent AS endingIntent, required_json AS requiredJson,
              forbidden_json AS forbiddenJson
         FROM project_briefs WHERE project_id = ?`,
    )
    .get(projectId) as Record<string, unknown> | undefined;
  const beats = sqliteResult<Record<string, unknown>[]>(
    connection
      .prepare(
        `SELECT id, title, goal, core_conflict AS coreConflict,
              expected_result AS expectedResult, beat_type AS beatType,
              word_target_percent AS wordTargetPercent, is_required AS isRequired,
              order_key AS orderKey
         FROM scene_beats
        WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NULL
        ORDER BY order_key, id`,
      )
      .all(projectId, chapterId),
  );
  const linkedEntities = sqliteResult<Record<string, unknown>[]>(
    connection
      .prepare(
        `SELECT DISTINCT entity.id, entity.entity_type AS entityType, entity.name,
              entity.aliases_json AS aliasesJson, entity.summary
         FROM entities entity
        WHERE entity.project_id = ? AND entity.status = 'active'
          AND (
            entity.entity_type = 'rule' OR EXISTS (
              SELECT 1
                FROM scene_beat_entities link
                JOIN scene_beats beat ON beat.id = link.scene_beat_id
                  AND beat.project_id = link.project_id
               WHERE link.project_id = entity.project_id AND link.entity_id = entity.id
                 AND beat.chapter_id = ? AND beat.deleted_at IS NULL
            )
          )
        ORDER BY entity.entity_type, lower(entity.name), entity.id`,
      )
      .all(projectId, chapterId),
  );
  const entityIds = linkedEntities.map((row) => text(row.id, 'entity.id'));
  const canonFacts =
    entityIds.length === 0
      ? []
      : sqliteResult<Record<string, unknown>[]>(
          connection
            .prepare(
              `SELECT id, entity_id AS entityId, fact_key AS factKey,
                    value_json AS valueJson, description, confirmed_at AS confirmedAt
               FROM canon_facts
              WHERE project_id = ? AND status = 'current'
                AND entity_id IN (${entityIds.map(() => '?').join(',')})
              ORDER BY entity_id, fact_key, id`,
            )
            .all(projectId, ...entityIds),
        );
  const foreshadowings = sqliteResult<Record<string, unknown>[]>(
    connection
      .prepare(
        `WITH anchor AS (
           SELECT chapter.order_key AS chapterOrder, volume.order_key AS volumeOrder
             FROM chapters chapter JOIN volumes volume ON volume.id = chapter.volume_id
            WHERE chapter.id = ? AND volume.project_id = ?
         ), due AS (
           SELECT item.id
             FROM foreshadowings item
             JOIN chapters target ON target.id =
                COALESCE(item.reveal_from_chapter_id, item.reveal_by_chapter_id)
             JOIN volumes volume ON volume.id = target.volume_id
             CROSS JOIN anchor
            WHERE item.project_id = ? AND item.status NOT IN ('revealed', 'cancelled')
              AND target.deleted_at IS NULL AND volume.deleted_at IS NULL
              AND (volume.order_key < anchor.volumeOrder OR
                   (volume.order_key = anchor.volumeOrder AND
                    target.order_key <= anchor.chapterOrder))
            ORDER BY volume.order_key, target.order_key, item.id LIMIT 24
         )
         SELECT DISTINCT item.id, item.title, item.description, item.status,
              item.reveal_from_chapter_id AS revealFromChapterId,
              item.reveal_by_chapter_id AS revealByChapterId
         FROM foreshadowings item
         LEFT JOIN foreshadowing_chapters link
           ON link.foreshadowing_id = item.id AND link.project_id = item.project_id
        WHERE item.project_id = ? AND item.status <> 'cancelled'
          AND (link.chapter_id = ? OR item.reveal_from_chapter_id = ? OR
               item.reveal_by_chapter_id = ? OR item.id IN (SELECT id FROM due))
        ORDER BY item.updated_at DESC, item.id`,
      )
      .all(chapterId, projectId, projectId, projectId, chapterId, chapterId, chapterId),
  ).map((item) => ({
    ...item,
    guidance: readForeshadowingGuidance(
      connection,
      projectId,
      chapterId,
      text(item.id, 'foreshadowing.id'),
      nullableText(item.revealFromChapterId, 'foreshadowing.revealFromChapterId'),
      nullableText(item.revealByChapterId, 'foreshadowing.revealByChapterId'),
    ),
  }));
  const timeline = readChapterTimelineGuidance(connection, projectId, chapterId);
  const arcs =
    entityIds.length === 0
      ? []
      : sqliteResult<Record<string, unknown>[]>(
          connection
            .prepare(
              `SELECT arc.id, arc.character_id AS characterId, arc.title,
                    arc.arc_type AS arcType, arc.status, arc.author_intent AS authorIntent,
                    COALESCE(json_group_array(json_object(
                      'id', milestone.id,
                      'title', milestone.title,
                      'description', milestone.description,
                      'status', milestone.status,
                      'sortIndex', milestone.sort_index,
                      'plannedChapterId', milestone.planned_chapter_id,
                      'actualChapterId', milestone.actual_chapter_id,
                      'dependencyMilestoneIds', json(COALESCE((
                        SELECT json_group_array(dep.dependency_milestone_id)
                          FROM arc_milestone_dependencies dep
                         WHERE dep.project_id = arc.project_id
                           AND dep.milestone_id = milestone.id
                      ), '[]')),
                      'dependencyTimelineEventIds', json(COALESCE((
                        SELECT json_group_array(dep.timeline_event_id)
                          FROM arc_milestone_timeline_dependencies dep
                         WHERE dep.project_id = arc.project_id
                           AND dep.milestone_id = milestone.id
                      ), '[]'))
                    )) FILTER (WHERE milestone.id IS NOT NULL), '[]') AS milestonesJson
               FROM character_arcs arc
               LEFT JOIN arc_milestones milestone
                 ON milestone.arc_id = arc.id AND milestone.project_id = arc.project_id
              WHERE arc.project_id = ? AND arc.status IN ('planned', 'active')
                AND arc.character_id IN (${entityIds.map(() => '?').join(',')})
              GROUP BY arc.id
              ORDER BY arc.updated_at DESC, arc.id`,
            )
            .all(projectId, ...entityIds),
        );
  const draftBlocks = sqliteResult<Record<string, unknown>[]>(
    connection
      .prepare(
        `SELECT block.logical_block_id AS logicalBlockId, block.order_key AS orderKey,
              block.block_type AS blockType, block.text
         FROM chapters chapter
         JOIN drafts draft ON draft.id = chapter.active_draft_id AND draft.status = 'active'
         JOIN draft_blocks block ON block.draft_id = draft.id
         JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE chapter.id = ? AND volume.project_id = ?
          AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL
        ORDER BY block.order_key, block.id`,
      )
      .all(chapterId, projectId),
  );
  const validationExceptions = sqliteResult<Record<string, unknown>[]>(
    connection
      .prepare(
        `SELECT id, exception_type AS exceptionType, scope_type AS scopeType,
              issue_type AS issueType, validation_issue_id AS validationIssueId,
              chapter_id AS chapterId, entity_id AS entityId,
              valid_from_chapter_id AS validFromChapterId,
              valid_until_chapter_id AS validUntilChapterId,
              project_rule_key AS projectRuleKey, notes
         FROM validation_exceptions
        WHERE project_id = ? AND active = 1
        ORDER BY created_at, id`,
      )
      .all(projectId),
  );
  const eligibleChapterIds = chapters
    .slice(0, chapterIndex)
    .map((row) => text(row.id, 'chapter.id'));
  const meaningfulTitle = /^第[\d一二三四五六七八九十百千万]+章$/u.test(chapter.title)
    ? ''
    : chapter.title;
  const recallQuery =
    query ||
    beats.map((beat) => `${String(beat.title)} ${String(beat.goal)}`).join(' ') ||
    meaningfulTitle;
  const memory = recallStoryMemory(
    connection,
    projectId,
    chapter.id,
    eligibleChapterIds,
    recallQuery.slice(0, 500),
  );
  const recalled = memory.chapterIds;
  const recentChapterIds = [...new Set([...eligibleChapterIds.slice(-12), ...recalled])];
  const priorFinalVersionIds = new Map(
    chapters
      .slice(0, chapterIndex)
      .flatMap((row) =>
        typeof row.finalVersionId === 'string'
          ? [[String(row.id), row.finalVersionId] as const]
          : [],
      ),
  );
  const priorFinals = new Set(priorFinalVersionIds.values());
  const storyDigests = sqliteResult<Record<string, unknown>[]>(
    connection
      .prepare(
        `SELECT id, scope_type AS scopeType, scope_id AS scopeId,
              source_version_ids_json AS sourceVersionIdsJson,
              semantic_revision AS semanticRevision, content, generated_at AS generatedAt
         FROM story_digests
        WHERE project_id = ? AND freshness = 'fresh'
          AND (
            (scope_type = 'project' AND scope_id = ?) OR
            (scope_type = 'volume' AND scope_id = ?)
            ${recentChapterIds.length > 0 ? `OR (scope_type = 'chapter' AND scope_id IN (${recentChapterIds.map(() => '?').join(',')}))` : ''}
          )
        ORDER BY CASE scope_type WHEN 'project' THEN 0 WHEN 'volume' THEN 1 ELSE 2 END,
                 updated_at, scope_id`,
      )
      .all(projectId, projectId, chapter.volumeId, ...recentChapterIds),
  );
  const settingsRow = sqliteResult<Record<string, unknown> | undefined>(
    connection
      .prepare(
        `SELECT value_json AS valueJson, updated_at AS updatedAt
         FROM project_settings WHERE setting_key = 'longform.ai'`,
      )
      .get(),
  );
  const settings = settingsRow
    ? LongformAiSettingsSchema.parse({
        ...(parseJson(settingsRow.valueJson, 'longform.settings') as object),
        updatedAt: text(settingsRow.updatedAt, 'longform.updatedAt'),
      })
    : null;
  const activeStyleProfile =
    settings?.styleProfiles.find((profile) => profile.id === settings.activeStyleProfileId) ?? null;
  return {
    project,
    chapter,
    eligibleChapterIds: [...eligibleChapterIds, chapter.id],
    brief: brief ?? null,
    beats,
    linkedEntities,
    canonFacts,
    foreshadowings,
    arcs,
    timeline,
    validationExceptions,
    draftBlocks,
    historicalEvidence: memory.evidence,
    finalVersionIds: new Map([
      ...priorFinalVersionIds,
      ...(typeof rawChapter.finalVersionId === 'string'
        ? [[chapter.id, rawChapter.finalVersionId] as const]
        : []),
    ]),
    storyDigests: storyDigests
      .map((digest): Record<string, unknown> => ({
        ...digest,
        recalled: recalled.includes(String(digest.scopeId)),
      }))
      .filter((digest) => {
        const ids: unknown = parseJson(
          digest.sourceVersionIdsJson,
          'storyDigest.sourceVersionIdsJson',
        );
        return (
          Array.isArray(ids) &&
          ids.length > 0 &&
          ids.every((id) => typeof id === 'string' && priorFinals.has(id)) &&
          (digest.scopeType !== 'chapter' ||
            (ids.length === 1 && priorFinalVersionIds.get(String(digest.scopeId)) === ids[0]))
        );
      }),
    methods: stageMethods(
      connection,
      projectId,
      settings?.webNovel?.enabled === true,
      settings?.webNovel?.reviewOnly === true,
      task,
    ),
    webNovel: settings?.webNovel,
    ordinal: chapterIndex + 1,
    activeStyleProfile,
  };
}

function addSnapshotSources(
  target: ConstraintSource[],
  content: EndingSnapshotContent,
  chapterId: string,
  sourceVersionId: string | null,
): void {
  for (const state of content.entityStates) {
    target.push(
      makeSource({
        priority: 'P2',
        sourceType: 'entity_state',
        sourceId: `${chapterId}:${state.entityId}:${state.stateKey}`,
        sourceVersionId: state.sourceVersionId,
        chapterId,
        entityId: state.entityId,
        semanticKey: `entity:${state.entityId}:${state.stateKey}`,
        label: `实体状态 ${state.stateKey}`,
        content: {
          stateKey: state.stateKey,
          semanticKind: state.semanticKind,
          value: state.value,
        },
        relevance: 0.95,
        temporalStatus: 'snapshot',
      }),
    );
  }
  for (const relationship of content.relationships) {
    target.push(
      makeSource({
        priority: 'P2',
        sourceType: 'character_relationship',
        sourceId: relationship.id,
        sourceVersionId: relationship.sourceVersionId,
        chapterId,
        entityId: relationship.fromCharacterId,
        semanticKey: `relationship:${relationship.fromCharacterId}:${relationship.toCharacterId}:${relationship.category}:${relationship.label}`,
        label: `人物关系 ${relationship.label}`,
        content: relationship,
        relevance: 0.95,
        temporalStatus: 'snapshot',
      }),
    );
  }
  for (const knowledge of content.knowledgeStates) {
    target.push(
      makeSource({
        priority: 'P2',
        sourceType: 'knowledge_state',
        sourceId: `${chapterId}:${knowledge.characterId}:${knowledge.informationKey}`,
        sourceVersionId,
        chapterId,
        entityId: knowledge.characterId,
        semanticKey: `knowledge:${knowledge.characterId}:${knowledge.informationKey}`,
        label: `人物知情 ${knowledge.informationKey}`,
        content: knowledge,
        relevance: 0.94,
        temporalStatus: 'snapshot',
      }),
    );
  }
  for (const item of content.foreshadowings) {
    target.push(
      makeSource({
        priority: 'P2',
        sourceType: 'foreshadowing',
        sourceId: `${chapterId}:${item.id}`,
        sourceVersionId,
        chapterId,
        semanticKey: `foreshadowing:${item.id}:status`,
        label: '伏笔状态',
        content: item,
        relevance: 0.9,
        temporalStatus: 'snapshot',
      }),
    );
  }
  for (const milestone of content.arcMilestones) {
    target.push(
      makeSource({
        priority: 'P2',
        sourceType: 'character_arc',
        sourceId: `${chapterId}:${milestone.id}`,
        sourceVersionId,
        chapterId,
        semanticKey: `arc-milestone:${milestone.id}:status`,
        label: '人物弧光里程碑状态',
        content: milestone,
        relevance: 0.9,
        temporalStatus: 'snapshot',
      }),
    );
  }
}

function supplementalSource(
  item: SearchResultItem,
  relevance: number,
  finalVersionIds: ReadonlyMap<string, string>,
): ConstraintSource {
  const unconfirmed =
    item.sourceType === 'draft' ||
    (item.sourceType === 'version' &&
      (item.chapterId === null || finalVersionIds.get(item.chapterId) !== item.targetId));
  const label = item.title || `${item.sourceType}补充召回`;
  return makeSource({
    priority: 'P4',
    sourceType: 'supplemental_search',
    sourceId: `${item.sourceType}:${item.targetId}:${item.anchorId ?? 'root'}`,
    sourceVersionId: item.sourceType === 'version' ? item.targetId : null,
    chapterId: item.chapterId,
    semanticKey: `supplemental:${item.sourceType}:${item.targetId}:${item.anchorId ?? 'root'}`,
    label: unconfirmed ? `未定稿参考（非确认事实） ${label}` : label,
    content: item.excerpt,
    relevance,
    temporalStatus: item.sourceType === 'version' || unconfirmed ? 'historical' : 'current',
  });
}

export class ConstraintPackageService {
  readonly #workspace: ProjectWorkspaceService;
  readonly #searchIndex: SearchIndexService;
  readonly #stateProposal: StateProposalService;

  constructor(workspace: ProjectWorkspaceService, options: ConstraintPackageServiceOptions = {}) {
    this.#workspace = workspace;
    this.#searchIndex = options.searchIndex ?? new SearchIndexService(workspace);
    this.#stateProposal = options.stateProposal ?? new StateProposalService(workspace);
  }

  build(raw: ConstraintPackageBuildInput): ConstraintPackage {
    const input = ConstraintPackageBuildInputSchema.parse(raw);
    if (input.safetyMarginTokens >= input.maxInputTokens) {
      throw new ConstraintPackageServiceError(
        'CONSTRAINT_PACKAGE_BUDGET_EXCEEDED',
        'The token safety margin must be smaller than the maximum input budget.',
      );
    }
    const context = this.#workspace.readProject(input.projectId, (connection) =>
      loadBaseContext(
        connection,
        input.projectId,
        input.chapterId,
        input.query ?? '',
        input.taskType,
      ),
    );
    const snapshotChapterId = context.chapter.previousChapterId ?? input.chapterId;
    const snapshotResult = context.chapter.previousChapterId
      ? this.#stateProposal.readSnapshot({
          projectId: input.projectId,
          chapterId: context.chapter.previousChapterId,
        })
      : {
          snapshotSource: 'fallback_live_query' as const,
          snapshot: null,
          content: {
            entityStates: [],
            knowledgeStates: [],
            relationships: [],
            foreshadowings: [],
            arcMilestones: [],
          },
        };
    const sources: ConstraintSource[] = [];
    const add = (source: SourceInput) => sources.push(makeSource(source));

    for (const method of context.methods)
      add({
        priority: 'P2',
        sourceType: 'project_brief',
        sourceId: 'study:' + method.id,
        semanticKey: 'study:' + method.id,
        label: '作者方法 · ' + method.title,
        content: method.content,
        relevance: 0.9,
      });
    const guide = webNovelGuide(context.webNovel, input.taskType, context.ordinal);
    if (guide) {
      add({
        priority: 'P1',
        sourceType: 'project_brief',
        sourceId: guide.sourceId,
        semanticKey: 'brief:web-novel',
        label: '网文模式 · 作者选择的创作参考',
        content: guide.content,
        relevance: 1,
      });
    }
    if (context.brief) {
      const required = parseStringArray(context.brief.requiredJson, 'brief.requiredJson');
      const forbidden = parseStringArray(context.brief.forbiddenJson, 'brief.forbiddenJson');
      required.forEach((value, index) =>
        add({
          priority: 'P0',
          sourceType: 'project_brief',
          sourceId: `required:${index}`,
          semanticKey: `brief:required:${index}`,
          label: '作品必守规则',
          content: value,
          relevance: 1,
        }),
      );
      forbidden.forEach((value, index) =>
        add({
          priority: 'P0',
          sourceType: 'project_brief',
          sourceId: `forbidden:${index}`,
          semanticKey: `brief:forbidden:${index}`,
          label: '作品禁止事项',
          content: value,
          relevance: 1,
        }),
      );
      for (const [field, label] of [
        ['protagonistGoal', '主角目标'],
        ['coreConflict', '核心冲突'],
      ] as const) {
        const value = text(context.brief[field], `brief.${field}`).trim();
        if (value) {
          add({
            priority: 'P0',
            sourceType: 'project_brief',
            sourceId: field,
            semanticKey: `brief:${field}`,
            label,
            content: value,
            relevance: 1,
          });
        }
      }
      const readingPromise = text(context.brief.readingPromise, 'brief.readingPromise').trim();
      if (readingPromise) {
        add({
          priority: 'P3',
          sourceType: 'project_brief',
          sourceId: 'reading-promise',
          semanticKey: 'style:reading-promise',
          label: '阅读承诺与声音',
          content: readingPromise,
          relevance: 0.9,
        });
      }
      for (const [field, label] of [
        ['concept', '作品概念'],
        ['endingIntent', '结局意图'],
      ] as const) {
        const value = text(context.brief[field], `brief.${field}`).trim();
        if (value) {
          add({
            priority: 'P4',
            sourceType: 'project_brief',
            sourceId: field,
            semanticKey: `background:${field}`,
            label,
            content: value,
            relevance: field === 'concept' ? 0.75 : 0.55,
          });
        }
      }
    }

    add({
      priority: 'P1',
      sourceType: 'chapter',
      sourceId: input.chapterId,
      chapterId: input.chapterId,
      semanticKey: `chapter:${input.chapterId}:target`,
      label: '当前章节目标',
      content: {
        title: context.chapter.title,
        status: context.chapter.status,
        targetWordMin: context.chapter.targetWordMin,
        targetWordMax: context.chapter.targetWordMax,
      },
      relevance: 1,
    });
    for (const beat of context.beats) {
      const beatId = text(beat.id, 'sceneBeat.id');
      add({
        priority: 'P1',
        sourceType: 'scene_beat',
        sourceId: beatId,
        chapterId: input.chapterId,
        semanticKey: `scene-beat:${beatId}`,
        label: text(beat.title, 'sceneBeat.title'),
        content: {
          goal: text(beat.goal, 'sceneBeat.goal'),
          coreConflict: text(beat.coreConflict, 'sceneBeat.coreConflict'),
          expectedResult: text(beat.expectedResult, 'sceneBeat.expectedResult'),
          beatType: text(beat.beatType, 'sceneBeat.beatType'),
          wordTargetPercent: numberOrNull(beat.wordTargetPercent, 'sceneBeat.wordTargetPercent'),
          required: Number(beat.isRequired) === 1,
          orderKey: numberOrNull(beat.orderKey, 'sceneBeat.orderKey'),
        },
        relevance: 1,
      });
    }

    if (snapshotResult.snapshot) {
      add({
        priority: 'P2',
        sourceType: 'ending_snapshot',
        sourceId: snapshotResult.snapshot.id,
        sourceVersionId: snapshotResult.snapshot.sourceVersionId,
        chapterId: snapshotChapterId,
        semanticKey: `ending-snapshot:${snapshotChapterId}`,
        label: '前章有效尾快照',
        content: { sourceVersionId: snapshotResult.snapshot.sourceVersionId },
        relevance: 1,
        temporalStatus: 'snapshot',
      });
    }
    addSnapshotSources(
      sources,
      snapshotResult.content,
      snapshotChapterId,
      snapshotResult.snapshot?.sourceVersionId ?? null,
    );

    for (const exception of context.validationExceptions) {
      const id = text(exception.id, 'validationException.id');
      add({
        priority: input.taskType === 'validate' ? 'P0' : 'P2',
        sourceType: 'validation_exception',
        sourceId: id,
        chapterId: nullableText(exception.chapterId, 'validationException.chapterId'),
        entityId: nullableText(exception.entityId, 'validationException.entityId'),
        semanticKey: `validation-exception:${id}`,
        label: `作者确认例外 ${text(exception.exceptionType, 'validationException.exceptionType')}`,
        content: exception,
        relevance: 1,
        required: input.taskType === 'validate',
      });
    }

    for (const entity of context.linkedEntities) {
      const entityId = text(entity.id, 'entity.id');
      add({
        priority: 'P2',
        sourceType: 'entity',
        sourceId: entityId,
        entityId,
        semanticKey: `entity:${entityId}:profile`,
        label: text(entity.name, 'entity.name'),
        content: {
          entityType: text(entity.entityType, 'entity.entityType'),
          aliases: parseStringArray(entity.aliasesJson, 'entity.aliasesJson'),
          summary: text(entity.summary, 'entity.summary'),
        },
        relevance: 0.98,
      });
    }
    for (const fact of context.canonFacts) {
      const entityId = text(fact.entityId, 'canonFact.entityId');
      const factKey = text(fact.factKey, 'canonFact.factKey');
      add({
        priority: 'P2',
        sourceType: 'canon_fact',
        sourceId: text(fact.id, 'canonFact.id'),
        entityId,
        semanticKey: `entity:${entityId}:${factKey}`,
        label: `Canon ${factKey}`,
        content: {
          value: parseJson(fact.valueJson, 'canonFact.valueJson'),
          description: text(fact.description, 'canonFact.description'),
        },
        relevance: 0.97,
      });
    }
    for (const event of context.timeline) {
      add({
        priority: 'P2',
        sourceType: 'timeline_event',
        sourceId: event.id,
        chapterId: event.chapterId,
        semanticKey: `timeline-event:${event.id}`,
        label: event.title,
        content: {
          ...event,
          authorPlanOnly: true,
          interpretation: '计划时间线；依赖与后续影响用于检查，不证明正文中已发生。',
        },
        relevance: 0.97,
      });
    }
    for (const item of context.foreshadowings) {
      const id = text(item.id, 'foreshadowing.id');
      add({
        priority: 'P2',
        sourceType: 'foreshadowing',
        sourceId: id,
        chapterId: input.chapterId,
        semanticKey: `foreshadowing:${id}:detail`,
        label: text(item.title, 'foreshadowing.title'),
        content: {
          description: text(item.description, 'foreshadowing.description'),
          status: text(item.status, 'foreshadowing.status'),
          authorPlanOnly: true,
          guidance: item.guidance,
          revealFromChapterId: nullableText(
            item.revealFromChapterId,
            'foreshadowing.revealFromChapterId',
          ),
          revealByChapterId: nullableText(
            item.revealByChapterId,
            'foreshadowing.revealByChapterId',
          ),
        },
        relevance: 0.93,
      });
    }
    for (const arc of context.arcs) {
      const id = text(arc.id, 'arc.id');
      add({
        priority: 'P2',
        sourceType: 'character_arc',
        sourceId: id,
        entityId: text(arc.characterId, 'arc.characterId'),
        semanticKey: `character-arc:${id}`,
        label: text(arc.title, 'arc.title'),
        content: {
          arcType: text(arc.arcType, 'arc.arcType'),
          status: text(arc.status, 'arc.status'),
          authorIntent: text(arc.authorIntent, 'arc.authorIntent'),
          milestones: parseJson(arc.milestonesJson, 'arc.milestonesJson'),
          interpretation: '按作者意图和前置经历发展人物；未来或缺少依据的节点不是已发生事实。',
        },
        relevance: 0.92,
      });
    }

    const channel = text(context.project.channel, 'project.channel').trim();
    if (channel) {
      add({
        priority: 'P3',
        sourceType: 'project_brief',
        sourceId: 'channel',
        semanticKey: 'style:channel',
        label: '作品频道',
        content: channel,
        relevance: 0.8,
      });
    }
    const selectedMemory = input.memoryRecallSelection;
    const selectedEvidence = selectedMemory
      ? this.#workspace.readProject(input.projectId, (db) =>
          selectedMemoryEvidence(
            db,
            input.projectId,
            input.chapterId,
            input.memoryIntentKey,
            selectedMemory,
          ),
        )
      : [];
    for (const evidence of [...context.historicalEvidence, ...selectedEvidence]) {
      const anchor = `version:${evidence.versionId}:${evidence.blockId}${evidence.evidenceId ? `:${evidence.recallRunId}:${evidence.evidenceId}` : ''}`;
      add({
        priority: 'P3',
        sourceType: 'supplemental_search',
        sourceId: anchor,
        sourceVersionId: evidence.versionId,
        chapterId: evidence.chapterId,
        semanticKey: `supplemental:${anchor}`,
        label: evidence.evidenceId
          ? `作者选定前文 ${evidence.chapterTitle}`
          : evidence.authorBound
            ? `作者绑定的伏笔原文 ${evidence.chapterTitle}`
            : `前文定稿原文 ${evidence.chapterTitle}`,
        required: Boolean(evidence.evidenceId),
        content: evidence.excerpt,
        relevance: evidence.relevance,
        temporalStatus: 'historical',
      });
    }
    for (const digest of context.storyDigests) {
      const scopeType = text(digest.scopeType, 'storyDigest.scopeType');
      const scopeId = text(digest.scopeId, 'storyDigest.scopeId');
      const sourceType =
        scopeType === 'chapter'
          ? 'chapter_digest'
          : scopeType === 'volume'
            ? 'volume_digest'
            : 'project_digest';
      add({
        priority: scopeType === 'project' ? 'P4' : 'P3',
        sourceType,
        sourceId: text(digest.id, 'storyDigest.id'),
        chapterId: scopeType === 'chapter' ? scopeId : null,
        temporalStatus: 'historical',
        semanticKey: `story-digest:${scopeType}:${scopeId}`,
        label:
          scopeType === 'chapter'
            ? '前文章节摘要'
            : scopeType === 'volume'
              ? '当前卷摘要'
              : '全书摘要',
        content: {
          semanticRevision: Number(digest.semanticRevision),
          generatedAt: text(digest.generatedAt, 'storyDigest.generatedAt'),
          sourceVersionIds: parseJson(
            digest.sourceVersionIdsJson,
            'storyDigest.sourceVersionIdsJson',
          ),
          summary: text(digest.content, 'storyDigest.content'),
        },
        relevance: digest.recalled
          ? 0.99
          : scopeType === 'chapter'
            ? 0.92
            : scopeType === 'volume'
              ? 0.86
              : 0.72,
      });
    }
    if (context.activeStyleProfile) {
      add({
        priority: 'P3',
        sourceType: 'style_profile',
        sourceId: context.activeStyleProfile.id,
        semanticKey: `style-profile:${context.activeStyleProfile.id}`,
        label: `文风档案 ${context.activeStyleProfile.name}`,
        content: {
          instructions: context.activeStyleProfile.instructions,
          sceneMappings: context.activeStyleProfile.sceneMappings.map(
            ({ sceneType, instructions }) => ({
              sceneType,
              instructions,
            }),
          ),
        },
        relevance: 0.96,
      });
    }
    const draftPriority: ConstraintPriority = [
      'rewrite',
      'merge',
      'validate',
      'state_extract',
    ].includes(input.taskType)
      ? 'P3'
      : 'P4';
    for (const block of context.draftBlocks) {
      const content = text(block.text, 'draftBlock.text').trim();
      if (!content) continue;
      const logicalBlockId = text(block.logicalBlockId, 'draftBlock.logicalBlockId');
      add({
        priority: draftPriority,
        sourceType: 'current_draft',
        sourceId: logicalBlockId,
        chapterId: input.chapterId,
        semanticKey: `current-draft:${logicalBlockId}`,
        label: `当前稿块 ${numberOrNull(block.orderKey, 'draftBlock.orderKey') ?? 0}`,
        content,
        relevance: draftPriority === 'P3' ? 0.88 : 0.5,
      });
    }

    const query =
      input.query ??
      (context.beats[0] ? text(context.beats[0].title, 'sceneBeat.title') : context.chapter.title);
    if (input.maxSupplementalResults > 0 && query.trim()) {
      const result = this.#searchIndex.search({
        projectId: input.projectId,
        query: query.slice(0, 500),
        sourceTypes: ['draft', 'version', 'entity'],
        includeArchived: false,
        limit: input.maxSupplementalResults,
      });
      const eligibleChapterIds = new Set(context.eligibleChapterIds);
      result.items
        .filter(
          (item) =>
            (item.chapterId === null || eligibleChapterIds.has(item.chapterId)) &&
            isCurrentSupplementalEvidence(item, context.finalVersionIds),
        )
        .forEach((item, index) =>
          sources.push(
            supplementalSource(item, Math.max(0.2, 0.7 - index * 0.02), context.finalVersionIds),
          ),
        );
    }

    try {
      return this.finalize(input, {
        projectId: input.projectId,
        chapterId: input.chapterId,
        taskType: input.taskType,
        snapshotSource: snapshotResult.snapshotSource,
        sections: {
          P0: sources.filter((source) => source.priority === 'P0'),
          P1: sources.filter((source) => source.priority === 'P1'),
          P2: sources.filter((source) => source.priority === 'P2'),
          P3: sources.filter((source) => source.priority === 'P3'),
          P4: sources.filter((source) => source.priority === 'P4'),
        },
        budget: {
          maxInputTokens: input.maxInputTokens,
          safetyMarginTokens: input.safetyMarginTokens,
          usableTokens: input.maxInputTokens - input.safetyMarginTokens,
        },
        trimLog: [],
      });
    } catch (error) {
      if (error instanceof ConstraintBudgetError) {
        throw new ConstraintPackageServiceError(
          'CONSTRAINT_PACKAGE_BUDGET_EXCEEDED',
          error.message,
          { cause: error },
        );
      }
      throw error;
    }
  }

  protected finalize(
    _input: ConstraintPackageBuildInput,
    value: ConstraintInput,
  ): ConstraintPackage {
    return finalizeConstraints(value);
  }
}
