import { MemoryRecallReceipt } from '../writing/memory-recall-receipt.js';
import { useEffect, useRef, useState } from 'react';
import type { ProjectWorkspaceSummary, TaskSnapshot } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorSelect } from '../../runtime/author-dialog.js';
import { WorkbenchIcon } from '../../components/workbench-icon.js';
import type { CapabilityMatrix } from '../../runtime/capability-matrix.js';
import {
  EMPTY_REFERENCE_TASK_QUEUE,
  ReferenceTaskQueueController,
  type ReferenceTaskQueueState,
} from './reference-task-controller.js';
import {
  buildReferenceTaskRecords,
  referenceTaskElapsed,
  referenceTaskMatchesFilter,
  type ReferenceTaskFilter,
  type ReferenceTaskRecord,
  type ReferenceTaskTarget,
} from './reference-task-model.js';

export interface ReferenceTasksPageProps {
  readonly bridge: RendererBridgeAdapter;
  readonly project: ProjectWorkspaceSummary | null;
  readonly tasks: readonly TaskSnapshot[];
  readonly capabilities: CapabilityMatrix;
  readonly onNavigate: (target: 'projects' | 'agents') => void;
  readonly onOpenTask: (target: ReferenceTaskTarget) => void;
}

const FILTERS: readonly { readonly id: ReferenceTaskFilter; readonly label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'running', label: '进行中' },
  { id: 'queued', label: '等待中' },
  { id: 'succeeded', label: '已完成' },
  { id: 'attention', label: '待处理' },
];

