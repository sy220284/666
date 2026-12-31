import type {
  GenerationResultRef,
  GenerationRun,
  ModelEvaluationReport,
  TaskSnapshot,
} from '@worldforge/contracts';

import { authorErrorMessage } from '../../presentation/author-error-message.js';
import { authorStageLabel, authorTaskLabel } from '../../shell/task-bar-model.js';

export type ReferenceTaskRoute =
  'planning' | 'candidates' | 'checks' | 'canon' | 'journal' | 'recovery' | 'research' | 'versions';
export type ReferenceTaskFilter = 'all' | 'running' | 'queued' | 'succeeded' | 'attention';

export interface ReferenceTaskTarget {
  readonly projectId: string | null;
  readonly chapterId: string | null;
  readonly taskId: string;
  readonly runId: string | null;
  readonly promptId: string | null;
  readonly resultRefs: readonly GenerationResultRef[];
  readonly route: ReferenceTaskRoute;
  readonly generationMode: 'skeleton' | 'chapter' | 'rewrite' | 'merge' | null;
}

export interface ReferenceTaskRecord {
  readonly taskId: string;
  readonly taskType: string;
  readonly projectId: string | null;
  readonly runId: string | null;
  readonly chapterId: string | null;
  readonly label: string;
  readonly status: TaskSnapshot['status'];
  readonly statusLabel: string;
  readonly stageLabel: string;
  readonly startedAt: string;
  readonly elapsedMs: number | null;
  readonly errorCode: string | null;
  readonly errorLabel: string | null;
  readonly receivedChars: number | null;
  readonly resultCount: number;
  readonly partialAvailable: boolean;
  readonly target: ReferenceTaskTarget | null;
  readonly cancellable: boolean;
  readonly model: string | null;
  readonly memoryRecall?: boolean;
  readonly modelEvaluation?: ModelEvaluationReport;
}

const GENERATION_LABELS: Readonly<Record<string, string>> = {
  skeleton: '情节骨架',
  chapter: '正文建议稿',
  rewrite: '改写建议稿',
  merge: '融合建议稿',
  validate: '内容检查',
  state_extract: '设定审阅',
  idea_explore: '灵感探索',
  journal_summarize: '创作复盘',
  candidate_semantic_review: '建议稿评估',
};
const STAGES: Readonly<Record<string, string>> = {
  assembling_constraints: '整理创作要求',
  receiving_output: '接收内容',
  parsing_output: '整理结果',
  saving_candidate: '保存建议稿',
  validating_candidate: '检查建议稿',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已取消',
};
const STATUS_LABELS: Readonly<Record<TaskSnapshot['status'], string>> = {
  queued: '等待中',
  running: '进行中',
  succeeded: '已完成',
  failed: '未完成',
  cancelled: '已取消',
};

function destination(
  taskType: string,
): Pick<ReferenceTaskTarget, 'route' | 'generationMode'> | null {
  if (taskType === 'skeleton') return { route: 'candidates', generationMode: 'skeleton' };
  if (taskType === 'chapter' || taskType === 'draft.generate')
    return { route: 'candidates', generationMode: 'chapter' };
  if (taskType === 'rewrite' || taskType === 'candidate.rewrite')
    return { route: 'candidates', generationMode: 'rewrite' };
  if (taskType === 'merge' || taskType === 'candidate.merge')
    return { route: 'candidates', generationMode: 'merge' };
  if (['candidate.apply', 'candidate.diff', 'candidate_semantic_review'].includes(taskType))
    return { route: 'candidates', generationMode: null };
  if (taskType === 'validate' || taskType === 'validation.run')
    return { route: 'checks', generationMode: null };
  if (taskType === 'state_extract' || taskType === 'state.extract')
    return { route: 'canon', generationMode: null };
  if (taskType === 'idea_explore') return { route: 'planning', generationMode: null };
  if (taskType === 'journal_summarize') return { route: 'journal', generationMode: null };
  if (taskType === 'search.rebuild') return { route: 'research', generationMode: null };
  if (['backup.create', 'import.commit', 'export.create'].includes(taskType))
    return { route: 'recovery', generationMode: null };
  if (taskType === 'version.create') return { route: 'versions', generationMode: null };
  return null;
}

