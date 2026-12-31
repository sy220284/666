import type { DatabaseSync } from 'node:sqlite';

import {
  CandidateSemanticReviewSchema,
  ChapterWorkflowRecordSchema,
  type CandidateSemanticReview,
  type ProseCandidateDocument,
} from '@worldforge/contracts';

import { candidateReviewAuthorityHash } from './candidate-semantic-context.js';

// Queue reviews are advisory. An earlier discarded, adopted or changed candidate
// invalidates the later review without changing either draft or the stored receipt.
export function earlierQueueResultsCurrent(
  database: DatabaseSync,
  projectId: string,
  runId: string,
) {
  const meta = database
    .prepare(
      `SELECT json_extract(metadata_json,'$.__chapterWorkflow') AS record FROM generation_input_sources
   WHERE run_id=? AND source_type='scope' AND json_type(metadata_json,'$.__chapterWorkflow.queue')='object'`,
    )
    .get(runId);
  if (!meta) return true;
  const record = ChapterWorkflowRecordSchema.parse(JSON.parse(String(meta.record)));
  if (!record.queue) return false;
  const index = record.queue.entries.findIndex((step) => step.workflowId === record.workflowId);
  return (
    index >= 0 &&
    record.queue.entries
      .slice(0, index)
      .filter((e) => e.chapterId !== record.queue?.skipChapterId)
      .every((step) =>
        Boolean(
          database
            .prepare(
              `SELECT 1 FROM generation_input_sources s
 JOIN candidate_semantic_reviews r ON r.run_id=s.run_id JOIN candidates c ON c.id=r.candidate_id
 JOIN chapters ch ON ch.id=c.chapter_id JOIN drafts d ON d.id=ch.active_draft_id
 WHERE s.source_type='scope' AND s.source_id=? AND r.project_id=? AND r.chapter_id=? AND c.chapter_id=r.chapter_id
 AND c.status='pending' AND c.content_hash=r.candidate_hash AND d.id=? AND d.revision=? AND ch.deleted_at IS NULL`,
            )
            .get(step.workflowId, projectId, step.chapterId, step.draftId, step.revision),
        ),
      )
  );
}

export function readCandidateSemanticReview(
  database: DatabaseSync,
  candidate: Pick<
    ProseCandidateDocument,
    'candidateId' | 'projectId' | 'chapterId' | 'contentHash' | 'status'
  >,
): CandidateSemanticReview | undefined {
  const row = database
    .prepare(
      `SELECT review.run_id AS runId, review.candidate_hash AS candidateHash,
            review.authority_hash AS authorityHash, review.review_json AS reviewJson,
            review.reviewed_at AS reviewedAt
       FROM candidate_semantic_reviews review JOIN generation_runs run ON run.id = review.run_id
      WHERE review.project_id = ? AND review.chapter_id = ? AND review.candidate_id = ?
        AND run.status = 'succeeded' AND run.prompt_id = 'worldforge.candidate-review'
      ORDER BY review.rowid DESC LIMIT 1`,
    )
    .get(candidate.projectId, candidate.chapterId, candidate.candidateId);
  if (!row) return undefined;
  const review: unknown = JSON.parse(String(row.reviewJson));
  if (!review || typeof review !== 'object' || Array.isArray(review)) {
    throw new Error('Invalid candidate semantic review result.');
  }
  return CandidateSemanticReviewSchema.parse({
    ...review,
    runId: row.runId,
    candidateId: candidate.candidateId,
    candidateHash: row.candidateHash,
    reviewedAt: row.reviewedAt,
    freshness:
      candidate.status === 'pending' &&
      candidate.contentHash === row.candidateHash &&
      earlierQueueResultsCurrent(database, candidate.projectId, String(row.runId)) &&
      candidateReviewAuthorityHash(database, candidate.projectId, candidate.chapterId) ===
        row.authorityHash
        ? 'current'
        : 'stale',
  });
}