export function ReferenceTasksPage(props: ReferenceTasksPageProps) {
  const projectId = props.project?.projectId ?? null;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ReferenceTaskFilter>('all');
  const [view, setView] = useState<{
    readonly projectId: string | null;
    readonly state: ReferenceTaskQueueState;
  }>({ projectId, state: EMPTY_REFERENCE_TASK_QUEUE });
  const controller = useRef<ReferenceTaskQueueController | null>(null);
  const readable = props.capabilities.project.projectReadable;
  const coreAvailable = props.capabilities.application.coreAvailable;
  useEffect(() => {
    if (!coreAvailable) return;
    const current = new ReferenceTaskQueueController({
      bridge: props.bridge,
      projectId,
      loadHistory: readable,
      onChange: (state) => setView({ projectId, state }),
    });
    controller.current = current;
    void current.start();
    return () => {
      current.dispose();
      if (controller.current === current) controller.current = null;
    };
  }, [props.bridge, projectId, readable, coreAvailable]);

  const queue = view.projectId === projectId ? view.state : EMPTY_REFERENCE_TASK_QUEUE;
  const records = buildReferenceTaskRecords({
    projectId,
    tasks: props.tasks,
    runs: queue.runs,
    observed: queue.observed,
    modelEvaluations: queue.modelEvaluations,
  });
  const matches = records.filter((record) => referenceTaskMatchesFilter(record, 'all', query));
  const visible = matches.filter((record) => referenceTaskMatchesFilter(record, filter));
  const hiddenMatches = matches.length - visible.length;
  const search = useRef<HTMLInputElement>(null);
  const filtered = filter !== 'all' || Boolean(query.trim());
  const clearFilters = () => {
    setQuery('');
    setFilter('all');
    search.current?.focus();
  };

  return (
    <section
      className="reference-agent-page reference-task-page"
      aria-labelledby="reference-task-heading"
      data-reference-tasks-page
    >
      <header className="reference-agent-heading" data-study-banner>
        <div>
          <span className="reference-agent-eyebrow">创作进度</span>
          <h1 id="reference-task-heading">任务队列</h1>
          <p>{props.project?.name ?? '当前会话'}</p>
        </div>
      </header>
      <div className="reference-task-filters" aria-label="筛选任务">
        {FILTERS.map((item) => (
          <button
            className="quiet-button"
            type="button"
            key={item.id}
            aria-pressed={item.id === filter}
            onClick={() => setFilter(item.id)}
          >
            {item.label}{' '}
            <span className="study-count">
              {matches.filter((record) => referenceTaskMatchesFilter(record, item.id)).length}
            </span>
          </button>
        ))}
        <label className="study-task-search">
          <WorkbenchIcon name="search" />
          <input
            aria-label="搜索任务"
            placeholder="搜索任务、模型或状态"
            type="search"
            ref={search}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
        </label>
        <div className="reference-task-heading-actions">
          {filtered && visible.length > 0 ? (
            <button type="button" className="quiet-button" onClick={clearFilters}>
              清除筛选
            </button>
          ) : null}
          <button
            className="quiet-button"
            type="button"
            disabled={queue.loading || !coreAvailable}
            onClick={() => void controller.current?.refresh()}
          >
            {queue.loading ? '刷新中…' : '刷新'}
          </button>
          <button className="quiet-button" type="button" onClick={() => props.onNavigate('agents')}>
            AI Agent 团队
            <WorkbenchIcon name="chevron" />
          </button>
        </div>
      </div>
      {!coreAvailable && (
        <p className="reference-task-feedback" role="alert">
          服务暂不可用，请在设置中重启
        </p>
      )}
      {queue.failure && (
        <p className="reference-task-feedback" role="alert">
          {queue.failure}
        </p>
      )}
      {queue.notice && (
        <p className="reference-task-feedback" role="status">
          {queue.notice}
        </p>
      )}
      {queue.loading && records.length === 0 && (
        <p className="reference-task-empty" role="status">
          正在读取任务…
        </p>
      )}
      {coreAvailable && !queue.failure && !queue.loading && visible.length === 0 && (
        <div className="reference-task-empty">
          <WorkbenchIcon name="tasks" />
          <h2>
            {hiddenMatches > 0
              ? '没有这类任务'
              : query.trim()
                ? '未找到匹配任务'
                : filter === 'all'
                  ? '暂无任务'
                  : '没有这类任务'}
          </h2>
          {filtered ? (
            <>
              {hiddenMatches > 0 ? (
                <>
                  <p role="status">其他状态有 {hiddenMatches} 项匹配</p>
                  <button
                    type="button"
                    className="quiet-button"
                    onClick={() => {
                      setFilter('all');
                      search.current?.focus();
                    }}
                  >
                    查看全部匹配
                  </button>
                </>
              ) : null}
              <button type="button" className="quiet-button" onClick={clearFilters}>
                清除筛选
              </button>
            </>
          ) : (
            <>
              <p>
                {props.project
                  ? '在写作页发起生成后，可在这里查看进度和结果。'
                  : '打开作品后，可查看该作品的生成记录。'}
              </p>
              <button
                className="primary-button"
                type="button"
                onClick={() => props.onNavigate(props.project ? 'agents' : 'projects')}
              >
                {props.project ? '查看创作助手' : '打开创作项目'}
              </button>
            </>
          )}
        </div>
      )}
      <ul className="reference-task-list" aria-label="任务记录">
        {visible.map((record) => (
          <ReferenceTaskRow
            key={record.taskId}
            record={record}
            bridge={props.bridge}
            pending={queue.pendingCancelIds.includes(record.taskId)}
            canAct={coreAvailable && (record.projectId === null || readable)}
            onCancel={() => void controller.current?.cancel(record)}
            onOpen={props.onOpenTask}
          />
        ))}
      </ul>
      <p className="reference-task-footnote">当前任务、生成记录与最近100次模型试写</p>
    </section>
  );
}