function target(
  taskType: string,
  taskId: string,
  projectId: string | null,
  chapterId: string | null,
  runId: string | null,
  promptId: string | null,
  resultRefs: readonly GenerationResultRef[],
): ReferenceTaskTarget | null {
  const resolved = destination(taskType);
  return resolved && projectId
    ? { ...resolved, taskId, projectId, chapterId, runId, promptId, resultRefs }
    : null;
}

function active(status: TaskSnapshot['status']): boolean {
  return status === 'queued' || status === 'running';
}

function fromRun(run: GenerationRun): ReferenceTaskRecord {
  const elapsedMs =
    run.startedAt && run.finishedAt
      ? Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt))
      : null;
  return {
    taskId: run.taskId,
    taskType: run.runType,
    runId: run.runId,
    projectId: run.projectId,
    chapterId: run.chapterId,
    label:
      run.promptId === 'worldforge.memory-recall'
        ? '前文查找'
        : (GENERATION_LABELS[run.runType] ?? authorTaskLabel(run.runType)),
    memoryRecall: run.promptId === 'worldforge.memory-recall',
    status: run.status,
    statusLabel: STATUS_LABELS[run.status],
    stageLabel: active(run.status)
      ? (STAGES[run.stage] ?? authorStageLabel(run.stage))
      : STATUS_LABELS[run.status],
    startedAt: run.startedAt ?? run.createdAt,
    elapsedMs,
    errorCode: run.errorCode,
    errorLabel: run.errorCode ? authorErrorMessage(run.errorCode).title : null,
    receivedChars: null,
    resultCount: run.resultRefs.length,
    partialAvailable: run.partialStatus === 'available',
    target:
      run.promptId === 'worldforge.memory-recall'
        ? null
        : target(
            run.runType,
            run.taskId,
            run.projectId,
            run.chapterId,
            run.runId,
            run.promptId,
            run.resultRefs,
          ),
    cancellable: active(run.status),
    model: run.actualModel,
  };
}

function fromEvaluation(report: ModelEvaluationReport): ReferenceTaskRecord {
  const status =
    report.state === 'completed'
      ? 'succeeded'
      : report.state === 'saving'
        ? 'running'
        : report.state;
  return {
    taskId: report.evaluationId,
    taskType: 'model_evaluation',
    projectId: report.projectId,
    runId: null,
    chapterId: null,
    label: '模型试写',
    status,
    statusLabel: STATUS_LABELS[status],
    stageLabel: report.state === 'saving' ? '保存试写结果' : STATUS_LABELS[status],
    startedAt: report.startedAt,
    elapsedMs: report.finishedAt
      ? Math.max(0, Date.parse(report.finishedAt) - Date.parse(report.startedAt))
      : null,
    errorCode: report.errorCode ?? null,
    errorLabel: report.errorCode ? authorErrorMessage(report.errorCode).title : null,
    receivedChars: null,
    resultCount: report.samples.length,
    partialAvailable: false,
    target: null,
    cancellable: report.state === 'running',
    model: report.model,
    modelEvaluation: report,
  };
}

