import { queueExcerpt } from './generation/chapter-workflow-record.js';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import {
  DraftBlockAttributesSchema,
  DraftEntityIdSchema,
  type ChapterWorkflowRecord,
  type CandidateBlockInput,
  type CandidateRewriteAnchor,
  type ProseCandidateDocument,
  type ChapterGenerationSource,
  type MergeRangeAnchor,
  type MergeSourceMapping,
  type RequiredBeat,
  type ResolvedChapterGenerationSource,
  type RewriteSelectionAnchor,
} from '@worldforge/contracts';

import { normalizeDraftText } from '@worldforge/domain';

import { draftContentHash } from './draft.js';
import {
  candidateReviewAuthorityHash,
  readCandidateSelectedPlans,
} from './candidate-semantic-context.js';
import type { CandidateService } from './candidate.js';
import type {
  GenerationCandidateSourceMappingInput,
  GenerationInputSourceInput,
} from './generation-run.js';
import type { ProjectWorkspaceService } from './project-workspace.js';
import { sqliteResult } from './database/sqlite-result.js';

export type GenerationSourceResolverErrorCode =
  | 'GENERATION_SOURCE_NOT_FOUND'
  | 'GENERATION_SOURCE_STALE'
  | 'GENERATION_SOURCE_INVALID'
  | 'GENERATION_SOURCE_LOCKED';

export class GenerationSourceResolverError extends Error {
  readonly code: GenerationSourceResolverErrorCode;

  constructor(code: GenerationSourceResolverErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GenerationSourceResolverError';
    this.code = code;
  }
}

interface DraftBlockRow {
  readonly logicalBlockId: string;
  readonly blockType: CandidateBlockInput['blockType'];
  readonly text: string;
  readonly attributesJson: string;
  readonly contentHash: string | null;
  readonly locked: number | bigint;
  readonly orderKey: number | bigint;
}

interface SceneBeatRow {
  readonly viewpoint: string | null;
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly coreConflict: string;
  readonly expectedResult: string;
  readonly orderKey: number | bigint;
}

interface DraftSnapshot {
  readonly draftId: string;
  readonly revision: number;
  readonly blocks: readonly ResolvedDraftBlock[];
}

interface ResolvedDraftBlock {
  readonly logicalBlockId: string;
  readonly blockType: CandidateBlockInput['blockType'];
  readonly text: string;
  readonly attributes: CandidateBlockInput['attributes'];
  readonly contentHash: string;
  readonly locked: boolean;
}

export interface ResolvedSkeletonSource {
  readonly requiredBeats: readonly RequiredBeat[];
  readonly inputSources: readonly GenerationInputSourceInput[];
}

export interface ResolvedChapterSource {
  readonly source: ResolvedChapterGenerationSource;
  readonly inputSources: readonly GenerationInputSourceInput[];
}

export interface ResolvedRewriteSource {
  readonly sourceVersionId?: string | null;
  readonly candidateType?: ProseCandidateDocument['candidateType'];
  readonly sourceText: string;
  readonly inputSources: readonly GenerationInputSourceInput[];
  readonly sourceMappings: readonly GenerationCandidateSourceMappingInput[];
  readonly buildBlocks: (replacement: string) => readonly CandidateBlockInput[];
}

export interface ResolvedMergeSource {
  readonly sources: ReadonlyArray<{ readonly candidateId: string; readonly text: string }>;
  readonly inputSources: readonly GenerationInputSourceInput[];
  readonly sourceMappings: readonly GenerationCandidateSourceMappingInput[];
}

export interface ResolvedFinalVersionSource {
  readonly versionId: string;
  readonly blocks: ReadonlyArray<{
    readonly logicalBlockId: string;
    readonly content: string;
    readonly contentHash: string;
  }>;
  readonly inputSources: readonly GenerationInputSourceInput[];
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function noSplitSurrogate(text: string, position: number): boolean {
  if (position <= 0 || position >= text.length) return true;
  const previous = text.charCodeAt(position - 1);
  const current = text.charCodeAt(position);
  return !(previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff);
}

function draftSnapshot(
  database: DatabaseSync,
  projectId: string,
  chapterId: string,
): DraftSnapshot {
  const draft = database
    .prepare(
      `SELECT draft.id AS draftId, draft.revision
         FROM drafts draft
         JOIN chapters chapter ON chapter.id = draft.chapter_id
         JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE chapter.id = ? AND volume.project_id = ?
          AND chapter.active_draft_id = draft.id AND draft.status = 'active'
          AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL`,
    )
    .get(chapterId, projectId) as
    { readonly draftId: string; readonly revision: number | bigint } | undefined;
  if (!draft) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_NOT_FOUND',
      'The active Draft was not found.',
    );
  }
  const rows = sqliteResult<DraftBlockRow[]>(
    database
      .prepare(
        `SELECT logical_block_id AS logicalBlockId, block_type AS blockType, text,
              attributes_json AS attributesJson, content_hash AS contentHash,
              locked, order_key AS orderKey
         FROM draft_blocks
        WHERE draft_id = ?
        ORDER BY order_key, id`,
      )
      .all(draft.draftId),
  );
  return {
    draftId: draft.draftId,
    revision: Number(draft.revision),
    blocks: rows.map((row) => {
      try {
        const attributes = DraftBlockAttributesSchema.parse(JSON.parse(row.attributesJson));
        return {
          logicalBlockId: row.logicalBlockId,
          blockType: row.blockType,
          text: row.text,
          attributes,
          contentHash:
            row.contentHash ??
            draftContentHash({
              blockType: row.blockType,
              content: row.text,
              attributes,
            }),
          locked: Number(row.locked) === 1,
        };
      } catch (error) {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_INVALID',
          'A Draft block used for generation is invalid.',
          { cause: error },
        );
      }
    }),
  };
}

