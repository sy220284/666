import { webNovelReviewScope } from '../web-novel.js';
import type { DatabaseSync } from 'node:sqlite';

import {
  CandidateReviewOutputSchema,
  CandidateSemanticReviewSchema,
  type CandidateReviewOutput,
  type CandidateReviewPromptInput,
  type ConstraintPackage,
} from '@worldforge/contracts';

import { readCandidateDocument } from '../candidate-state.js';
import {
  assertCandidateReviewSource,
  CANDIDATE_REVIEW_PROMPT_ID,
  readCandidateSelectedPlans,
} from '../candidate-semantic-context.js';
import { stableJson } from '../stable-json.js';
import { groundReviewIssue } from '../validation/semantic-evidence.js';
import { ValidationServiceError } from '../validation/validation-model.js';
import { isValidationExceptionActive } from '../validation/validation-exception-policy.js';
import { auditSources, type GenerationUsage } from './run-repository.js';

export interface CompleteCandidateSemanticReviewInput {
  readonly projectId: string;
  readonly chapterId: string;
  readonly runId: string;
  readonly candidateId: string;
  readonly candidateHash: string;
  readonly authorityHash: string;
  readonly constraints: ConstraintPackage;
  readonly selectedPlans: CandidateReviewPromptInput['selectedPlans'];
  readonly output: CandidateReviewOutput;
  readonly usage?: GenerationUsage;
}

function invalid(message: string): never {
  throw Object.assign(new Error(message), { code: 'AI_OUTPUT_INVALID_008', retryable: false });
}

function validUtf16Boundary(text: string, position: number): boolean {
  if (position <= 0 || position >= text.length) return true;
  const previous = text.charCodeAt(position - 1);
  const following = text.charCodeAt(position);
  return !(previous >= 0xd800 && previous <= 0xdbff && following >= 0xdc00 && following <= 0xdfff);
}

