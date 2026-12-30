import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import {
  RequiredBeatSchema,
  type CandidateReviewPromptInput,
  type ProseCandidateDocument,
} from '@worldforge/contracts';

import {
  readSelectedSkeletonPayload,
  type ReviewInputSource,
} from './candidate-structure-review.js';
import { sqliteResult } from './database/sqlite-result.js';
import { stableJson } from './stable-json.js';
import { authoritativeSemanticDigest } from './validation/validation-model.js';

export const CANDIDATE_REVIEW_PROMPT_ID = 'worldforge.candidate-review';
type SelectedPlan = CandidateReviewPromptInput['selectedPlans'][number];

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function candidateReviewAuthorityHash(
  database: DatabaseSync,
  projectId: string,
  chapterId: string,
): string {
  // Existing semantic revision covers all authoritative facts and state. Add
  // the direct planning, final-version and writing-style inputs not covered by
  // that revision, without persisting a second source of truth.
  const rows = (sql: string, ...args: string[]) =>
    database
      .prepare(sql)
      .all(...args)
      .map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            typeof value === 'bigint' ? value.toString() : value,
          ]),
        ),
      );
  return hash(
    stableJson({
      canon: authoritativeSemanticDigest(database, projectId),
      brief: rows('SELECT * FROM project_briefs WHERE project_id = ?', projectId),
      scenes: rows(
        'SELECT * FROM scene_beats WHERE project_id = ? AND chapter_id = ? ORDER BY id',
        projectId,
        chapterId,
      ),
      sceneEntities: rows(
        `SELECT relation.* FROM scene_beat_entities relation
        JOIN scene_beats beat ON beat.id = relation.scene_beat_id
        WHERE relation.project_id = ? AND beat.chapter_id = ?
        ORDER BY relation.scene_beat_id, relation.role, relation.entity_id`,
        projectId,
        chapterId,
      ),
      story: rows(
        `SELECT chapter.id, chapter.title, chapter.order_key, chapter.status,
              chapter.final_version_id, chapter.deleted_at, volume.id AS volumeId,
              volume.order_key AS volumeOrder, volume.deleted_at AS volumeDeleted,
              chapter.target_word_min, chapter.target_word_max
         FROM chapters chapter JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE volume.project_id = ? ORDER BY volume.id, chapter.id`,
        projectId,
      ),
      draft: rows(
        `SELECT draft.id, draft.revision FROM drafts draft JOIN chapters chapter
        ON chapter.active_draft_id = draft.id JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE chapter.id = ? AND volume.project_id = ?`,
        chapterId,
        projectId,
      ),
      settings: rows(
        "SELECT value_json, updated_at FROM project_settings WHERE setting_key = 'longform.ai'",
      ),
    }),
  );
}

function selectedPlan(source: ReviewInputSource, label: string, content: string): SelectedPlan {
  return {
    evidenceId: `selected-plan:${source.sourceId}:${source.contentHash}`,
    label,
    content,
  };
}

function metadata(source: ReviewInputSource): Readonly<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(source.metadataJson);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return Object.fromEntries(Object.entries(parsed));
}

export function readCandidateSelectedPlans(
  database: DatabaseSync,
  candidate: Pick<
    ProseCandidateDocument,
    'candidateId' | 'generationRunId' | 'projectId' | 'chapterId'
  >,
): SelectedPlan[] {
  let runId = candidate.generationRunId;
  const visited = new Set([candidate.candidateId]);
  for (let depth = 0; runId && depth < 64; depth++) {
    const run = database
      .prepare(
        'SELECT run_type AS runType FROM generation_runs WHERE id = ? AND project_id = ? AND chapter_id = ?',
      )
      .get(runId, candidate.projectId, candidate.chapterId);
    if (!run) return [];
    const sources = sqliteResult<ReviewInputSource[]>(
      database
        .prepare(
          `SELECT source_type AS sourceType, source_id AS sourceId, content_hash AS contentHash,
              metadata_json AS metadataJson FROM generation_input_sources
        WHERE run_id = ? ORDER BY source_order, source_id`,
        )
        .all(runId),
    );
    if (run.runType === 'rewrite') {
      const parents = sources.filter((source) => source.sourceType === 'candidate');
      const parent = parents.length === 1 ? parents[0] : undefined;
      if (!parent || !parent.contentHash || visited.has(parent.sourceId)) return [];
      visited.add(parent.sourceId);
      const previous = database
        .prepare(
          `SELECT candidate.generation_run_id AS runId, candidate.content_hash AS contentHash
           FROM candidates candidate JOIN chapters chapter ON chapter.id = candidate.chapter_id
           JOIN volumes volume ON volume.id = chapter.volume_id
          WHERE candidate.id = ? AND candidate.chapter_id = ? AND volume.project_id = ?
            AND candidate.candidate_type <> 'skeleton'`,
        )
        .get(parent.sourceId, candidate.chapterId, candidate.projectId);
      if (
        !previous ||
        previous.contentHash !== parent.contentHash ||
        typeof previous.runId !== 'string'
      ) {
        return [];
      }
      runId = previous.runId;
      continue;
    }
    if (run.runType !== 'chapter') return [];
    const plans: SelectedPlan[] = [];
    for (const source of sources) {
      if (source.sourceType === 'skeleton_candidate') {
        const payload = readSelectedSkeletonPayload(
          database,
          source,
          candidate.projectId,
          candidate.chapterId,
        );
        if (payload)
          plans.push(selectedPlan(source, '生成时选定的完整章节骨架', JSON.stringify(payload)));
      } else if (source.sourceType === 'scene_beat' && source.contentHash) {
        const beat = RequiredBeatSchema.safeParse(metadata(source).reviewPlan);
        if (beat.success && hash(JSON.stringify(beat.data)) === source.contentHash) {
          plans.push(selectedPlan(source, '生成时选定的场景', JSON.stringify(beat.data)));
        }
      } else if (source.sourceType === 'chapter_goal' && source.contentHash) {
        const goal = metadata(source).chapterGoal;
        if (typeof goal === 'string' && hash(goal) === source.contentHash) {
          plans.push(selectedPlan(source, '生成时确认的章节目标', goal));
        }
      }
    }
    return plans;
  }
  return [];
}

export function assertCandidateReviewSource(
  database: DatabaseSync,
  input: {
    readonly projectId: string;
    readonly chapterId: string;
    readonly candidateId: string;
    readonly candidateHash: string;
    readonly authorityHash: string;
  },
): void {
  const row = database
    .prepare(
      `SELECT candidate.status, candidate.candidate_type AS candidateType,
            candidate.content_hash AS contentHash
       FROM candidates candidate JOIN chapters chapter ON chapter.id = candidate.chapter_id
       JOIN volumes volume ON volume.id = chapter.volume_id
      WHERE candidate.id = ? AND candidate.chapter_id = ? AND volume.project_id = ?
        AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL`,
    )
    .get(input.candidateId, input.chapterId, input.projectId);
  if (
    row?.status !== 'pending' ||
    row.candidateType === 'skeleton' ||
    row.contentHash !== input.candidateHash ||
    candidateReviewAuthorityHash(database, input.projectId, input.chapterId) !== input.authorityHash
  ) {
    throw Object.assign(new Error('The candidate or its review authority changed.'), {
      code: 'CANDIDATE_BASE_CONFLICT_002',
      retryable: false,
    });
  }
}