function sceneBeats(
  database: DatabaseSync,
  projectId: string,
  chapterId: string,
  ids: readonly string[],
): SceneBeatRow[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(', ');
  const rows = sqliteResult<SceneBeatRow[]>(
    database
      .prepare(
        `SELECT id, title, goal, core_conflict AS coreConflict,
              expected_result AS expectedResult, order_key AS orderKey,
 CASE viewpoint WHEN 'observer' THEN '旁观' WHEN 'omniscient' THEN '全知' ELSE (SELECT e.name FROM entities e WHERE e.project_id=scene_beats.project_id AND e.id=scene_beats.viewpoint AND e.entity_type='character' AND e.status='active') END AS viewpoint
         FROM scene_beats
        WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NULL
          AND id IN (${placeholders})
        ORDER BY order_key, id`,
      )
      .all(projectId, chapterId, ...ids),
  );
  if (rows.length !== new Set(ids).size) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_NOT_FOUND',
      'One or more SceneBeat sources were not found in the active chapter.',
    );
  }
  return rows;
}

function requiredBeat(row: SceneBeatRow): RequiredBeat {
  return {
    beatId: row.id,
    event: [
      row.title,
      row.viewpoint ? '叙事视角：' + row.viewpoint : null,
      row.goal,
      row.coreConflict,
      row.expectedResult,
    ]
      .filter(Boolean)
      .join('；'),
  };
}

function blockInput(block: ResolvedDraftBlock, text = block.text): CandidateBlockInput {
  return {
    logicalBlockId: block.logicalBlockId,
    sourceLogicalBlockIds: [block.logicalBlockId],
    blockType: block.blockType,
    text,
    attributes: block.attributes,
    sourceBlockHash: block.contentHash,
  };
}

function anchoredText(
  text: string,
  logicalBlockId: string,
  contentHash: string,
  anchor: MergeRangeAnchor,
): string {
  if (anchor.logicalBlockId !== logicalBlockId || anchor.expectedBlockHash !== contentHash) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_STALE',
      'A merge range anchor no longer matches its source block.',
    );
  }
  if (
    anchor.selectionEnd > text.length ||
    !noSplitSurrogate(text, anchor.selectionStart) ||
    !noSplitSurrogate(text, anchor.selectionEnd)
  ) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_INVALID',
      'A merge range is outside a Unicode text boundary.',
    );
  }
  const selected = text.slice(anchor.selectionStart, anchor.selectionEnd);
  if (sha256(selected) !== anchor.selectedTextHash) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_STALE',
      'A merge range selection changed.',
    );
  }
  return selected;
}

// A retrieval hint is a bounded search query, never a replacement for the
// complete structuredPayload in the Provider prompt. Reserve space for the
// hook and sample evenly across long plans rather than clipping the first beat.
export function chapterSourceRetrievalHint(source: ResolvedChapterGenerationSource): string {
  if (source.sourceType === 'direct_chapter_goal') return source.chapterGoal;
  if (source.sourceType === 'canonical_scene_beats') {
    return source.beats.map((beat) => beat.event).join('；');
  }
  const payload = source.structuredPayload;
  const clip = (value: string, limit: number): string =>
    value.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
  const hook = clip(payload.endingHook, 100);
  const tendency = clip(payload.tendency, 32);
  const ordered = payload.beats.toSorted((left, right) => left.order - right.order);
  const count = Math.min(8, ordered.length);
  const budget = Math.floor((500 - hook.length - tendency.length - count - 2) / count);
  const hints = Array.from({ length: count }, (_, index) => {
    const beat = ordered[Math.round((index * (ordered.length - 1)) / Math.max(1, count - 1))]!;
    const fields = [
      beat.event,
      beat.cause,
      beat.consequence,
      ...beat.informationReleased.slice(0, 1),
      ...beat.characterIntentions.slice(0, 1).map((entry) => entry.intention),
    ];
    const perField = Math.floor((budget - fields.length + 1) / fields.length);
    return fields.map((field) => clip(field, perField)).join('；');
  });
  return [hook, tendency, ...hints].join('；');
}

