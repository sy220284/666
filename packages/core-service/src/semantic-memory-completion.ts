import type { DatabaseSync } from 'node:sqlite';
import {
  MemoryRecallRequestSchema,
  MemoryRecallResultSchema,
  type MemoryRecallRequest,
} from '@worldforge/contracts';
import {
  assertActive,
  readRun,
  GenerationRunServiceError,
  type GenerationUsage,
} from './generation/run-repository.js';
import {
  groundMemoryRecall,
  prepareMemoryRecall,
  MEMORY_RECALL_PROMPT_ID,
} from './semantic-memory.js';

export function completeMemoryRecall(
  db: DatabaseSync,
  input: {
    readonly projectId: string;
    readonly chapterId: string;
    readonly runId: string;
    readonly request: MemoryRecallRequest;
    readonly output: unknown;
    readonly usage: GenerationUsage;
  },
  now: string,
) {
  const request = MemoryRecallRequestSchema.parse(input.request);
  const run = readRun(db, input);
  assertActive(run);
  const snapshot = db
    .prepare(
      `SELECT content_hash AS hash FROM generation_input_sources
    WHERE run_id=? AND source_type='scope' AND source_id=?`,
    )
    .get(run.runId, input.chapterId);
  if (
    run.promptId !== MEMORY_RECALL_PROMPT_ID ||
    run.chapterId !== input.chapterId ||
    snapshot?.hash !== request.expectedSnapshotHash
  ) {
    throw new GenerationRunServiceError(
      'GENERATION_RESULT_CONFLICT',
      'The memory response does not match its approved request.',
    );
  }
  const preview = prepareMemoryRecall(db, input.projectId, input.chapterId, request);
  if (preview.snapshotHash !== request.expectedSnapshotHash) {
    throw new GenerationRunServiceError(
      'GENERATION_RESULT_CONFLICT',
      'Historical sources changed during the memory request.',
    );
  }
  const receipt = MemoryRecallResultSchema.parse({
    runId: run.runId,
    status: 'current',
    query: request.query,
    intentKey: request.intentKey,
    snapshotHash: preview.snapshotHash,
    evidence: groundMemoryRecall(preview, input.output),
  });
  db.prepare(
    `INSERT INTO semantic_memory_recalls(run_id,project_id,chapter_id,snapshot_hash,receipt_json,created_at)
    VALUES(?,?,?,?,?,?)`,
  ).run(
    run.runId,
    run.projectId,
    input.chapterId,
    preview.snapshotHash,
    JSON.stringify(receipt),
    now,
  );
  db.prepare(
    `UPDATE generation_runs SET status='succeeded',stage='completed',input_tokens=COALESCE(?,input_tokens),
    output_tokens=COALESCE(?,output_tokens),error_code=NULL,retryable=NULL,finished_at=? WHERE id=?`,
  ).run(input.usage.inputTokens ?? null, input.usage.outputTokens ?? null, now, run.runId);
  return readRun(db, input);
}
