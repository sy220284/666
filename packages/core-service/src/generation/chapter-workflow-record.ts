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
          evidence.length > 0 &&
          evidence.every((id) => review.evidence.some((item) => item.evidenceId === id))
        );
      })
    )
      fail('Automatic repair requires an exact reviewed quotation and grounded evidence.');
  }
}
