import type { DatabaseSync } from 'node:sqlite';

import {
  DraftEntityIdSchema,
  SkeletonCandidateOutputSchema,
  type CandidateBlock,
  type ProseCandidateDocument,
  type SkeletonCandidateOutput,
} from '@worldforge/contracts';

import {
  candidateSkeletonContentHash,
  candidateSkeletonPayloadHash,
} from './candidate-integrity.js';
import { sqliteResult } from './database/sqlite-result.js';

type Review = NonNullable<ProseCandidateDocument['structureReview']>;
type Beat = Pick<Review['beats'][number], 'beatId' | 'label'>;

export interface ReviewInputSource {
  readonly sourceType: string;
  readonly sourceId: string;
  readonly contentHash: string | null;
  readonly metadataJson: string;
}

export function readSelectedSkeletonPayload(
  database: DatabaseSync,
  source: ReviewInputSource,
  projectId: string,
  chapterId: string,
): SkeletonCandidateOutput | null {
  let revisionId: string;
  try {
    const metadata: unknown = JSON.parse(source.metadataJson);
    if (!metadata || typeof metadata !== 'object' || !('skeletonRevisionId' in metadata))
      return null;
    const result = DraftEntityIdSchema.safeParse(metadata.skeletonRevisionId);
    if (!result.success) return null;
    revisionId = result.data;
  } catch {
    return null;
  }
  const row = database
    .prepare(
      `SELECT revision.structured_payload_json AS payloadJson,
              revision.payload_hash AS payloadHash,
              revision.payload_schema_version AS payloadSchemaVersion
         FROM candidate_skeleton_revisions revision
         JOIN candidates candidate ON candidate.id = revision.candidate_id
         JOIN chapters chapter ON chapter.id = candidate.chapter_id
         JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE revision.id = ? AND revision.candidate_id = ?
          AND candidate.chapter_id = ? AND volume.project_id = ?`,
    )
    .get(revisionId, source.sourceId, chapterId, projectId) as
    | {
        readonly payloadJson: string;
        readonly payloadHash: string;
        readonly payloadSchemaVersion: number;
      }
    | undefined;
  if (!row || !source.contentHash) return null;
  try {
    const payload = SkeletonCandidateOutputSchema.parse(JSON.parse(row.payloadJson));
    const hash = candidateSkeletonPayloadHash(payload);
    if (
      hash !== row.payloadHash ||
      candidateSkeletonContentHash(Number(row.payloadSchemaVersion), hash) !== source.contentHash
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function reviewCandidateStructure(
  database: DatabaseSync,
  candidate: Pick<
    ProseCandidateDocument,
    'candidateType' | 'generationRunId' | 'projectId' | 'chapterId'
  >,
  blocks: readonly CandidateBlock[],
): Review | undefined {
  if (candidate.candidateType !== 'full' || !candidate.generationRunId) return undefined;
  const run = database
    .prepare(
      `SELECT output_mode AS outputMode FROM generation_runs
        WHERE id = ? AND project_id = ? AND chapter_id = ?
          AND run_type = 'chapter' AND prompt_version >= 2`,
    )
    .get(candidate.generationRunId, candidate.projectId, candidate.chapterId);
  if (run?.outputMode !== 'text' && run?.outputMode !== 'structured') return undefined;

  const sources = sqliteResult<ReviewInputSource[]>(
    database
      .prepare(
        `SELECT source_type AS sourceType, source_id AS sourceId, content_hash AS contentHash,
                metadata_json AS metadataJson
           FROM generation_input_sources
          WHERE run_id = ? ORDER BY source_order, source_id`,
      )
      .all(candidate.generationRunId),
  );
  const skeletons = sources.filter((source) => source.sourceType === 'skeleton_candidate');
  const scenes = sources.filter((source) => source.sourceType === 'scene_beat');
  const skeleton =
    skeletons.length === 1
      ? (readSelectedSkeletonPayload(
          database,
          skeletons[0]!,
          candidate.projectId,
          candidate.chapterId,
        )
          ?.beats.toSorted((left, right) => left.order - right.order)
          .map((beat) => ({ beatId: beat.beatId, label: beat.event.slice(0, 240) })) ?? null)
      : null;
  const planSource = skeleton
    ? 'selected_skeleton'
    : skeletons.length === 0 && scenes.length
      ? 'selected_scenes'
      : 'unavailable';
  const expected: Beat[] =
    skeleton ??
    (planSource === 'selected_scenes'
      ? scenes.map((source, index) => ({
          beatId: source.sourceId,
          label: `已选场景 ${index + 1}`,
        }))
      : []);
  const prose = blocks.filter(
    (block) => block.blockType === 'paragraph' || block.blockType === 'dialogue',
  );
  const links = new Set(
    prose
      .filter((block) => block.text.trim())
      .flatMap((block) => (block.beatId ? [block.beatId] : [])),
  );
  const expectedIds = new Set(expected.map((beat) => beat.beatId));

  return {
    planSource,
    outputMode: run.outputMode,
    beats: expected.map((beat) => ({
      ...beat,
      // Legacy Candidate blocks persist only UUID links. Do not pretend an
      // unmapped free-text skeleton beat is absent from the actual prose.
      state:
        run.outputMode === 'text' || !DraftEntityIdSchema.safeParse(beat.beatId).success
          ? 'unknown'
          : links.has(beat.beatId)
            ? 'linked'
            : 'missing_link',
    })),
    emptyProseBlockCount: prose.filter((block) => !block.text.trim()).length,
    unrecognizedLinkCount:
      run.outputMode === 'structured' && planSource !== 'unavailable'
        ? [...links].filter((id) => !expectedIds.has(id)).length
        : 0,
  };
}