export function completeCandidateSemanticReview(
  database: DatabaseSync,
  raw: CompleteCandidateSemanticReviewInput,
  now: string,
): void {
  const output = CandidateReviewOutputSchema.parse(raw.output);
  assertCandidateReviewSource(database, raw);
  const run = database
    .prepare(
      `SELECT run.status, run.prompt_id AS promptId, run.prompt_version AS promptVersion,
            input.content_hash AS candidateHash, input.metadata_json AS metadataJson,
            packet.constraint_hash AS constraintHash, packet.sources_json AS sourcesJson
       FROM generation_runs run
       JOIN generation_input_sources input ON input.run_id = run.id
       JOIN generation_constraint_packages packet ON packet.run_id = run.id
      WHERE run.id = ? AND run.project_id = ? AND run.chapter_id = ?
        AND run.run_type = 'validate' AND input.source_type = 'candidate' AND input.source_id = ?`,
    )
    .get(raw.runId, raw.projectId, raw.chapterId, raw.candidateId);
  if (
    !run ||
    (run.status !== 'queued' && run.status !== 'running') ||
    run.promptId !== CANDIDATE_REVIEW_PROMPT_ID ||
    Number(run.promptVersion) !== 1 ||
    run.candidateHash !== raw.candidateHash ||
    run.constraintHash !== raw.constraints.constraintHash
  ) {
    invalid('Candidate review completion does not match an active review run.');
  }
  const metadata: unknown = JSON.parse(String(run.metadataJson));
  if (
    !metadata ||
    typeof metadata !== 'object' ||
    !('authorityHash' in metadata) ||
    metadata.authorityHash !== raw.authorityHash
  ) {
    invalid('Candidate review authority snapshot does not match.');
  }
  const candidate = readCandidateDocument(database, raw);
  if (candidate.contentHash !== raw.candidateHash)
    invalid('Candidate review content no longer matches.');
  if (
    stableJson(readCandidateSelectedPlans(database, candidate)) !== stableJson(raw.selectedPlans)
  ) {
    invalid('The selected generation plan no longer matches.');
  }
  const auditedSources = auditSources(raw.constraints, true);
  if (stableJson(auditedSources) !== stableJson(JSON.parse(String(run.sourcesJson)))) {
    invalid('Candidate review evidence is outside its recorded context.');
  }
  const selectedPlanSources = raw.selectedPlans.map((plan) => ({
    id: plan.evidenceId,
    sourceType: 'selected_plan',
    sourceId: plan.evidenceId,
    temporalStatus: 'current',
    chapterId: raw.chapterId,
    requiredReviewScene: true,
  }));
  const blocks = new Map(
    candidate.blocks.map((block) => [
      block.candidateBlockId,
      { logicalBlockId: block.candidateBlockId, text: block.text },
    ]),
  );
  const inScope = webNovelReviewScope(auditedSources);
  const issues = output.issues.flatMap((issue) => {
    if (!inScope(issue.type)) return [];
    const grounded = (() => {
      try {
        return groundReviewIssue(
          {
            ...issue,
            ...(issue.candidateBlockId ? { logicalBlockId: issue.candidateBlockId } : {}),
          },
          { sourceId: candidate.candidateId, chapterId: raw.chapterId },
          blocks,
          [...auditedSources, ...selectedPlanSources],
        );
      } catch (error) {
        if (error instanceof ValidationServiceError && error.code === 'VALIDATION_INVALID')
          invalid(error.message);
        throw error;
      }
    })();
    const block = issue.candidateBlockId ? blocks.get(issue.candidateBlockId) : undefined;
    if (
      grounded.rangeHint &&
      (!block ||
        !validUtf16Boundary(block.text, grounded.rangeHint.start) ||
        !validUtf16Boundary(block.text, grounded.rangeHint.end))
    )
      invalid('Candidate review quote splits a Unicode character.');
    if (
      isValidationExceptionActive(database, raw.projectId, raw.chapterId, {
        issueType: issue.type,
        evidenceIds: issue.evidenceIds,
        entityIds: grounded.entityIds,
      })
    )
      return [];
    return [
      {
        ...issue,
        rangeHint: grounded.rangeHint,
        currentEvidenceIds: [...grounded.currentEvidenceIds],
        conflictEvidenceIds: [...grounded.conflictEvidenceIds],
      },
    ];
  });
  const cited = new Set(issues.flatMap((issue) => issue.evidenceIds));
  const sources = Object.values(raw.constraints.sections).flat();
  const unique = new Map<string, { evidenceId: string; label: string; excerpt: string }>();
  for (const source of sources) {
    for (const id of [source.id, source.sourceId]) {
      if (cited.has(id))
        unique.set(id, {
          evidenceId: id,
          label: source.label,
          excerpt: source.content.slice(0, 2_000),
        });
    }
  }
  for (const plan of raw.selectedPlans) {
    if (cited.has(plan.evidenceId))
      unique.set(plan.evidenceId, {
        evidenceId: plan.evidenceId,
        label: plan.label,
        excerpt: plan.content.slice(0, 2_000),
      });
  }
  for (const block of candidate.blocks) {
    if (cited.has(block.candidateBlockId))
      unique.set(block.candidateBlockId, {
        evidenceId: block.candidateBlockId,
        label: '建议稿原文',
        excerpt: block.text.slice(0, 2_000),
      });
  }
  if (cited.has(candidate.candidateId)) {
    unique.set(candidate.candidateId, {
      evidenceId: candidate.candidateId,
      label: '建议稿全文范围',
      excerpt: candidate.blocks
        .map((block) => block.text)
        .join('\n')
        .slice(0, 2_000),
    });
  }
  const evidence = [...unique.values()];
  if (evidence.length > 1_000) invalid('Candidate review exceeds its evidence snapshot budget.');
  const review = CandidateSemanticReviewSchema.parse({
    runId: raw.runId,
    candidateId: raw.candidateId,
    candidateHash: raw.candidateHash,
    reviewedAt: now,
    freshness: 'current',
    issues,
    evidence,
  });
  database
    .prepare(
      `INSERT INTO candidate_semantic_reviews(run_id, project_id, chapter_id, candidate_id,
      candidate_hash, authority_hash, review_json, reviewed_at) VALUES(?,?,?,?,?,?,?,?)`,
    )
    .run(
      raw.runId,
      raw.projectId,
      raw.chapterId,
      raw.candidateId,
      raw.candidateHash,
      raw.authorityHash,
      JSON.stringify({ issues: review.issues, evidence: review.evidence }),
      now,
    );
  database
    .prepare(
      `INSERT INTO generation_result_refs(run_id,result_type,result_id,candidate_kind,created_at)
      VALUES(?,'candidate_semantic_review',?,NULL,?)`,
    )
    .run(raw.runId, raw.runId, now);
  const terminal = database
    .prepare(
      `UPDATE generation_runs SET status = 'succeeded', stage = 'completed',
      input_tokens = ?, output_tokens = ?, error_code = NULL, retryable = NULL,
      partial_status = 'unavailable', finished_at = ?
      WHERE id = ? AND project_id = ? AND status IN ('queued','running')`,
    )
    .run(
      raw.usage?.inputTokens ?? null,
      raw.usage?.outputTokens ?? null,
      now,
      raw.runId,
      raw.projectId,
    );
  if (Number(terminal.changes) !== 1) invalid('Candidate review was cancelled before completion.');
}
