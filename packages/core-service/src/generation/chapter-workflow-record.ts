import type { DatabaseSync } from 'node:sqlite';
import {
  ChapterWorkflowRecordSchema,
  type ChapterWorkflowRecord,
  type ProviderConfig,
  type GenerationRun,
} from '@worldforge/contracts';
import { readCandidateDocument } from '../candidate-state.js';
interface WorkflowSourceInput {
  readonly chapterWorkflow?: ChapterWorkflowRecord;
  readonly inputSources?: readonly {
    readonly sourceType: string;
    readonly sourceId: string;
    readonly contentHash?: string | null;
    readonly sourceOrder: number;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }[];
}
type WorkflowCreateInput = WorkflowSourceInput &
  Pick<
    GenerationRun,
    | 'projectId'
    | 'scopeType'
    | 'chapterId'
    | 'baseDraftId'
    | 'baseDraftRevision'
    | 'runType'
    | 'providerId'
    | 'actualModel'
  >;

const key = '__chapterWorkflow';

export function assertChapterWorkflowProvider(
  record: ChapterWorkflowRecord | undefined,
  provider: ProviderConfig,
): void {
  if (!record) return;
  const binding = record.providerBinding;
  if (
    !binding.updatedAt ||
    binding.updatedAt !== provider.updatedAt ||
    binding.protocol !== provider.protocol ||
    binding.baseUrl !== provider.baseUrl ||
    binding.model !== provider.model ||
    binding.chatgptPlan !==
      (provider.protocol === 'openai_compatible' && Boolean(provider.options.chatgptPlan))
  ) {
    throw Object.assign(new Error('The authorized writing connection changed.'), {
      code: 'COMMON_CONFLICT_003',
    });
  }
}

export function withChapterWorkflowSource<Input extends WorkflowSourceInput>(input: Input): Input {
  if (!input.chapterWorkflow) return input;
  const record = ChapterWorkflowRecordSchema.parse(input.chapterWorkflow);
  const sources = input.inputSources ?? [];
  return {
    ...input,
    inputSources: [
      ...sources,
      {
        sourceType: 'scope',
        sourceId: record.workflowId,
        sourceOrder: Math.max(-1, ...sources.map((source) => source.sourceOrder)) + 1,
        metadata: { [key]: record },
      },
    ],
  };
}

export function readChapterWorkflow(
  database: DatabaseSync,
  runId: string,
): ChapterWorkflowRecord | undefined {
  const row = database
    .prepare(
      `SELECT metadata_json AS metadata FROM generation_input_sources
    WHERE run_id = ? AND source_type = 'scope' AND json_type(metadata_json, '$.__chapterWorkflow') = 'object'`,
    )
    .get(runId);
  if (!row) return undefined;
  const parsed: unknown = JSON.parse(String(row.metadata));
  return ChapterWorkflowRecordSchema.parse(
    parsed && typeof parsed === 'object' && key in parsed ? parsed[key] : null,
  );
}

function previousReview(
  database: DatabaseSync,
  projectId: string,
  entry: { chapterId: string; workflowId: string },
) {
  return database
    .prepare(
      `SELECT r.id,r.provider_id AS provider,r.actual_model AS model FROM generation_runs r
        JOIN generation_input_sources s ON s.run_id=r.id WHERE r.project_id=? AND r.chapter_id=? AND s.source_type='scope' AND s.source_id=? AND r.status='succeeded'
        AND json_extract(s.metadata_json,'$.__chapterWorkflow.phase')='review'`,
    )
    .get(projectId, entry.chapterId, entry.workflowId);
}

export function queueExcerpt(
  database: DatabaseSync,
  projectId: string,
  record: ChapterWorkflowRecord,
) {
  const queue = record.queue;
  if (!queue?.carryPrevious) return;
  const index = queue.entries.findIndex((e) => e.workflowId === record.workflowId);
  const entry = queue.entries[index - 1];
  if (!entry || entry.chapterId === queue.skipChapterId) return;
  const review = previousReview(database, projectId, entry);
  const receipt = review && readChapterWorkflow(database, String(review.id));
  if (!receipt?.sourceCandidateId || JSON.stringify(receipt.queue) !== JSON.stringify(queue))
    return;
  const candidate = readCandidateDocument(
    database,
    { projectId, chapterId: entry.chapterId, candidateId: receipt.sourceCandidateId },
    true,
  );
  const text = candidate.blocks
    .map((b) => b.text)
    .join('\n')
    .trim()
    .slice(-1600)
    .replace(/^[\uDC00-\uDFFF]/u, '');
  if (!text || candidate.status !== 'pending' || candidate.semanticReview?.freshness !== 'current')
    return;
  return { text, candidateId: candidate.candidateId, contentHash: candidate.contentHash };
}

