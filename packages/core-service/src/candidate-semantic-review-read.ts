import type { DatabaseSync } from 'node:sqlite';

import {
  CandidateSemanticReviewSchema,
  type CandidateSemanticReview,
  type ProseCandidateDocument,
} from '@worldforge/contracts';

import { candidateReviewAuthorityHash } from './candidate-semantic-context.js';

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
      candidateReviewAuthorityHash(database, candidate.projectId, candidate.chapterId) ===
        row.authorityHash
        ? 'current'
        : 'stale',
  });
}
