import type {
  GenerationRun,
  ModelEvaluationReport,
  TaskSnapshot,
  TaskStreamUpdate,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorMessage } from '../../presentation/author-error-message.js';
import type { ReferenceTaskRecord } from './reference-task-model.js';

export interface ReferenceTaskQueueState {
  readonly runs: readonly GenerationRun[];
  readonly modelEvaluations: readonly ModelEvaluationReport[];
  readonly observed: readonly TaskSnapshot[];
  readonly loading: boolean;
  readonly failure: string | null;
  readonly pendingCancelIds: readonly string[];
  readonly notice: string | null;
}

export const EMPTY_REFERENCE_TASK_QUEUE: ReferenceTaskQueueState = {
  runs: [],
  modelEvaluations: [],
  observed: [],
  loading: false,
  failure: null,
  pendingCancelIds: [],
  notice: null,
};

type TaskBridge = Pick<RendererBridgeAdapter, 'task' | 'generation'>;

/** A view over existing task snapshots and persisted generation runs. It never starts a task. */
export class ReferenceTaskQueueController {
  readonly #bridge: TaskBridge;
  readonly #projectId: string | null;
  readonly #loadHistory: boolean;
  readonly #onChange: (state: ReferenceTaskQueueState) => void;
  #state: ReferenceTaskQueueState = EMPTY_REFERENCE_TASK_QUEUE;
  #active = false;
  #unsubscribe: (() => void) | null = null;
  #refreshController: AbortController | null = null;
  #generation = 0;
  readonly #lifetime = new AbortController();
  readonly #pending = new Set<string>();

  constructor(input: {
    readonly bridge: TaskBridge;
    readonly projectId: string | null;
    readonly loadHistory: boolean;
    readonly onChange: (state: ReferenceTaskQueueState) => void;
  }) {
    this.#bridge = input.bridge;
    this.#projectId = input.projectId;
    this.#loadHistory = input.loadHistory;
    this.#onChange = input.onChange;
  }