function ReferenceTaskRow({
  record,
  bridge,
  pending,
  canAct,
  onCancel,
  onOpen,
}: {
  readonly record: ReferenceTaskRecord;
  readonly bridge: RendererBridgeAdapter;
  readonly pending: boolean;
  readonly canAct: boolean;
  readonly onCancel: () => void;
  readonly onOpen: (target: ReferenceTaskTarget) => void;
}) {
  const retry = record.status === 'failed' || record.status === 'cancelled';
  const needsChapter = record.target?.resultRefs.some((ref) =>
    ['candidate', 'candidate_semantic_review', 'validation_batch', 'state_proposal_batch'].includes(
      ref.resultType,
    ),
  );
  const resultPending = Boolean(needsChapter && !record.chapterId);
  const knownTypes = new Set([
    'candidate',
    'candidate_semantic_review',
    'validation_batch',
    'state_proposal_batch',
    'idea_card',
    'journal_entry',
  ]);
  const hasInlineReceipt = Boolean(record.memoryRecall || record.modelEvaluation);
  const unknownResult =
    !hasInlineReceipt &&
    record.resultCount > 0 &&
    (!record.target?.resultRefs.length ||
      record.target.resultRefs.some((ref) => !knownTypes.has(ref.resultType)));
  return (
    <li className="reference-task-item" data-status={record.status} data-task-id={record.taskId}>
      <span className="reference-task-item__icon">
        <WorkbenchIcon
          name={
            record.status === 'succeeded' ? 'check' : record.status === 'failed' ? 'help' : 'tasks'
          }
        />
      </span>
      <div className="reference-task-item__body">
        <div className="reference-task-item__title">
          <h2>{record.label}</h2>
          <span className="reference-agent-status" data-status={record.status}>
            {record.statusLabel}
          </span>
          {record.partialAvailable && (
            <span className="reference-agent-status" data-status="queued">
              有未完成稿
            </span>
          )}
        </div>
        <p>
          {record.stageLabel} · {referenceTaskElapsed(record.elapsedMs)}
          {record.receivedChars !== null ? ` · 已接收 ${record.receivedChars} 字符` : ''}
          {record.resultCount > 0 ? ` · ${record.resultCount} 项结果` : ''}
        </p>
        {record.memoryRecall &&
        record.status === 'succeeded' &&
        record.projectId &&
        record.chapterId &&
        record.runId &&
        canAct ? (
          <MemoryRecallReceipt
            bridge={bridge}
            projectId={record.projectId}
            chapterId={record.chapterId}
            runId={record.runId}
          />
        ) : null}
        {record.modelEvaluation ? (
          <details className="reference-task-details">
            <summary>查看试写结果（{record.modelEvaluation.samples.length}/6）</summary>
            <p>这是当次模型试写的历史记录，不代表当前连接已通过验证。</p>
            {record.modelEvaluation.samples.length === 0 ? <p>本次没有收到完整试写片段。</p> : null}
            {record.modelEvaluation.samples.map((sample) => (
              <section key={sample.id}>
                <h3>{sample.label}</h3>
                <p>
                  {sample.contentValid ? '格式与约定检查通过' : '需要检查'} · {sample.characters} 字
                </p>
                {sample.excerpt ? <p>{sample.excerpt}</p> : null}
                {sample.issues.map((issue, index) => (
                  <p key={`${sample.id}-${index}`}>{issue}</p>
                ))}
              </section>
            ))}
          </details>
        ) : null}
        {record.errorLabel && <p className="reference-task-error">{record.errorLabel}</p>}
        <details className="reference-task-details">
          <summary>任务详情</summary>
          <dl>
            <div>
              <dt>开始时间</dt>
              <dd>
                <time dateTime={record.startedAt}>
                  {new Date(record.startedAt).toLocaleString('zh-CN', { hour12: false })}
                </time>
              </dd>
            </div>
            {record.model && (
              <div>
                <dt>使用模型</dt>
                <dd>{record.model}</dd>
              </div>
            )}
            <div>
              <dt>任务编号</dt>
              <dd>{record.taskId}</dd>
            </div>
            {record.errorCode && (
              <div>
                <dt>错误代码</dt>
                <dd>{record.errorCode}</dd>
              </div>
            )}
          </dl>
        </details>
      </div>
      <div className="reference-task-item__actions">
        {record.cancellable && (
          <button
            className="quiet-button"
            type="button"
            disabled={pending || !canAct}
            onClick={onCancel}
          >
            {pending ? '正在取消…' : '取消任务'}
          </button>
        )}
        {!hasInlineReceipt && (unknownResult || (!record.target && record.resultCount > 0)) ? (
          <span>结果已记录，暂无查看入口。</span>
        ) : null}
        {record.target && !unknownResult && (
          <button
            className="quiet-button"
            type="button"
            disabled={!canAct || resultPending}
            onClick={() => {
              const target = record.target;
              if (!target) return;
              if (target.resultRefs.length <= 1) {
                onOpen(target);
                return;
              }
              void authorSelect({
                title: '选择本次任务结果',
                message: '打开该任务生成的一项结果。',
                options: target.resultRefs.map((ref, index) => ({
                  value: String(index),
                  label: `第 ${index + 1} 项`,
                })),
                initialValue: '0',
                confirmLabel: '打开',
              }).then((value) => {
                const result = value === null ? undefined : target.resultRefs[Number(value)];
                if (result) onOpen({ ...target, resultRefs: [result] });
              });
            }}
          >
            {resultPending
              ? '等待结果记录'
              : record.partialAvailable
                ? '查看未完成稿'
                : retry
                  ? '返回重试'
                  : record.resultCount > 0
                    ? '查看结果'
                    : '打开工作区'}
            <WorkbenchIcon name="chevron" />
          </button>
        )}
      </div>
    </li>
  );
}
