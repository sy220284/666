import type {
  GenerationRun,
  ProjectStructure,
  ProviderSummary,
  ValidationCatalog,
  ValidationIssue,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { issueTypeLabel } from '../../presentation/author-issue-labels.js';
import { authorStatusLabel } from '../../presentation/author-status-labels.js';
import { chooseReviewVersion } from './review-source.js';
import { authorPrompt, authorSelect } from '../../runtime/author-dialog.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import { useCallback, useEffect, useMemo, useRef, useState } from './react-hooks.js';
import {
  generationPollingDelay,
  registerGenerationPollingFailure,
} from './generation-polling-policy.js';
import { RhythmPanel } from './rhythm-panel.js';
import { IssueFilters, emptyIssueFilters } from './issue-filters.js';
import { SearchPanel } from './search-panel.js';

interface ChecksWorkbenchProps {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly readOnly: boolean;
  readonly selectedBatchId?: string | null;
  readonly selectedChapterId?: string | null;
  readonly selectedVersionId?: string | null;
  readonly onNavigate: (target: AuthorNavigationTarget) => void;
}

const ISSUE_ACTIONS = [
  ['resolve', '标记已处理'],
  ['ignore', '忽略本项'],
  ['mute', '静音本条问题'],
  ['downgrade', '降低重要程度'],
  ['false_positive', '标记为误报'],
  ['reopen', '重新打开'],
] as const;

const TERMINAL_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

export function ChecksWorkbench({
  bridge,
  projectId,
  readOnly,
  onNavigate,
  selectedBatchId,
  selectedChapterId,
  selectedVersionId,
}: ChecksWorkbenchProps) {
  const [structure, setStructure] = useState<ProjectStructure | null>(null);
  const [catalog, setCatalog] = useState<ValidationCatalog | null>(null);
  const [providers, setProviders] = useState<readonly ProviderSummary[]>([]);
  const [providerId, setProviderId] = useState('');
  const [chapterId, setChapterId] = useState(selectedChapterId ?? '');
  const [includeClosed, setIncludeClosed] = useState(true);
  const [pending, setPending] = useState(false);
  const immediateOperation = useRef(false);
  const [activeRun, setActiveRun] = useState<GenerationRun | null>(null);
  const [notice, setNotice] = useState('检查只读取所选版本，不会自动改写正文。');
  const [commentStatus = 'all', setCommentStatus] = useState<'all' | 'open' | 'resolved'>('all');
  const [commentSource = 'all', setCommentSource] = useState<'all' | 'validation' | 'manual'>(
    'all',
  );
  const [commentTag = '', setCommentTag] = useState<string>('');
  const [commentIssueType = '', setCommentIssueType] = useState<string>('');
  const [commentCharacterTag = '', setCommentCharacterTag] = useState<string>('');
  const [selectedCommentIds = new Set<string>(), setSelectedCommentIds] = useState<Set<string>>(
    new Set(),
  );
  const [activeSection = 'checks', setActiveSection] = useState<
    'checks' | 'search' | 'rhythm' | 'review'
  >('checks');

  const [batchFilter, setBatchFilter] = useState(selectedBatchId ?? null);

  const [issueFilters = emptyIssueFilters, setIssueFilters] = useState(emptyIssueFilters);
  const [versionScope, setVersionScope] = useState(
    selectedBatchId ? null : (selectedVersionId ?? null),
  );
  const [source = 'final', setSource] = useState<'final' | 'draft' | 'history'>('final');
  const batchById = useMemo(
    () => new Map((catalog?.batches ?? []).map((batch) => [batch.batchId, batch] as const)),
    [catalog?.batches],
  );
  const chapters = useMemo(
    () => structure?.volumes.flatMap((volume) => volume.chapters) ?? [],
    [structure],
  );
  const chapter = chapters.find((item) => item.id === chapterId) ?? null;
  const visibleIssues = useMemo(
    () =>
      (catalog?.issues ?? []).filter(
        (issue) =>
          (!chapterId || issue.anchor.chapterId === chapterId) &&
          (!batchFilter || issue.batchId === batchFilter) &&
          (!versionScope ||
            (Boolean(chapterId) &&
              batchById.get(issue.batchId)?.sourceVersionId === versionScope)) &&
          (includeClosed || issue.status === 'open') &&
          (!issueFilters.severity || issue.severity === issueFilters.severity) &&
          (!issueFilters.kind || issue.issueType === issueFilters.kind) &&
          (!issueFilters.source || issue.source === issueFilters.source) &&
          (!issueFilters.text.trim() ||
            [issue.rationale, issue.suggestion, issue.anchor.textQuote].some((value) =>
              value?.toLowerCase().includes(issueFilters.text.trim().toLowerCase()),
            )),
      ),
    [catalog?.issues, chapterId, includeClosed, issueFilters, batchFilter, versionScope, batchById],
  );
  const issueById = useMemo(
    () => new Map((catalog?.issues ?? []).map((issue) => [issue.issueId, issue] as const)),
    [catalog?.issues],
  );
  const visibleComments = useMemo(
    () =>
      (catalog?.comments ?? []).filter((comment) => {
        if (commentStatus !== 'all' && comment.status !== commentStatus) return false;
        if (commentSource === 'validation' && !comment.validationIssueId) return false;
        if (commentSource === 'manual' && comment.validationIssueId) return false;
        if (chapterId && comment.chapterId !== chapterId) return false;
        if (commentTag.trim() && !(comment.tags ?? []).includes(commentTag.trim())) return false;
        if (commentCharacterTag && !(comment.tags ?? []).includes(commentCharacterTag))
          return false;
        if (commentIssueType) {
          const issue = comment.validationIssueId ? issueById.get(comment.validationIssueId) : null;
          if (issue?.issueType !== commentIssueType) return false;
        }
        return true;
      }),
    [
      catalog?.comments,
      chapterId,
      commentCharacterTag,
      commentIssueType,
      commentSource,
      commentStatus,
      commentTag,
      issueById,
    ],
  );
  const availableCommentTags = useMemo(
    () => [...new Set((catalog?.comments ?? []).flatMap((comment) => comment.tags ?? []))].sort(),
    [catalog?.comments],
  );
  const availableCommentIssueTypes = useMemo(
    () => [...new Set((catalog?.issues ?? []).map((issue) => issue.issueType))].sort(),
    [catalog?.issues],
  );
  const availableCommentCharacters = useMemo(
    () => availableCommentTags.filter((tag) => tag.startsWith('人物-')),
    [availableCommentTags],
  );

  const beginImmediateOperation = (): boolean => {
    if (pending || immediateOperation.current) return false;
    immediateOperation.current = true;
    setPending(true);
    return true;
  };
  const endImmediateOperation = (keepPending = false): void => {
    immediateOperation.current = false;
    if (!keepPending) setPending(false);
  };

  const refreshCatalog = useCallback(async (): Promise<void> => {
    const outcome = await bridge.validation.list(
      { projectId, chapterId: chapterId || null, includeClosed },
      { mode: 'replace' },
    );
    if (outcome.state === 'success') setCatalog(outcome.data);
    else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
  }, [bridge, chapterId, includeClosed, projectId]);

  useEffect(() => {
    let active = true;
    setStructure(null);
    setSource('final');
    setCatalog(null);
    setProviders([]);
    setProviderId('');
    setChapterId(selectedChapterId ?? '');
    setBatchFilter(selectedBatchId ?? null);
    setVersionScope(selectedBatchId ? null : (selectedVersionId ?? null));
    setActiveRun(null);
    immediateOperation.current = false;
    setPending(false);
    void Promise.all([
      bridge.planning.listStructure(projectId, { mode: 'replace' }),
      bridge.providers.list({ mode: 'replace' }),
      bridge.validation.list(
        { projectId, chapterId: null, includeClosed: true },
        { mode: 'replace' },
      ),
    ]).then(([structureOutcome, providerOutcome, validationOutcome]) => {
      if (!active) return;
      const failures: string[] = [];
      if (structureOutcome.state === 'success') {
        setStructure(structureOutcome.data);
        const availableChapters = structureOutcome.data.volumes.flatMap(
          (volume) => volume.chapters,
        );
        const selected = availableChapters.find((item) => item.id === selectedChapterId);
        if (selectedVersionId && (!selected || selected.finalVersionId !== selectedVersionId)) {
          setChapterId('');
          failures.push('所选章节的定稿已变化，请重新选择要检查的章节。');
        } else if (selectedBatchId || selectedChapterId) {
          setChapterId(selectedChapterId ?? '');
          if (selectedChapterId && !selected && !selectedBatchId) {
            failures.push('所选章节已不存在，请重新选择。');
          }
        } else {
          setChapterId(availableChapters.find((item) => item.finalVersionId)?.id ?? '');
        }
      } else if (structureOutcome.state === 'failure') {
        failures.push(`章节读取失败：${authorErrorSummary(structureOutcome.error)}`);
      }
      if (providerOutcome.state === 'success') {
        setProviders(providerOutcome.data.providers);
        setProviderId(providerOutcome.data.providers[0]?.id ?? '');
      } else if (providerOutcome.state === 'failure') {
        failures.push(`智能连接读取失败：${authorErrorSummary(providerOutcome.error)}`);
      }
      if (validationOutcome.state === 'success') {
        setCatalog(validationOutcome.data);
      } else if (validationOutcome.state === 'failure') {
        failures.push(`检查结果读取失败：${authorErrorSummary(validationOutcome.error)}`);
      }
      if (failures.length > 0) setNotice(failures.join('；'));
    });
    return () => {
      active = false;
    };
  }, [bridge, projectId, selectedBatchId, selectedChapterId, selectedVersionId]);

  useEffect(() => void refreshCatalog(), [refreshCatalog]);

  const activeRunId = activeRun?.runId ?? null;
  useEffect(() => {
    if (!activeRunId) return;
    let active = true;
    let timer: number | null = null;
    let failureCount = 0;

    const schedule = (delay: number): void => {
      if (!active) return;
      timer = window.setTimeout(() => void poll(), delay);
    };

    const poll = async (): Promise<void> => {
      let terminal = false;
      try {
        const outcome = await bridge.generation.getRun(projectId, activeRunId, { mode: 'share' });
        if (!active) return;
        if (outcome.state === 'success') {
          failureCount = 0;
          setActiveRun(outcome.data);
          setNotice(
            `智能语义检查 · ${generationStageLabel(outcome.data.stage)} · ${authorStatusLabel(outcome.data.status)}`,
          );
          terminal = TERMINAL_RUN_STATUSES.has(outcome.data.status);
          if (terminal) {
            setPending(false);
            await refreshCatalog();
          }
        } else if (outcome.state === 'failure') {
          const decision = registerGenerationPollingFailure(failureCount);
          failureCount = decision.failureCount;
          terminal = decision.terminal;
          if (terminal) {
            setPending(false);
            setActiveRun(null);
            setNotice(
              `智能语义检查状态连续读取失败：${authorErrorSummary(outcome.error)}。自动重试已停止，请重新运行。`,
            );
          } else {
            setNotice(
              `智能语义检查状态读取失败：${authorErrorSummary(outcome.error)}，将自动重试。`,
            );
          }
        } else if (outcome.state === 'cancelled') {
          terminal = true;
          setPending(false);
          setNotice('智能语义检查状态读取已取消。');
        }
      } catch {
        if (!active) return;
        const decision = registerGenerationPollingFailure(failureCount);
        failureCount = decision.failureCount;
        terminal = decision.terminal;
        if (terminal) {
          setPending(false);
          setActiveRun(null);
          setNotice('智能语义检查状态连续无法读取。自动重试已停止，请重新运行。');
        } else {
          setNotice('智能语义检查状态暂时无法读取，将自动重试。');
        }
      }
      if (!terminal) schedule(generationPollingDelay(failureCount));
    };

    schedule(0);
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [activeRunId, bridge, projectId, refreshCatalog]);

  useEffect(() => {
    const visibleIds = new Set(visibleComments.map((comment) => comment.commentId));
    setSelectedCommentIds((current) => {
      const next = new Set([...current].filter((commentId) => visibleIds.has(commentId)));
      return next.size === current.size ? current : next;
    });
  }, [visibleComments]);

  const runRules = async (): Promise<void> => {
    if (!chapter || readOnly || !beginImmediateOperation()) return;
    setBatchFilter(null);
    try {
      const versionId = await chooseReviewVersion(bridge, projectId, chapter, source, setNotice);
      if (!versionId) return;
      setVersionScope(versionId);
      const outcome = await bridge.validation.runRules({
        projectId,
        ...(source !== 'final' ? { snapshotChapterId: chapter.id } : {}),
        sourceVersionId: versionId,
      });
      if (outcome.state === 'success') {
        setCatalog(outcome.data);
        setNotice(
          `规则检查完成 · ${outcome.data.issues.filter((issue) => issue.anchor.versionId === versionId && issue.source === 'rule').length} 条规则记录。`,
        );
      } else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      endImmediateOperation();
    }
  };

  const runAi = async (): Promise<void> => {
    if (!chapter || !providerId || readOnly || !beginImmediateOperation()) return;
    setBatchFilter(null);
    let started = false;
    try {
      const versionId = await chooseReviewVersion(bridge, projectId, chapter, source, setNotice);
      if (!versionId) return;
      setVersionScope(versionId);
      const outcome = await bridge.generation.start({
        projectId,
        chapterId: chapter.id,
        baseDraftId: null,
        baseDraftRevision: null,
        providerId,
        continuationOfRunId: null,
        intent: {
          runType: 'validate',
          sourceVersionId: versionId,
          ...(source !== 'final' ? { reviewSnapshot: true as const } : {}),
        },
      });
      if (outcome.state === 'success') {
        started = true;
        setActiveRun(outcome.data.run);
        setNotice(`智能语义检查已启动 · ${generationStageLabel(outcome.data.run.stage)}`);
      } else {
        setNotice(outcome.state === 'failure' ? authorErrorSummary(outcome.error) : '请求已取消。');
      }
    } finally {
      endImmediateOperation(started);
    }
  };

  const updateIssue = async (
    issue: ValidationIssue,
    action: (typeof ISSUE_ACTIONS)[number][0],
  ): Promise<void> => {
    if (readOnly || !beginImmediateOperation()) return;
    try {
      const outcome = await bridge.validation.updateIssue({
        projectId,
        issueId: issue.issueId,
        action,
      });
      if (outcome.state === 'success') setCatalog(outcome.data);
      else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      endImmediateOperation();
    }
  };

  const createTodo = async (issue: ValidationIssue): Promise<void> => {
    if (readOnly || !beginImmediateOperation()) return;
    try {
      const outcome = await bridge.validation.createTodoFromIssue({
        projectId,
        issueId: issue.issueId,
      });
      if (outcome.state === 'success') {
        setCatalog(outcome.data);
        setNotice('已创建与问题原文位置关联的修改任务。');
      } else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      endImmediateOperation();
    }
  };

  const rememberException = async (issue: ValidationIssue): Promise<void> => {
    if (readOnly || !beginImmediateOperation()) return;
    const selected = await authorSelect({
      title: '选择例外类型',
      options: [
        '倒叙',
        '梦境',
        '幻觉',
        '谎言',
        '不可靠叙述',
        '隐藏身份',
        '特殊规则',
        '时间循环',
        '替身',
        '平行世界',
        '作者有意',
        '自定义',
      ].map((label) => ({ value: label, label })),
      initialValue: '作者有意',
      confirmLabel: '继续',
    });
    if (selected === null) {
      endImmediateOperation();
      return;
    }
    const exceptionType = validationExceptionType(selected);
    if (!exceptionType) {
      setNotice('例外类型无法识别，未保存。');
      endImmediateOperation();
      return;
    }
    const notes =
      (await authorPrompt({
        title: '补充说明（可选）',
        initialValue: '',
        confirmLabel: '保存例外',
      })) ?? '';
    try {
      const outcome = await bridge.validation.rememberException({
        projectId,
        issueId: issue.issueId,
        exceptionType,
        scopeType: 'issue',
        notes,
      });
      if (outcome.state === 'success') {
        setCatalog(outcome.data);
        setNotice('已记住这个例外；后续检查会读取该例外，当前问题已忽略。');
      } else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      endImmediateOperation();
    }
  };

  const addComment = async (issue: ValidationIssue): Promise<void> => {
    if (readOnly || !beginImmediateOperation()) return;
    const body = (
      await authorPrompt({ title: '添加审阅批注', multiline: true, confirmLabel: '保存批注' })
    )?.trim();
    if (!body) {
      endImmediateOperation();
      return;
    }
    try {
      const outcome = await bridge.validation.addComment({
        projectId,
        issueId: issue.issueId,
        chapterId: issue.anchor.chapterId,
        sourceVersionId: issue.anchor.versionId,
        logicalBlockId: issue.anchor.logicalBlockId,
        body,
      });
      if (outcome.state === 'success') setCatalog(outcome.data);
      else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      endImmediateOperation();
    }
  };

  const updateComment = async (commentId: string, action: 'resolve' | 'reopen'): Promise<void> => {
    if (readOnly || !beginImmediateOperation()) return;
    try {
      const outcome =
        action === 'resolve'
          ? await bridge.validation.resolveComment({ projectId, commentId })
          : await bridge.validation.reopenComment({ projectId, commentId });
      if (outcome.state === 'success') setCatalog(outcome.data);
      else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      endImmediateOperation();
    }
  };

  const runCommentBatch = async (action: 'resolve' | 'reopen' | 'tag'): Promise<void> => {
    if (readOnly || selectedCommentIds.size === 0 || !beginImmediateOperation()) return;
    const tags =
      action === 'tag'
        ? (
            (await authorPrompt({
              title: '给所选批注添加标签',
              message: '多个标签用逗号分隔。',
              initialValue: '',
              confirmLabel: '添加标签',
            })) ?? ''
          )
            .split(/[,，]/u)
            .map((tag) => tag.trim())
            .filter(Boolean)
        : [];
    if (action === 'tag' && tags.length === 0) {
      endImmediateOperation();
      return;
    }
    const selectedCount = selectedCommentIds.size;
    try {
      const outcome = await bridge.validation.batchComments({
        projectId,
        commentIds: [...selectedCommentIds],
        action,
        tags,
      });
      if (outcome.state === 'success') {
        setCatalog(outcome.data);
        setSelectedCommentIds(new Set());
        setNotice(`已批量处理 ${selectedCount} 条批注。`);
      } else if (outcome.state === 'failure') {
        setNotice(authorErrorSummary(outcome.error));
      }
    } finally {
      endImmediateOperation();
    }
  };

  const saveTodo = async (todo: NonNullable<ValidationCatalog['todos']>[number]): Promise<void> => {
    if (readOnly || !beginImmediateOperation()) return;
    try {
      const outcome = await bridge.validation.saveTodo({
        projectId,
        todoId: todo.todoId,
        chapterId: todo.chapterId,
        sceneBeatId: todo.sceneBeatId,
        logicalBlockId: todo.logicalBlockId,
        title: todo.title,
        status: todo.status === 'open' ? 'done' : 'open',
      });
      if (outcome.state === 'success') setCatalog(outcome.data);
      else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      endImmediateOperation();
    }
  };

  const disableException = async (exceptionId: string): Promise<void> => {
    if (readOnly || !beginImmediateOperation()) return;
    try {
      const outcome = await bridge.validation.disableException({ projectId, exceptionId });
      if (outcome.state === 'success') setCatalog(outcome.data);
      else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      endImmediateOperation();
    }
  };

  const toggleCommentSelection = (commentId: string, checked: boolean): void => {
    setSelectedCommentIds((current) => {
      const next = new Set(current);
      if (checked) next.add(commentId);
      else next.delete(commentId);
      return next;
    });
  };

  const navigateToIssue = (issue: ValidationIssue): void => {
    if (!issue.anchor.chapterId) {
      setNotice('该问题没有章节原文位置，无法进行精准跳转。');
      return;
    }
    onNavigate({
      type: 'validation-issue',
      projectId,
      issueId: issue.issueId,
      chapterId: issue.anchor.chapterId,
      versionId: issue.anchor.versionId,
      logicalBlockId: issue.anchor.logicalBlockId,
    });
  };

  const navigateToDraftLocation = (
    targetChapterId: string | null,
    logicalBlockId: string | null,
    label: string,
  ): void => {
    if (!targetChapterId) {
      setNotice(`${label}没有章节原文位置，无法进行精准跳转。`);
      return;
    }
    onNavigate({
      type: 'draft-block',
      projectId,
      chapterId: targetChapterId,
      logicalBlockId,
      query: null,
    });
  };

  return (
    <section className="checks-workbench" data-checks-workbench aria-label="内容检查工作台">
      <header className="feature-heading">
        <div>
          <p className="eyebrow">内容检查</p>
          <h1>规则与智能语义检查</h1>
          <p>从问题回到原文，逐条核对依据。采纳、忽略，或留作下一次修改，由你决定。</p>
        </div>
      </header>
      <nav className="feature-tabs" aria-label="内容检查工作台分区">
        {(
          [
            ['checks', '内容检查'],
            ['search', '搜索'],
            ['rhythm', '写作统计'],
            ['review', '任务与批注'],
          ] as const
        ).map(([section, label]) => (
          <button
            aria-pressed={activeSection === section}
            data-checks-section={section}
            key={section}
            type="button"
            onClick={() => setActiveSection(section)}
          >
            {label}
          </button>
        ))}
      </nav>
      <section data-checks-section-panel="search" hidden={activeSection !== 'search'}>
        <SearchPanel
          bridge={bridge}
          projectId={projectId}
          readOnly={readOnly}
          onNavigate={onNavigate}
        />
      </section>
      <section data-checks-section-panel="rhythm" hidden={activeSection !== 'rhythm'}>
        <RhythmPanel
          key={projectId}
          onOpen={(id) => navigateToDraftLocation(id, null, '写作统计')}
          bridge={bridge}
          projectId={projectId}
          readOnly={readOnly}
        />
      </section>
      <div data-checks-section-panel="checks" hidden={activeSection !== 'checks'}>
        <section className="feature-card checks-run-card">
          <div className="feature-card__heading">
            <div>
              <h2>检查一章</h2>
              <p>规则检查在本地运行，语义检查会将所选版本与参考资料发给指定模型。</p>
            </div>
          </div>
          <div className="filter-bar">
            <label>
              检查章节
              <select
                disabled={pending}
                value={chapterId}
                onChange={(event) => {
                  setChapterId(event.target.value);
                  setBatchFilter(null);
                  setVersionScope(null);
                }}
              >
                <option value="">选择章节</option>
                {chapters.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                    {item.finalVersionId ? '' : '（尚未定稿）'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              检查版本
              <select
                value={source}
                disabled={pending}
                onChange={(event) => {
                  setSource(event.target.value as typeof source);
                  setVersionScope(null);
                  setBatchFilter(null);
                }}
              >
                <option value="final">当前定稿</option>
                <option value="draft">当前已保存稿</option>
                <option value="history">选择历史版本…</option>
              </select>
            </label>
            <label>
              智能连接
              <select
                disabled={pending}
                value={providerId}
                onChange={(event) => setProviderId(event.target.value)}
              >
                <option value="">选择智能连接</option>
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <input
                checked={includeClosed}
                type="checkbox"
                onChange={(event) => setIncludeClosed(event.target.checked)}
              />
              包含已处理问题
            </label>
            <button
              className="primary-button"
              disabled={
                pending || readOnly || !chapter || (source === 'final' && !chapter.finalVersionId)
              }
              onClick={runRules}
            >
              运行规则检查
            </button>
            <button
              disabled={
                pending ||
                readOnly ||
                !chapter ||
                (source === 'final' && !chapter.finalVersionId) ||
                !providerId
              }
              onClick={runAi}
            >
              运行智能语义检查
            </button>
          </div>
          {source === 'draft' ? (
            <p className="workbench-hint">检查时将保留一份只读历史版本。正文与原定稿不变。</p>
          ) : source === 'final' && !chapter?.finalVersionId ? (
            <p className="workbench-hint">尚未定稿时，可选择当前已保存稿或历史版本。</p>
          ) : !providerId ? (
            <p className="workbench-hint">
              可以直接运行规则检查。要核对剧情语义，请先选择智能连接。
            </p>
          ) : null}
          <p className="feature-status" role="status">
            {notice}
          </p>
        </section>

        <section className="feature-card">
          <div className="feature-card__heading">
            <h2>问题清单</h2>
            {batchFilter ? (
              <button type="button" onClick={() => setBatchFilter(null)}>
                查看全部检查
              </button>
            ) : null}
            {versionScope && chapter ? (
              <button type="button" onClick={() => setVersionScope(null)}>
                查看本章全部版本检查
              </button>
            ) : null}
            {catalog ? <span className="feature-count">{visibleIssues.length} 项</span> : null}
          </div>
          {batchFilter && catalog ? (
            batchById.has(batchFilter) ? (
              <p role="status">已定位本次检查 · {batchById.get(batchFilter)?.issueCount ?? 0} 项</p>
            ) : (
              <p role="alert">该次检查结果已删除或不可用。</p>
            )
          ) : null}
          {catalog && (
            <IssueFilters
              issueFilters={issueFilters}
              setIssueFilters={setIssueFilters}
              availableCommentIssueTypes={availableCommentIssueTypes}
            />
          )}
          {catalog && visibleIssues.length === 0 ? (
            <div className="workbench-empty workbench-empty--compact">
              <h3>当前筛选范围没有检查问题。</h3>
              {!batchFilter ? (
                <p>运行一次检查，或勾选“包含已处理问题”查看之前的处理记录。</p>
              ) : null}
            </div>
          ) : (
            <div className="ledger-list">
              {visibleIssues.map((issue) => (
                <article
                  className="ledger-record"
                  data-validation-issue={issue.issueId}
                  data-issue-severity={issue.severity}
                  key={issue.issueId}
                >
                  <h3>
                    {issueTypeLabel(issue.issueType)} · {authorStatusLabel(issue.severity)}
                  </h3>
                  <p>
                    {issue.source === 'rule' ? '确定性规则' : '智能语义检查'} ·{' '}
                    {authorStatusLabel(issue.status)} · 原文位置{' '}
                    {issue.anchor.state === 'current' ? '当前定稿' : '非当前定稿，请核对原文'} ·
                    语义上下文{' '}
                    {batchById.get(issue.batchId)?.semanticFreshness === 'current'
                      ? '有效'
                      : '已经变化'}
                  </p>
                  <p>{issue.rationale}</p>
                  {issue.currentEvidenceIds.length > 0 || issue.conflictEvidenceIds.length > 0 ? (
                    <div className="validation-evidence-pair" data-validation-evidence-pair>
                      <p>当前依据：{issue.currentEvidenceIds.join(' · ') || '无'}</p>
                      <p>冲突依据：{issue.conflictEvidenceIds.join(' · ') || '无'}</p>
                    </div>
                  ) : null}
                  {issue.anchor.textQuote ? (
                    <blockquote>{issue.anchor.textQuote}</blockquote>
                  ) : null}
                  {issue.suggestion ? (
                    <p className="validation-suggestion">修改建议：{issue.suggestion}</p>
                  ) : null}
                  <details>
                    <summary>技术详情</summary>
                    <p>来源版本：{issue.anchor.versionId ?? '作品级问题'}</p>
                    <p>正文段落标识：{issue.anchor.logicalBlockId ?? '没有正文段落位置'}</p>
                    <p>内容依据标识：{issue.evidenceIds.join(' · ') || '无'}</p>
                  </details>
                  <div className="inline-actions">
                    <button
                      data-author-return-key={`validation-issue:${issue.issueId}`}
                      disabled={!issue.anchor.chapterId}
                      type="button"
                      onClick={() => navigateToIssue(issue)}
                    >
                      前往原文
                    </button>
                    {ISSUE_ACTIONS.map(([action, label]) => (
                      <button
                        disabled={readOnly || pending}
                        key={action}
                        type="button"
                        onClick={() => void updateIssue(issue, action)}
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      data-remember-validation-exception={issue.issueId}
                      disabled={readOnly || pending}
                      type="button"
                      onClick={() => void rememberException(issue)}
                    >
                      记住这个例外
                    </button>
                    <button
                      disabled={readOnly || pending}
                      type="button"
                      onClick={() => void createTodo(issue)}
                    >
                      转为修改任务
                    </button>
                    <button
                      disabled={readOnly || pending}
                      type="button"
                      onClick={() => void addComment(issue)}
                    >
                      添加批注
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
      <section
        className="feature-card"
        data-checks-section-panel="review"
        hidden={activeSection !== 'review'}
      >
        <h2>修改任务与批注</h2>
        {(catalog?.todos ?? []).map((todo) => (
          <article className="ledger-record" data-writing-todo={todo.todoId} key={todo.todoId}>
            <p>
              {todo.title} · {todo.status === 'open' ? '待处理' : '已完成'}
            </p>
            <div className="inline-actions">
              <button
                data-author-return-key={`story-todo:${todo.todoId}`}
                disabled={!todo.chapterId}
                type="button"
                onClick={() =>
                  navigateToDraftLocation(todo.chapterId, todo.logicalBlockId, '该任务')
                }
              >
                前往原文
              </button>
              <button
                disabled={readOnly || pending}
                type="button"
                onClick={() => void saveTodo(todo)}
              >
                {todo.status === 'open' ? '标记完成' : '重新打开'}
              </button>
            </div>
          </article>
        ))}
        <div className="filter-bar" data-comment-workflow-filters>
          <label>
            批注状态
            <select
              value={commentStatus}
              onChange={(event) => setCommentStatus(event.target.value as typeof commentStatus)}
            >
              <option value="all">全部</option>
              <option value="open">待处理</option>
              <option value="resolved">已处理</option>
            </select>
          </label>
          <label>
            来源
            <select
              value={commentSource}
              onChange={(event) => setCommentSource(event.target.value as typeof commentSource)}
            >
              <option value="all">全部</option>
              <option value="validation">检查问题</option>
              <option value="manual">作者批注</option>
            </select>
          </label>
          <label>
            标签
            <select value={commentTag} onChange={(event) => setCommentTag(event.target.value)}>
              <option value="">全部标签</option>
              {availableCommentTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </label>
          <label>
            人物
            <select
              value={commentCharacterTag}
              onChange={(event) => setCommentCharacterTag(event.target.value)}
            >
              <option value="">全部人物</option>
              {availableCommentCharacters.map((tag) => (
                <option key={tag} value={tag}>
                  {tag.slice(3)}
                </option>
              ))}
            </select>
          </label>
          <label>
            问题类型
            <select
              value={commentIssueType}
              onChange={(event) => setCommentIssueType(event.target.value)}
            >
              <option value="">全部类型</option>
              {availableCommentIssueTypes.map((issueType) => (
                <option key={issueType} value={issueType}>
                  {issueTypeLabel(issueType)}
                </option>
              ))}
            </select>
          </label>
          <div className="inline-actions">
            <span role="status">已选择 {selectedCommentIds.size} 条当前可见批注</span>
            <button
              disabled={readOnly || pending || selectedCommentIds.size === 0}
              type="button"
              onClick={() => void runCommentBatch('resolve')}
            >
              批量处理
            </button>
            <button
              disabled={readOnly || pending || selectedCommentIds.size === 0}
              type="button"
              onClick={() => void runCommentBatch('reopen')}
            >
              批量重开
            </button>
            <button
              disabled={readOnly || pending || selectedCommentIds.size === 0}
              type="button"
              onClick={() => void runCommentBatch('tag')}
            >
              批量加标签
            </button>
          </div>
        </div>
        {visibleComments.map((comment) => (
          <article
            className="ledger-record"
            data-story-comment={comment.commentId}
            key={comment.commentId}
          >
            <label className="ledger-record__select">
              <input
                aria-label="选择批注"
                checked={selectedCommentIds.has(comment.commentId)}
                type="checkbox"
                onChange={(event) =>
                  toggleCommentSelection(comment.commentId, event.target.checked)
                }
              />
              选择
            </label>
            <p>{comment.body}</p>
            <p>
              {comment.status === 'open' ? '待处理' : '已处理'} ·{' '}
              {comment.validationIssueId ? '检查问题' : '作者批注'}
            </p>
            {(comment.tags ?? []).length > 0 ? (
              <p>标签：{(comment.tags ?? []).join(' · ')}</p>
            ) : null}
            <div className="inline-actions">
              <button
                data-author-return-key={`comment:${comment.commentId}`}
                disabled={!comment.chapterId}
                type="button"
                onClick={() =>
                  navigateToDraftLocation(comment.chapterId, comment.logicalBlockId, '该批注')
                }
              >
                前往原文
              </button>
              <button
                disabled={readOnly || pending}
                type="button"
                onClick={() =>
                  void updateComment(
                    comment.commentId,
                    comment.status === 'open' ? 'resolve' : 'reopen',
                  )
                }
              >
                {comment.status === 'open' ? '标记批注已处理' : '重新打开批注'}
              </button>
            </div>
          </article>
        ))}
        {(catalog?.exceptions ?? []).map((exception) => (
          <article className="ledger-record" key={exception.exceptionId}>
            <p>
              已记住的例外 · {exceptionTypeLabel(exception.exceptionType)} ·{' '}
              {exception.active ? '生效中' : '已停用'}
            </p>
            {exception.notes ? <p>{exception.notes}</p> : null}
            {exception.active ? (
              <button
                disabled={readOnly || pending}
                type="button"
                onClick={() => void disableException(exception.exceptionId)}
              >
                停用此例外
              </button>
            ) : null}
          </article>
        ))}
      </section>
    </section>
  );
}

function validationExceptionType(value: string) {
  const normalized = value.trim().toLowerCase();
  const values = {
    倒叙: 'flashback',
    flashback: 'flashback',
    梦境: 'dream',
    dream: 'dream',
    幻觉: 'illusion',
    illusion: 'illusion',
    谎言: 'lie',
    lie: 'lie',
    不可靠叙述: 'unreliable_narration',
    隐藏身份: 'hidden_identity',
    特殊规则: 'special_rule',
    时间循环: 'time_loop',
    替身: 'double',
    平行世界: 'parallel_world',
    作者有意: 'intentional_exception',
    自定义: 'custom',
    custom: 'custom',
  } as const;
  return values[normalized as keyof typeof values] ?? null;
}

function exceptionTypeLabel(value: string): string {
  const labels: Readonly<Record<string, string>> = {
    flashback: '倒叙',
    dream: '梦境',
    illusion: '幻觉',
    lie: '谎言',
    unreliable_narration: '不可靠叙述',
    hidden_identity: '隐藏身份',
    special_rule: '特殊规则',
    time_loop: '时间循环',
    double: '替身',
    parallel_world: '平行世界',
    intentional_exception: '作者有意',
    custom: '自定义',
  };
  return labels[value] ?? value;
}

function generationStageLabel(stage: string): string {
  if (stage === 'queued') return '等待开始';
  if (stage === 'calling_model') return '正在调用智能模型';
  if (stage === 'streaming') return '正在接收内容';
  if (stage === 'validating') return '正在检查结果';
  if (stage === 'persisting') return '正在保存';
  return '处理中';
}