  start(): Promise<void> {
    this.#active = true;
    this.#unsubscribe = this.#bridge.task.subscribe(
      (update) => this.#receive(update),
      this.#projectId ?? undefined,
    );
    return this.refresh();
  }

  dispose(): void {
    this.#active = false;
    this.#generation += 1;
    this.#refreshController?.abort();
    this.#lifetime.abort();
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  async refresh(): Promise<void> {
    if (!this.#active) return;
    const generation = ++this.#generation;
    this.#refreshController?.abort();
    const controller = new AbortController();
    this.#refreshController = controller;
    const options = { mode: 'replace' as const, signal: controller.signal };
    this.#set({ loading: true, failure: null });
    try {
      const [tasks, history] = await Promise.all([
        this.#bridge.task.listActive(this.#projectId ?? undefined, {
          ...options,
          laneKey: `reference-tasks:${this.#projectId ?? 'global'}`,
        }),
        this.#loadHistory && this.#projectId
          ? this.#bridge.generation.listRuns(
              { projectId: this.#projectId },
              { ...options, laneKey: `reference-runs:${this.#projectId}` },
            )
          : Promise.resolve(null),
      ]);
      if (!this.#active || generation !== this.#generation || controller.signal.aborted) return;
      if (tasks.state === 'success') {
        for (const snapshot of tasks.data.tasks) this.#remember(snapshot);
      }
      if (history?.state === 'success') {
        this.#set({
          runs: history.data.runs.filter((run) => run.projectId === this.#projectId),
          modelEvaluations: (history.data.modelEvaluations ?? []).filter(
            (report) => report.projectId === this.#projectId,
          ),
        });
      }
      const failure =
        tasks.state === 'failure'
          ? tasks.error
          : history?.state === 'failure'
            ? history.error
            : null;
      this.#set({
        loading: false,
        failure: failure ? authorErrorMessage(failure.code).title : null,
      });
    } catch {
      if (this.#active && generation === this.#generation)
        this.#set({ loading: false, failure: '任务读取失败，请刷新重试' });
    }
  }

  async cancel(record: ReferenceTaskRecord): Promise<void> {
    if (
      !this.#active ||
      !record.cancellable ||
      this.#pending.has(record.taskId) ||
      (record.projectId !== this.#projectId && record.projectId !== null)
    )
      return;
    this.#pending.add(record.taskId);
    this.#set({ pendingCancelIds: [...this.#pending], notice: null });
    try {
      if (record.runId && record.projectId) {
        const outcome = await this.#bridge.generation.cancel(
          { projectId: record.projectId, runId: record.runId },
          { signal: this.#lifetime.signal },
        );
        if (!this.#active) return;
        if (outcome.state === 'failure')
          this.#set({ notice: authorErrorMessage(outcome.error.code).title });
        else if (outcome.state === 'success') {
          this.#set({
            runs: [
              ...this.#state.runs.filter((run) => run.runId !== outcome.data.runId),
              outcome.data,
            ],
            notice:
              outcome.data.status === 'cancelled'
                ? '任务已取消'
                : outcome.data.status === 'succeeded'
                  ? '任务已完成'
                  : '取消请求已提交',
          });
        }
      } else {
        const outcome = await this.#bridge.task.cancel(
          record.taskId,
          record.projectId ?? undefined,
          { signal: this.#lifetime.signal },
        );
        if (!this.#active) return;
        if (outcome.state === 'failure')
          this.#set({ notice: authorErrorMessage(outcome.error.code).title });
        else if (outcome.state === 'success') {
          this.#set({
            notice:
              outcome.data.status === 'cancelled'
                ? '任务已取消'
                : outcome.data.status === 'succeeded'
                  ? '任务已完成'
                  : outcome.data.accepted
                    ? '取消请求已提交'
                    : '任务状态已变化，请刷新查看',
          });
          await this.#readSnapshot(record.taskId, record.projectId);
        }
      }
      await this.refresh();
    } catch {
      this.#set({ notice: '取消未完成，请刷新任务后重试' });
    } finally {
      this.#pending.delete(record.taskId);
      this.#set({ pendingCancelIds: [...this.#pending] });
    }
  }

  #receive(update: TaskStreamUpdate): void {
    const projectId =
      (update.kind === 'snapshot' ? update.snapshot.projectId : update.event.projectId) ?? null;
    if (projectId !== this.#projectId && projectId !== null) return;
    if (update.kind === 'snapshot') {
      this.#remember(update.snapshot);
      return;
    }
    const type = update.event.type;
    // Streaming deltas are already shown by the writing workspace; avoid one query per token.
    if (type === 'ai.delta' || type === 'ai.usage' || type === 'task.progress') return;
    void this.#readSnapshot(update.event.taskId, projectId);
    if (
      [
        'ai.completed',
        'ai.failed',
        'ai.cancelled',
        'task.completed',
        'task.failed',
        'task.cancelled',
      ].includes(type)
    )
      void this.refresh();
  }

  async #readSnapshot(taskId: string, projectId: string | null): Promise<void> {
    try {
      const result = await this.#bridge.task.getSnapshot(taskId, projectId ?? undefined, {
        signal: this.#lifetime.signal,
        mode: 'replace',
        laneKey: `reference-task:${projectId ?? 'global'}:${taskId}`,
      });
      if (!this.#active) return;
      if (result.state === 'success') this.#remember(result.data);
      else if (result.state === 'failure') this.#set({ failure: '任务状态读取失败，请刷新重试' });
    } catch {
      this.#set({ failure: '任务状态读取失败，请刷新重试' });
    }
  }

  #remember(snapshot: TaskSnapshot): void {
    if ((snapshot.projectId ?? null) !== this.#projectId && snapshot.projectId !== undefined)
      return;
    const previous = this.#state.observed.find((item) => item.taskId === snapshot.taskId);
    if (previous && previous.lastSequence > snapshot.lastSequence) return;
    const observed = [
      ...this.#state.observed.filter((item) => item.taskId !== snapshot.taskId),
      snapshot,
    ];
    this.#set({ observed: observed.slice(-1_000) });
  }

  #set(patch: Partial<ReferenceTaskQueueState>): void {
    if (!this.#active) return;
    this.#state = { ...this.#state, ...patch };
    this.#onChange(this.#state);
  }
}