export class GenerationSourceResolver {
  readonly #workspace: ProjectWorkspaceService;
  readonly #candidates: CandidateService;

  constructor(workspace: ProjectWorkspaceService, candidates: CandidateService) {
    this.#workspace = workspace;
    this.#candidates = candidates;
  }

  resolveCandidateReview(
    projectId: string,
    chapterId: string,
    candidateId: string,
    expectedHash: string,
  ) {
    const candidate = this.#candidates.get({ projectId, chapterId, candidateId });
    if (
      candidate.candidateType === 'skeleton' ||
      candidate.status !== 'pending' ||
      candidate.contentHash !== expectedHash
    ) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_STALE',
        'The selected Candidate no longer matches the review source.',
      );
    }
    return this.#workspace.readProject(projectId, (database) => ({
      candidate,
      selectedPlans: readCandidateSelectedPlans(database, candidate),
      authorityHash: candidateReviewAuthorityHash(database, projectId, chapterId),
    }));
  }

  resolveSkeleton(
    projectId: string,
    chapterId: string,
    requiredSceneBeatIds: readonly string[],
    chapterGoal: string,
  ): ResolvedSkeletonSource {
    return this.#workspace.readProject(projectId, (database) => {
      const beats = sceneBeats(database, projectId, chapterId, requiredSceneBeatIds);
      return {
        requiredBeats: beats.map(requiredBeat),
        inputSources: [
          {
            sourceType: 'chapter_goal',
            sourceId: chapterId,
            sourceOrder: 0,
            contentHash: sha256(chapterGoal),
          },
          ...beats.map((beat, index) => ({
            sourceType: 'scene_beat' as const,
            sourceId: beat.id,
            sourceOrder: index + 1,
            contentHash: sha256(JSON.stringify(requiredBeat(beat))),
          })),
        ],
      };
    });
  }

  previousExcerpt(projectId: string, record: ChapterWorkflowRecord) {
    return this.#workspace.readProject(projectId, (db) => queueExcerpt(db, projectId, record));
  }

  resolveChapter(
    projectId: string,
    chapterId: string,
    source: ChapterGenerationSource,
  ): ResolvedChapterSource {
    if (source.sourceType === 'skeleton_candidate') {
      const candidate = this.#candidates.get({
        projectId,
        chapterId,
        candidateId: source.selectedSkeletonCandidateId,
      });
      if (candidate.candidateType !== 'skeleton' || candidate.status === 'discarded') {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_INVALID',
          'The selected T1 source is not an available Skeleton Candidate.',
        );
      }
      if (
        source.expectedSkeletonRevisionId !== undefined &&
        source.expectedSkeletonRevisionId !== candidate.skeletonRevisionId
      ) {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_STALE',
          'The selected Skeleton revision changed after the author selected it.',
        );
      }
      if (candidate.sourceState === 'stale' && !source.acknowledgeStaleSource) {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_STALE',
          'The selected Skeleton source changed and requires explicit author acknowledgement.',
        );
      }
      return {
        source: {
          sourceType: 'skeleton_candidate',
          selectedSkeletonCandidateId: candidate.candidateId,
          structuredPayload: candidate.structuredPayload,
        },
        inputSources: [
          {
            sourceType: 'skeleton_candidate',
            sourceId: candidate.candidateId,
            sourceOrder: 0,
            contentHash: candidate.contentHash,
            metadata: {
              acknowledgedStaleSource:
                candidate.sourceState === 'stale' && source.acknowledgeStaleSource,
              skeletonRevisionId: candidate.skeletonRevisionId,
            },
          },
        ],
      };
    }
    if (source.sourceType === 'canonical_scene_beats') {
      return this.#workspace.readProject(projectId, (database) => {
        const beats = sceneBeats(database, projectId, chapterId, source.sceneBeatIds);
        return {
          source: {
            sourceType: 'canonical_scene_beats',
            sceneBeatIds: beats.map((beat) => beat.id),
            beats: beats.map(requiredBeat),
          },
          inputSources: beats.map((beat, index) => ({
            sourceType: 'scene_beat' as const,
            sourceId: beat.id,
            sourceOrder: index,
            contentHash: sha256(JSON.stringify(requiredBeat(beat))),
            metadata: { reviewPlan: requiredBeat(beat) },
          })),
        };
      });
    }
    return {
      source,
      inputSources: [
        {
          sourceType: 'chapter_goal',
          sourceId: chapterId,
          sourceOrder: 0,
          contentHash: sha256(source.chapterGoal),
          metadata: { chapterGoal: source.chapterGoal },
        },
      ],
    };
  }

  /**
   * A resumed chapter keeps the plan that actually produced its partial text.
   * Reloading the renderer or switching the selected Skeleton must not replace
   * that plan with a generic continuation goal or a different revision.
   */
  resolveContinuationChapter(
    projectId: string,
    chapterId: string,
    originalRunId: string,
    fallbackSource: ChapterGenerationSource,
  ): ResolvedChapterSource {
    const original = this.#workspace.readProject(projectId, (database) => {
      const run = database
        .prepare(
          'SELECT chapter_id AS chapterId, run_type AS runType FROM generation_runs WHERE id = ? AND project_id = ?',
        )
        .get(originalRunId, projectId);
      if (!run || run.chapterId !== chapterId || run.runType !== 'chapter') {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_INVALID',
          'The continuation input belongs to another chapter.',
        );
      }
      const sources = sqliteResult<
        Array<{
          readonly sourceId: string;
          readonly contentHash: string | null;
          readonly metadataJson: string;
        }>
      >(
        database
          .prepare(
            `SELECT source_id AS sourceId, content_hash AS contentHash, metadata_json AS metadataJson
               FROM generation_input_sources
              WHERE run_id = ? AND source_type = 'skeleton_candidate'`,
          )
          .all(originalRunId),
      );
      if (sources.length > 1) {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_INVALID',
          'A continuation has multiple Skeleton input sources.',
        );
      }
      return sources[0];
    });
    if (!original) return this.resolveChapter(projectId, chapterId, fallbackSource);

    // Metadata is read from the original run, not accepted from the renderer.
    let metadata: unknown;
    try {
      metadata = JSON.parse(original.metadataJson);
    } catch (error) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_INVALID',
        'The persisted continuation source metadata is invalid.',
        { cause: error },
      );
    }
    if (!metadata || typeof metadata !== 'object' || !('skeletonRevisionId' in metadata)) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_INVALID',
        'The persisted continuation has no Skeleton revision identity.',
      );
    }
    const revision = DraftEntityIdSchema.safeParse(metadata.skeletonRevisionId);
    if (!revision.success) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_INVALID',
        'The persisted continuation Skeleton revision identity is invalid.',
      );
    }
    const resolved = this.resolveChapter(projectId, chapterId, {
      sourceType: 'skeleton_candidate',
      selectedSkeletonCandidateId: original.sourceId,
      expectedSkeletonRevisionId: revision.data,
      acknowledgeStaleSource:
        'acknowledgedStaleSource' in metadata && metadata.acknowledgedStaleSource === true,
    });
    if (resolved.inputSources[0]?.contentHash !== original.contentHash) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_STALE',
        'The original Skeleton content no longer matches the saved partial output.',
      );
    }
    return resolved;
  }

  #resolveCandidateRepair(
    projectId: string,
    chapterId: string,
    draft: DraftSnapshot,
    anchor: CandidateRewriteAnchor,
  ): ResolvedRewriteSource {
    const candidate = this.#candidates.get({
      projectId,
      chapterId,
      candidateId: anchor.candidateId,
    });
    if (
      candidate.candidateType === 'skeleton' ||
      candidate.status !== 'pending' ||
      candidate.completeness !== 'complete'
    ) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_INVALID',
        'Only pending complete Prose Candidates can be repaired.',
      );
    }
    if (
      candidate.contentHash !== anchor.expectedCandidateHash ||
      candidate.baseDraftId !== draft.draftId ||
      candidate.baseDraftRevision !== draft.revision
    ) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_STALE',
        'The repair Candidate or its original Draft baseline changed.',
      );
    }
    const block = candidate.blocks.find(
      (item) => item.candidateBlockId === anchor.candidateBlockId,
    );
    if (!block || block.contentHash !== anchor.expectedBlockHash) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_STALE',
        'The repair Candidate block no longer matches the anchor.',
      );
    }
    if (
      draft.blocks.some(
        (item) =>
          item.locked &&
          (item.logicalBlockId === block.logicalBlockId ||
            block.sourceLogicalBlockIds.includes(item.logicalBlockId)),
      )
    ) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_LOCKED',
        'Candidate repair cannot change locked Draft content.',
      );
    }
    if (
      anchor.selectionStart < 0 ||
      anchor.selectionStart >= anchor.selectionEnd ||
      anchor.selectionEnd > block.text.length ||
      anchor.selectionEnd - anchor.selectionStart > 200_000 ||
      !noSplitSurrogate(block.text, anchor.selectionStart) ||
      !noSplitSurrogate(block.text, anchor.selectionEnd)
    ) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_INVALID',
        'The repair selection is outside a Unicode text boundary.',
      );
    }
    const selected = block.text.slice(anchor.selectionStart, anchor.selectionEnd);
    if (sha256(selected) !== anchor.selectedTextHash) {
      throw new GenerationSourceResolverError(
        'GENERATION_SOURCE_STALE',
        'The repair selection text changed.',
      );
    }
    return {
      sourceVersionId: candidate.sourceVersionId,
      candidateType: candidate.candidateType,
      sourceText: selected,
      inputSources: [
        {
          sourceType: 'candidate',
          sourceId: candidate.candidateId,
          sourceOrder: 0,
          contentHash: candidate.contentHash,
          metadata: { repairRange: anchor },
        },
      ],
      sourceMappings: candidate.blocks.map((item, sourceOrder) => ({
        mappingType: 'rewrite',
        sourceUnitId: item.candidateBlockId,
        sourceOrder,
        sourceCandidateId: candidate.candidateId,
        sourceBlockIds: [item.candidateBlockId],
        ...(item.candidateBlockId === anchor.candidateBlockId ? { rangeAnchor: anchor } : {}),
      })),
      buildBlocks: (replacement) =>
        candidate.blocks.map((item) => {
          const text =
            item.candidateBlockId === anchor.candidateBlockId
              ? item.text.slice(0, anchor.selectionStart) +
                normalizeDraftText(replacement) +
                item.text.slice(anchor.selectionEnd)
              : item.text;
          // Persistence normalizes Unicode and line endings. Do not let a
          // combining character at an edit boundary rewrite an untouched prefix.
          if (normalizeDraftText(text) !== text) {
            throw new GenerationSourceResolverError(
              'GENERATION_SOURCE_INVALID',
              'Candidate repair would alter text outside its selected Unicode range.',
            );
          }
          return {
            logicalBlockId: item.logicalBlockId,
            sourceLogicalBlockIds: item.sourceLogicalBlockIds,
            blockType: item.blockType,
            text,
            attributes: item.attributes,
            beatId: item.beatId,
            sourceBlockHash: item.sourceBlockHash,
          };
        }),
    };
  }

  resolveRewrite(
    projectId: string,
    chapterId: string,
    baseDraftId: string | null,
    baseDraftRevision: number | null,
    scope:
      | { readonly scopeType: 'selection'; readonly anchor: RewriteSelectionAnchor }
      | { readonly scopeType: 'candidate_selection'; readonly anchor: CandidateRewriteAnchor }
      | {
          readonly scopeType: 'blocks';
          readonly logicalBlockIds: readonly string[];
          readonly expectedBlockHashes: readonly string[];
        },
  ): ResolvedRewriteSource {
    return this.#workspace.readProject(projectId, (database) => {
      const draft = draftSnapshot(database, projectId, chapterId);
      if (draft.draftId !== baseDraftId || draft.revision !== baseDraftRevision) {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_STALE',
          'The Draft changed before rewrite generation started.',
        );
      }
      if (scope.scopeType === 'candidate_selection') {
        return this.#resolveCandidateRepair(projectId, chapterId, draft, scope.anchor);
      }
      if (scope.scopeType === 'selection') {
        const anchor = scope.anchor;
        if (
          anchor.projectId !== projectId ||
          anchor.chapterId !== chapterId ||
          anchor.draftId !== draft.draftId ||
          anchor.baseRevision !== draft.revision
        ) {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_STALE',
            'The rewrite selection anchor is outside the active Draft.',
          );
        }
        const index = draft.blocks.findIndex(
          (block) => block.logicalBlockId === anchor.logicalBlockId,
        );
        const { following = [], ...first } = anchor;
        const spans = [first, ...following];
        const fragments = spans.map((range, order) => {
          const block = draft.blocks[index + order];
          if (
            index < 0 ||
            !block ||
            block.logicalBlockId !== range.logicalBlockId ||
            block.contentHash !== range.expectedBlockHash
          ) {
            throw new GenerationSourceResolverError(
              'GENERATION_SOURCE_STALE',
              'The selected paragraphs changed.',
            );
          }
          if (block.locked)
            throw new GenerationSourceResolverError(
              'GENERATION_SOURCE_LOCKED',
              'Locked content cannot be rewritten.',
            );
          if (
            block.blockType === 'separator' ||
            (order > 0 && range.selectionStart !== 0) ||
            (order < spans.length - 1 && range.selectionEnd !== block.text.length)
          ) {
            throw new GenerationSourceResolverError(
              'GENERATION_SOURCE_INVALID',
              'The selection must be contiguous.',
            );
          }
          return anchoredText(block.text, block.logicalBlockId, block.contentHash, range);
        });
        return {
          sourceText: fragments.join('\n\n'),
          inputSources: spans.map((range, sourceOrder) => ({
            sourceType: 'draft_block' as const,
            sourceId: range.logicalBlockId,
            sourceOrder,
            contentHash: range.expectedBlockHash,
            metadata: {
              selectionStart: range.selectionStart,
              selectionEnd: range.selectionEnd,
              selectedTextHash: range.selectedTextHash,
            },
          })),
          sourceMappings: spans.map((range, sourceOrder) => ({
            mappingType: 'rewrite' as const,
            sourceUnitId: range.logicalBlockId,
            sourceOrder,
            sourceBlockIds: [range.logicalBlockId],
            keepCurrentDraft: true,
            rangeAnchor: range,
          })),
          buildBlocks: (replacement) => {
            const paragraphs =
              spans.length === 1 ? [replacement] : replacement.trim().split(/\n\s*\n/u);
            if (!replacement.trim() || paragraphs.length > spans.length)
              throw new GenerationSourceResolverError(
                'GENERATION_SOURCE_INVALID',
                'Rewrite paragraph count exceeds the selected range.',
              );
            return draft.blocks.flatMap((block, position) => {
              const order = position - index;
              const range = spans[order];
              if (!range) return [blockInput(block)];
              if (order >= paragraphs.length) return [];
              const last = spans[spans.length - 1]!;
              const suffix =
                order === paragraphs.length - 1
                  ? draft.blocks[index + spans.length - 1]!.text.slice(last.selectionEnd)
                  : '';
              return [
                blockInput(
                  block,
                  block.text.slice(0, range.selectionStart) + paragraphs[order]! + suffix,
                ),
              ];
            });
          },
        };
      }

      const selected = scope.logicalBlockIds.map((logicalBlockId, index) => {
        const block = draft.blocks.find((candidate) => candidate.logicalBlockId === logicalBlockId);
        if (!block || block.contentHash !== scope.expectedBlockHashes[index]) {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_STALE',
            'A structural rewrite source block changed.',
          );
        }
        if (block.locked) {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_LOCKED',
            'Locked content cannot be rewritten.',
          );
        }
        return block;
      });
      return {
        sourceText: selected.map((block) => block.text).join('\n\n'),
        inputSources: selected.map((block, index) => ({
          sourceType: 'draft_block',
          sourceId: block.logicalBlockId,
          sourceOrder: index,
          contentHash: block.contentHash,
        })),
        sourceMappings: selected.map((block, index) => ({
          mappingType: 'rewrite',
          sourceUnitId: block.logicalBlockId,
          sourceOrder: index,
          sourceBlockIds: [block.logicalBlockId],
          keepCurrentDraft: true,
        })),
        buildBlocks: (replacement) => {
          const paragraphs = replacement
            .split(/\n\s*\n/u)
            .map((text) => text.trim())
            .filter(Boolean);
          if (paragraphs.length === 0) {
            throw new GenerationSourceResolverError(
              'GENERATION_SOURCE_INVALID',
              'The structural rewrite returned no prose.',
            );
          }
          const selectedIds = new Set(scope.logicalBlockIds);
          const firstIndex = draft.blocks.findIndex((block) =>
            selectedIds.has(block.logicalBlockId),
          );
          return draft.blocks.flatMap((block, index) => {
            if (!selectedIds.has(block.logicalBlockId)) return [blockInput(block)];
            if (index !== firstIndex) return [];
            return paragraphs.map((text, paragraphIndex) => ({
              ...(paragraphIndex === 0
                ? blockInput(block, text)
                : {
                    blockType: 'paragraph' as const,
                    text,
                    attributes: {},
                    sourceLogicalBlockIds: [...scope.logicalBlockIds],
                  }),
            }));
          });
        },
      };
    });
  }

  resolveMerge(
    projectId: string,
    chapterId: string,
    mapping: MergeSourceMapping,
  ): ResolvedMergeSource {
    return this.#workspace.readProject(projectId, (database) => {
      const draft = draftSnapshot(database, projectId, chapterId);
      const sources: Array<{ candidateId: string; text: string }> = [];
      const inputSources: GenerationInputSourceInput[] = [];
      const sourceMappings: GenerationCandidateSourceMappingInput[] = [];
      const draftById = new Map(draft.blocks.map((block) => [block.logicalBlockId, block]));
      const sourceClaims = new Map<
        string,
        Array<{ readonly start: number; readonly end: number }>
      >();
      const claimSources = (
        sourceIdentity: string,
        sourceBlockIds: readonly string[],
        rangeAnchor?: MergeRangeAnchor,
      ): void => {
        if (rangeAnchor && sourceBlockIds.length !== 1) {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_INVALID',
            'A controlled merge range must select exactly one source block.',
          );
        }
        for (const sourceBlockId of sourceBlockIds) {
          const key = `${sourceIdentity}:${sourceBlockId}`;
          const range = rangeAnchor
            ? { start: rangeAnchor.selectionStart, end: rangeAnchor.selectionEnd }
            : { start: 0, end: Number.POSITIVE_INFINITY };
          const existing = sourceClaims.get(key) ?? [];
          if (existing.some((item) => range.start < item.end && item.start < range.end)) {
            throw new GenerationSourceResolverError(
              'GENERATION_SOURCE_INVALID',
              'Merge source blocks and controlled ranges cannot overlap.',
            );
          }
          existing.push(range);
          sourceClaims.set(key, existing);
        }
      };

      const appendDraftSource = (
        sourceUnitId: string,
        sourceOrder: number,
        sourceBlockIds: readonly string[],
        rangeAnchor?: MergeRangeAnchor,
        sceneBeatId?: string,
      ): void => {
        const blocks = sourceBlockIds.map((id) => draftById.get(id));
        if (blocks.length === 0 || blocks.some((block) => !block)) {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_NOT_FOUND',
            'A current Draft source block was not found.',
          );
        }
        claimSources(`draft:${draft.draftId}`, sourceBlockIds, rangeAnchor);
        const text = rangeAnchor
          ? (() => {
              const block = blocks.find(
                (item) => item!.logicalBlockId === rangeAnchor.logicalBlockId,
              );
              if (!block) {
                throw new GenerationSourceResolverError(
                  'GENERATION_SOURCE_NOT_FOUND',
                  'The anchored current Draft block was not selected for merge.',
                );
              }
              return anchoredText(block.text, block.logicalBlockId, block.contentHash, rangeAnchor);
            })()
          : blocks.map((block) => block!.text).join('\n\n');
        sources.push({ candidateId: draft.draftId, text });
        inputSources.push({
          sourceType: 'current_draft',
          sourceId: sourceUnitId,
          sourceOrder,
          contentHash: sha256(text),
        });
        sourceMappings.push({
          mappingType: mapping.mappingType,
          sourceUnitId,
          sourceOrder,
          sourceBlockIds,
          keepCurrentDraft: true,
          ...(sceneBeatId === undefined ? {} : { sceneBeatId }),
          ...(rangeAnchor === undefined ? {} : { rangeAnchor }),
        });
      };

      const appendCandidateSource = (
        sourceUnitId: string,
        sourceOrder: number,
        candidateId: string,
        sourceBlockIds: readonly string[],
        rangeAnchor?: MergeRangeAnchor,
        sceneBeatId?: string,
      ): void => {
        const candidate = this.#candidates.get({ projectId, chapterId, candidateId });
        if (candidate.candidateType === 'skeleton' || candidate.status === 'discarded') {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_INVALID',
            'Only available Prose Candidates can participate in merge.',
          );
        }
        const selected = sourceBlockIds.map((id) =>
          candidate.blocks.find((block) => block.candidateBlockId === id),
        );
        if (selected.some((block) => !block)) {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_NOT_FOUND',
            'A Candidate source block was not found.',
          );
        }
        claimSources(`candidate:${candidateId}`, sourceBlockIds, rangeAnchor);
        const text = rangeAnchor
          ? (() => {
              const block = selected.find(
                (item) => item!.logicalBlockId === rangeAnchor.logicalBlockId,
              );
              if (!block) {
                throw new GenerationSourceResolverError(
                  'GENERATION_SOURCE_NOT_FOUND',
                  'The anchored Candidate block was not selected for merge.',
                );
              }
              return anchoredText(block.text, block.logicalBlockId, block.contentHash, rangeAnchor);
            })()
          : selected.map((block) => block!.text).join('\n\n');
        sources.push({ candidateId, text });
        inputSources.push({
          sourceType: 'candidate',
          sourceId: candidateId,
          sourceOrder,
          contentHash: candidate.contentHash,
        });
        sourceMappings.push({
          mappingType: mapping.mappingType,
          sourceUnitId,
          sourceOrder,
          sourceCandidateId: candidateId,
          sourceBlockIds,
          ...(sceneBeatId === undefined ? {} : { sceneBeatId }),
          ...(rangeAnchor === undefined ? {} : { rangeAnchor }),
        });
      };

      if (mapping.mappingType === 'beat') {
        if (new Set(mapping.units.map((unit) => unit.sceneBeatId)).size !== mapping.units.length) {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_INVALID',
            'Each SceneBeat can appear only once in a merge mapping.',
          );
        }
        const beats = sceneBeats(
          database,
          projectId,
          chapterId,
          mapping.units.map((unit) => unit.sceneBeatId),
        );
        const beatIds = new Set(beats.map((beat) => beat.id));
        for (const [index, unit] of mapping.units.entries()) {
          if (!beatIds.has(unit.sceneBeatId)) {
            throw new GenerationSourceResolverError(
              'GENERATION_SOURCE_NOT_FOUND',
              'A merge SceneBeat was not found.',
            );
          }
          if (unit.keepCurrentDraft) {
            const linked = sqliteResult<
              Array<{
                readonly logicalBlockId: string;
              }>
            >(
              database
                .prepare(
                  `SELECT block.logical_block_id AS logicalBlockId
                   FROM scene_beat_block_links link
                   JOIN draft_blocks block ON block.id = link.draft_block_id
                  WHERE link.scene_beat_id = ? AND block.draft_id = ?
                  ORDER BY block.order_key, block.id`,
                )
                .all(unit.sceneBeatId, draft.draftId),
            );
            appendDraftSource(
              unit.sceneBeatId,
              index,
              linked.map((row) => row.logicalBlockId),
              undefined,
              unit.sceneBeatId,
            );
          } else {
            appendCandidateSource(
              unit.sceneBeatId,
              index,
              unit.sourceCandidateId!,
              unit.sourceBlockIds,
              undefined,
              unit.sceneBeatId,
            );
          }
        }
      } else {
        if (new Set(mapping.units.map((unit) => unit.order)).size !== mapping.units.length) {
          throw new GenerationSourceResolverError(
            'GENERATION_SOURCE_INVALID',
            'Segment merge source order values must be unique.',
          );
        }
        const ordered = [...mapping.units].sort(
          (left, right) =>
            left.order - right.order || left.segmentId.localeCompare(right.segmentId),
        );
        for (const unit of ordered) {
          if (unit.sourceType === 'candidate') {
            appendCandidateSource(
              unit.segmentId,
              unit.order,
              unit.candidateId,
              unit.sourceBlockIds,
              unit.rangeAnchor,
            );
          } else {
            appendDraftSource(unit.segmentId, unit.order, unit.sourceBlockIds, unit.rangeAnchor);
          }
        }
      }
      if (sources.length < 2) {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_INVALID',
          'Merge requires at least two explicit source units.',
        );
      }
      return { sources, inputSources, sourceMappings };
    });
  }

  resolveFinalVersion(
    projectId: string,
    chapterId: string,
    sourceVersionId: string,
    reviewSnapshot = false,
  ): ResolvedFinalVersionSource {
    return this.#workspace.readProject(projectId, (database) => {
      const version = database
        .prepare(
          `SELECT version.id AS versionId, version.content_hash AS contentHash
             FROM versions version
             JOIN chapters chapter ON chapter.id = version.chapter_id
             JOIN volumes volume ON volume.id = chapter.volume_id
            WHERE version.id = ? AND chapter.id = ? AND volume.project_id = ?
              AND (chapter.final_version_id = version.id OR ? = 1)
              AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL`,
        )
        .get(sourceVersionId, chapterId, projectId, reviewSnapshot ? 1 : 0) as
        { readonly versionId: string; readonly contentHash: string } | undefined;
      if (!version) {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_NOT_FOUND',
          'Only the chapter current Final Version can be used for this operation.',
        );
      }
      const blocks = sqliteResult<
        Array<{
          readonly logicalBlockId: string;
          readonly content: string;
          readonly contentHash: string;
        }>
      >(
        database
          .prepare(
            `SELECT logical_block_id AS logicalBlockId, text AS content,
                  content_hash AS contentHash
             FROM version_blocks
            WHERE version_id = ?
            ORDER BY order_key, logical_block_id`,
          )
          .all(sourceVersionId),
      );
      if (
        blocks.length === 0 ||
        blocks.some((block) => !/^[0-9a-f]{64}$/u.test(block.contentHash))
      ) {
        throw new GenerationSourceResolverError(
          'GENERATION_SOURCE_INVALID',
          'The Final Version has no valid persisted body blocks.',
        );
      }
      return {
        versionId: version.versionId,
        blocks,
        inputSources: [
          {
            sourceType: 'version',
            sourceId: version.versionId,
            sourceOrder: 0,
            contentHash: version.contentHash,
            metadata: {
              ...(reviewSnapshot ? { reviewSnapshot: true } : { final: true }),
              blockCount: blocks.length,
            },
          },
        ],
      };
    });
  }
}