function fromSnapshot(snapshot: TaskSnapshot, prior?: ReferenceTaskRecord): ReferenceTaskRecord {
  // A terminal persisted record must never be regressed by an older active-list response.
  if (prior && !active(prior.status) && active(snapshot.status)) return prior;
  const projectId = snapshot.projectId ?? null;
  const chapterId = prior?.chapterId ?? null;
  const resultRefs = [...(prior?.target?.resultRefs ?? [])];
  for (const ref of snapshot.resultRefs ?? []) {
    const index = resultRefs.findIndex(
      (item) => item.resultType === ref.resultType && item.resultId === ref.resultId,
    );
    if (index < 0) resultRefs.push(ref);
  }
  return {
    taskId: snapshot.taskId,
    taskType: snapshot.taskType,
    projectId,
    chapterId,
    runId: prior?.runId ?? null,
    label: prior?.memoryRecall
      ? prior.label
      : (GENERATION_LABELS[snapshot.taskType] ?? authorTaskLabel(snapshot.taskType)),
    ...(prior?.memoryRecall ? { memoryRecall: true } : {}),
    ...(prior?.modelEvaluation ? { modelEvaluation: prior.modelEvaluation } : {}),
    status: snapshot.status,
    statusLabel: STATUS_LABELS[snapshot.status],
    stageLabel: active(snapshot.status)
      ? (STAGES[snapshot.stage] ?? authorStageLabel(snapshot.stage))
      : STATUS_LABELS[snapshot.status],
    startedAt: snapshot.startedAt,
    elapsedMs: prior && !active(prior.status) ? prior.elapsedMs : snapshot.elapsedMs,
    errorCode: snapshot.errorCode ?? prior?.errorCode ?? null,
    errorLabel: snapshot.errorCode
      ? authorErrorMessage(snapshot.errorCode).title
      : (prior?.errorLabel ?? null),
    receivedChars: snapshot.receivedChars ?? null,
    resultCount: Math.max(
      snapshot.resultRefs?.length ?? snapshot.resultIds?.length ?? 0,
      prior?.resultCount ?? 0,
      resultRefs.length,
    ),
    partialAvailable: prior?.partialAvailable ?? false,
    target: prior?.memoryRecall
      ? null
      : target(
          snapshot.taskType,
          snapshot.taskId,
          projectId,
          chapterId,
          prior?.runId ?? null,
          prior?.target?.promptId ?? null,
          resultRefs,
        ),
    cancellable: active(snapshot.status) && snapshot.cancellable !== false,
    model: prior?.model ?? null,
  };
}

export function buildReferenceTaskRecords(input: {
  readonly projectId: string | null;
  readonly tasks: readonly TaskSnapshot[];
  readonly runs: readonly GenerationRun[];
  readonly observed: readonly TaskSnapshot[];
  readonly modelEvaluations?: readonly ModelEvaluationReport[];
}): readonly ReferenceTaskRecord[] {
  const records = new Map<string, ReferenceTaskRecord>();
  for (const run of input.runs) {
    if (run.projectId === input.projectId) records.set(run.taskId, fromRun(run));
  }
  for (const report of input.modelEvaluations ?? []) {
    if (report.projectId === input.projectId)
      records.set(report.evaluationId, fromEvaluation(report));
  }
  const snapshots = new Map<string, TaskSnapshot>();
  for (const snapshot of [...input.tasks, ...input.observed]) {
    if ((snapshot.projectId ?? null) !== input.projectId && snapshot.projectId !== undefined)
      continue;
    const prior = snapshots.get(snapshot.taskId);
    if (!prior || snapshot.lastSequence >= prior.lastSequence)
      snapshots.set(snapshot.taskId, snapshot);
  }
  for (const snapshot of snapshots.values()) {
    const prior = records.get(snapshot.taskId);
    records.set(snapshot.taskId, fromSnapshot(snapshot, prior));
  }
  return [...records.values()].sort((left, right) => {
    const leftRank = left.status === 'running' ? 0 : left.status === 'queued' ? 1 : 2;
    const rightRank = right.status === 'running' ? 0 : right.status === 'queued' ? 1 : 2;
    return (
      leftRank - rightRank ||
      Date.parse(right.startedAt) - Date.parse(left.startedAt) ||
      left.taskId.localeCompare(right.taskId)
    );
  });
}

export function referenceTaskMatchesFilter(
  record: ReferenceTaskRecord,
  filter: ReferenceTaskFilter,
  query = '',
): boolean {
  const needle = query.normalize('NFKC').trim().toLowerCase();
  if (
    needle &&
    ![record.label, record.statusLabel, record.stageLabel, record.model, record.errorLabel].some(
      (field) => field?.normalize('NFKC').toLowerCase().includes(needle),
    )
  )
    return false;
  if (filter === 'running' || filter === 'queued' || filter === 'succeeded')
    return record.status === filter;
  if (filter === 'attention')
    return record.status === 'failed' || record.status === 'cancelled' || record.partialAvailable;
  return true;
}

export function referenceTaskElapsed(elapsedMs: number | null): string {
  if (elapsedMs === null) return '—';
  const seconds = Math.max(0, Math.floor(elapsedMs / 1_000));
  if (seconds < 60) return `${seconds}秒`;
  return `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
}