// Called inside the existing serialized write transaction before the provider is invoked.
export function assertChapterWorkflowSequence(
  database: DatabaseSync,
  input: WorkflowCreateInput,
  fail: (message: string) => never,
): void {
  const record = input.chapterWorkflow;
  if (!record) return;
  if (input.scopeType !== 'chapter' || !input.chapterId || input.baseDraftId === null)
    fail('A chapter workflow requires the current chapter and draft.');
  const expectedType = { chapter: 'chapter', review: 'validate', repair: 'rewrite' }[record.phase];
  if (input.runType !== expectedType)
    fail('The workflow phase does not match the generation task.');
  if (record.queue) {
    const queue = record.queue;
    const index = queue.entries.findIndex((item) => item.workflowId === record.workflowId);
    const current = queue.entries[index];
    if (
      !current ||
      current.chapterId === queue.skipChapterId ||
      current.chapterId !== input.chapterId ||
      current.draftId !== input.baseDraftId ||
      current.revision !== input.baseDraftRevision
    )
      fail('Chapter queue scope changed.');
    if (queue.retryOf) {
      const failed = database
        .prepare(
          "SELECT id FROM generation_runs WHERE id=? AND project_id=? AND chapter_id=? AND run_type='chapter' AND status IN ('failed','cancelled')",
        )
        .get(queue.retryOf, input.projectId, input.chapterId);
      const original = failed && readChapterWorkflow(database, queue.retryOf);
      if (!original?.queue || original.workflowId === record.workflowId)
        fail('Retry requires a failed queue generation in this chapter.');
      if (
        record.phase === 'chapter' &&
        database
          .prepare(
            `SELECT 1 FROM generation_input_sources WHERE source_type='scope' AND json_extract(metadata_json,'$.__chapterWorkflow.queue.retryOf')=? LIMIT 1`,
          )
          .get(queue.retryOf)
      )
        fail('This call already has a retry. Check its result first.');
    }
    const chapters = database
      .prepare(
        `SELECT c.id,c.final_version_id AS finalized,c.active_draft_id AS draft,d.revision FROM chapters c JOIN volumes v ON v.id=c.volume_id LEFT JOIN drafts d ON d.id=c.active_draft_id
      WHERE v.project_id=? AND c.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY v.order_key,c.order_key,c.id`,
      )
      .all(input.projectId);
    const begin = chapters.findIndex((c) => c.id === queue.entries[0]!.chapterId);
    for (const [position, entry] of queue.entries.entries()) {
      const chapter = chapters[begin + position];
      if (
        !chapter ||
        chapter.finalized ||
        chapter.id !== entry.chapterId ||
        chapter.draft !== entry.draftId ||
        Number(chapter.revision) !== entry.revision
      )
        fail('Chapter queue order or draft changed.');
      const scenes = database
        .prepare(
          'SELECT id, updated_at AS updatedAt FROM scene_beats WHERE project_id=? AND chapter_id=? AND deleted_at IS NULL ORDER BY order_key,id LIMIT 65',
        )
        .all(input.projectId, entry.chapterId);
      if (JSON.stringify(scenes) !== JSON.stringify(entry.scenes))
        fail('The approved scene list changed.');
      if (position >= index || entry.chapterId === queue.skipChapterId) continue;
      const prior = previousReview(database, input.projectId, entry);
      const receipt = prior && readChapterWorkflow(database, String(prior.id));
      if (
        !prior ||
        prior.provider !== input.providerId ||
        prior.model !== input.actualModel ||
        !receipt?.sourceCandidateId ||
        JSON.stringify(receipt.queue) !== JSON.stringify(queue) ||
        JSON.stringify(receipt.providerBinding) !== JSON.stringify(record.providerBinding)
      )
        fail('Previous queue review is missing or unrelated.');
      const candidate = readCandidateDocument(
        database,
        {
          projectId: input.projectId,
          chapterId: entry.chapterId,
          candidateId: receipt!.sourceCandidateId!,
        },
        true,
      );
      if (
        candidate.status !== 'pending' ||
        candidate.semanticReview?.runId !== prior!.id ||
        candidate.semanticReview?.freshness !== 'current'
      )
        fail('Earlier queue results need review.');
      if (
        queue.carryPrevious &&
        position === index - 1 &&
        record.phase === 'chapter' &&
        !input.inputSources?.some(
          (source) =>
            source.sourceType === 'candidate' &&
            source.sourceId === candidate.candidateId &&
            source.contentHash === candidate.contentHash,
        )
      )
        fail('The previous chapter excerpt is missing or changed.');
    }
  }
  const previous = database
    .prepare(
      `SELECT run.id, run.status, run.provider_id AS provider,
    run.actual_model AS model, run.chapter_id AS chapter, run.base_draft_id AS draft,
    run.base_draft_revision AS revision, source.metadata_json AS metadata
    FROM generation_runs run JOIN generation_input_sources source ON source.run_id = run.id
    WHERE run.project_id = ? AND source.source_type = 'scope' AND source.source_id = ?
      AND json_type(source.metadata_json, '$.__chapterWorkflow') = 'object'
    ORDER BY json_extract(source.metadata_json, '$.__chapterWorkflow.requestIndex')`,
    )
    .all(input.projectId, record.workflowId);
  if (record.requestIndex !== previous.length + 1)
    fail('The workflow call was already started or is out of order.');
  if (!previous.length) {
    if (record.phase !== 'chapter') fail('A new workflow must begin with chapter generation.');
    return;
  }
  const first = previous[0]!;
  const last = previous.at(-1)!;
  const firstRecord = readChapterWorkflow(database, String(first.id))!;
  if (
    first.provider !== input.providerId ||
    first.model !== input.actualModel ||
    first.chapter !== input.chapterId ||
    first.draft !== input.baseDraftId ||
    Number(first.revision) !== input.baseDraftRevision ||
    JSON.stringify(firstRecord.queue) !== JSON.stringify(record.queue) ||
    firstRecord.maxRepairRounds !== record.maxRepairRounds ||
    JSON.stringify(firstRecord.providerBinding) !== JSON.stringify(record.providerBinding)
  )
    fail('The workflow connection, budget or draft changed.');
  if (last.status === 'queued' || last.status === 'running')
    fail('The previous workflow call is still running.');
  if (record.phase === 'chapter')
    fail('Chapter generation cannot restart within the same workflow.');
  const reviews = previous.filter(
    (row) => readChapterWorkflow(database, String(row.id))?.phase === 'review',
  ).length;
  if (record.phase === 'review' && reviews >= 1 + record.maxRepairRounds)
    fail('The authorized review call budget is exhausted.');
  const lastRecord = readChapterWorkflow(database, String(last.id))!;
  const lastResult = database
    .prepare(
      "SELECT result_id AS id FROM generation_result_refs WHERE run_id = ? AND result_type = 'candidate'",
    )
    .get(String(last.id));
  const expectedCandidate =
    last.status === 'succeeded' && lastResult ? lastResult.id : lastRecord.sourceCandidateId;
  if (!expectedCandidate || expectedCandidate !== record.sourceCandidateId)
    fail('The workflow candidate is not the previous step result.');
  const source = input.inputSources?.find((item) => item.sourceType === 'candidate');
  if (!source || source.sourceId !== record.sourceCandidateId)
    fail('The workflow source does not match the generation source.');
  if (record.phase === 'repair') {
    const repairs = previous.filter(
      (row) => readChapterWorkflow(database, String(row.id))?.phase === 'repair',
    ).length;
    if (
      repairs >= record.maxRepairRounds ||
      reviews >= 1 + record.maxRepairRounds ||
      record.requestIndex >= 2 + 2 * record.maxRepairRounds
    )
      fail('The repair budget must reserve a final review.');
    if (
      last.status !== 'succeeded' ||
      lastRecord.phase !== 'review' ||
      last.id !== record.reviewRunId
    )
      fail('Repair requires the immediately preceding successful review.');
    const candidate = readCandidateDocument(
      database,
      {
        projectId: input.projectId,
        chapterId: input.chapterId!,
        candidateId: record.sourceCandidateId!,
      },
      true,
    );
    const review = candidate.semanticReview;
    const range = source?.metadata?.repairRange;
    if (
      !review ||
      review.freshness !== 'current' ||
      review.runId !== record.reviewRunId ||
      review.candidateHash !== candidate.contentHash ||
      !range ||
      typeof range !== 'object'
    )
      fail('The review or repair range is no longer current.');
    const anchor = range as Readonly<Record<string, unknown>>;
    if (
      !review.issues.some((issue) => {
        const block = candidate.blocks.find(
          (item) => item.candidateBlockId === issue.candidateBlockId,
        );
        const evidence = [...issue.currentEvidenceIds, ...issue.conflictEvidenceIds];
        return (
          block &&
          issue.quote &&
          issue.rangeHint &&
          (issue.severity === 'high' || issue.severity === 'medium') &&
          issue.candidateBlockId === anchor.candidateBlockId &&
          issue.rangeHint.start === anchor.selectionStart &&
          issue.rangeHint.end === anchor.selectionEnd &&
          block.text.slice(issue.rangeHint.start, issue.rangeHint.end) === issue.quote &&
          issue.conflictEvidenceIds.length > 0 &&
          evidence.every((id) => review.evidence.some((item) => item.evidenceId === id))
        );
      })
    )
      fail('Automatic repair requires an exact reviewed quotation and grounded evidence.');
  }
}
