import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  journalCurrentDayWindow,
  journalCurrentWeekWindow,
  journalDateRangeWindow,
  normalizeJournalTimeZone,
  type GenerationRun,
  type JournalCatalog,
  type JournalEntry,
  type JournalNavigationReference,
  type JournalPeriodType,
  type JournalSchedule,
  type ProviderSummary,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { authorPrompt } from '../../runtime/author-dialog.js';
import { useUnsavedChangesGuard } from '../../runtime/unsaved-changes.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';

interface JournalWorkbenchProps {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly readOnly: boolean;
  readonly selectedEntryId?: string | null;
  readonly onNavigate: (target: AuthorNavigationTarget) => void;
}

function journalBridge() {
  if (!window.worldforgeJournal) throw new Error('创作日志桥接未就绪。');
  return window.worldforgeJournal;
}

function navigationTarget(
  projectId: string,
  reference: JournalNavigationReference,
): AuthorNavigationTarget {
  if (reference.targetType === 'chapter') {
    return {
      type: 'research-link-target',
      projectId,
      targetType: 'chapter',
      targetId: reference.targetId,
    };
  }
  if (reference.targetType === 'version') {
    return {
      type: 'version',
      projectId,
      chapterId: reference.chapterId,
      versionId: reference.targetId,
      query: null,
    };
  }
  if (reference.targetType === 'entity') {
    return { type: 'entity', projectId, entityId: reference.targetId, query: null };
  }
  if (reference.targetType === 'idea') {
    return {
      type: 'research-link-target',
      projectId,
      targetType: 'idea',
      targetId: reference.targetId,
    };
  }
  return {
    type: 'validation-issue',
    projectId,
    issueId: reference.targetId,
    chapterId: reference.chapterId,
    versionId: reference.versionId,
    logicalBlockId: reference.logicalBlockId,
  };
}

function formatPeriod(entry: JournalEntry, timeZone: string): string {
  const kind =
    entry.periodType === 'daily' ? '每日' : entry.periodType === 'weekly' ? '每周' : '手动';
  const options: Intl.DateTimeFormatOptions = { timeZone };
  return `${kind} · ${new Date(entry.periodStart).toLocaleString('zh-CN', options)} — ${new Date(entry.periodEnd).toLocaleString('zh-CN', options)}`;
}

function statusText(entry: JournalEntry): string {
  if (entry.status === 'ready') return '智能复盘已生成';
  if (entry.status === 'ai_failed') return '智能复盘暂不可用';
  if (entry.status === 'ai_pending') return '智能复盘生成中';
  return '确定性复盘';
}

export function JournalWorkbench({
  bridge,
  projectId,
  readOnly,
  onNavigate,
  selectedEntryId,
}: JournalWorkbenchProps) {
  const [catalog, setCatalog] = useState<JournalCatalog | null>(null);
  const [providers, setProviders] = useState<readonly ProviderSummary[]>([]);
  const [providerId, setProviderId] = useState('');
  const [projectTimeZone, setProjectTimeZone] = useState('Asia/Shanghai');
  const [pending, setPending] = useState<string | null>(null);
  const operationRef = useRef<string | null>(null);
  const dirtyNoteIds = useRef<Map<string, number>>(new Map());
  const noteEditRevision = useRef(0);
  const { markDirty, clearDirty } = useUnsavedChangesGuard('创作日志备注');
  const [activeRun, setActiveRun] = useState<GenerationRun | null>(null);
  const [focusedEntryId, setFocusedEntryId] = useState(selectedEntryId ?? null);
  const [expandedId, setExpandedId] = useState<string | null>(selectedEntryId ?? null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [notice, setNotice] = useState('创作日志只读取已有记录，不改动正文、设定或规划。');
  const pendingAiEntry = catalog?.entries.find(
    (entry) => entry.status === 'ai_pending' && entry.generationRunId,
  );

  const applyCatalog = useCallback((next: JournalCatalog) => {
    setCatalog(next);
    setNoteDrafts((current) => ({
      ...Object.fromEntries(next.entries.map((entry) => [entry.id, entry.authorNote ?? ''])),
      ...Object.fromEntries([...dirtyNoteIds.current.keys()].map((id) => [id, current[id] ?? ''])),
    }));
  }, []);

  const beginOperation = useCallback((key: string): boolean => {
    if (operationRef.current) return false;
    operationRef.current = key;
    setPending(key);
    return true;
  }, []);

  const endOperation = useCallback((key: string): void => {
    if (operationRef.current !== key) return;
    operationRef.current = null;
    setPending(null);
  }, []);

  const reload = useCallback(async () => {
    try {
      const result = await journalBridge().list({
        projectId,
        limit: 30,
        before: null,
        ...(focusedEntryId ? { entryId: focusedEntryId } : {}),
      });
      if (result.ok) applyCatalog(result.data);
      else setNotice(`创作日志读取失败：${result.error.message}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '创作日志读取失败。');
    }
  }, [applyCatalog, projectId, focusedEntryId]);

  useEffect(() => {
    dirtyNoteIds.current.clear();
    clearDirty();
    operationRef.current = null;
    setPending(null);
    setProjectTimeZone('Asia/Shanghai');
    return () => {
      operationRef.current = null;
    };
  }, [clearDirty, projectId]);

  useEffect(() => {
    let active = true;
    const rhythmRequest =
      typeof bridge.rhythm?.get === 'function'
        ? bridge.rhythm.get({ projectId }, { mode: 'share' })
        : Promise.resolve(null);
    void Promise.all([
      focusedEntryId
        ? journalBridge().list({ projectId, limit: 30, before: null, entryId: focusedEntryId })
        : journalBridge().catchUp({ projectId }),
      bridge.providers.list({ mode: 'share' }),
      rhythmRequest,
    ]).then(([journalResult, providerResult, rhythmResult]) => {
      if (!active) return;
      if (journalResult.ok) applyCatalog(journalResult.data);
      else void reload();
      if (providerResult.state === 'success') {
        setProviders(providerResult.data.providers);
        setProviderId(providerResult.data.providers[0]?.id ?? '');
      }
      if (rhythmResult?.state === 'success') {
        setProjectTimeZone(normalizeJournalTimeZone(rhythmResult.data.profile.timeZone));
      }
    });
    return () => {
      active = false;
    };
  }, [applyCatalog, bridge, projectId, reload, focusedEntryId]);

  useEffect(() => {
    const runId = pendingAiEntry?.generationRunId ?? null;
    if (!runId || activeRun) return;
    let active = true;
    void bridge.generation.getRun(projectId, runId, { mode: 'share' }).then((result) => {
      if (!active) return;
      if (result.state !== 'success') {
        setNotice('检测到仍在进行的智能复盘；暂时无法读取进度，已禁止重复启动。');
        return;
      }
      if (
        result.data.status === 'succeeded' ||
        result.data.status === 'failed' ||
        result.data.status === 'cancelled'
      ) {
        void reload();
        return;
      }
      setActiveRun(result.data);
      setNotice('已重新接管正在进行的智能复盘。');
    });
    return () => {
      active = false;
    };
  }, [activeRun, bridge, pendingAiEntry?.generationRunId, projectId, reload]);

  useEffect(() => {
    if (!activeRun) return;
    let active = true;
    let timer: number | null = null;
    const poll = async () => {
      const result = await bridge.generation.getRun(projectId, activeRun.runId, { mode: 'share' });
      if (!active) return;
      if (result.state !== 'success') {
        setActiveRun(null);
        return;
      }
      if (result.data.status === 'succeeded') {
        setActiveRun(null);
        setNotice('智能复盘已生成。');
        await reload();
        return;
      }
      if (result.data.status === 'failed' || result.data.status === 'cancelled') {
        setActiveRun(null);
        setNotice('智能复盘未完成，确定性日志仍可正常使用。');
        await reload();
        return;
      }
      setActiveRun(result.data);
      timer = window.setTimeout(() => void poll(), 750);
    };
    timer = window.setTimeout(() => void poll(), 250);
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [activeRun, bridge, projectId, reload]);

  const generate = async (
    periodType: JournalPeriodType,
    periodStart: string,
    periodEnd: string,
  ) => {
    if (readOnly || !beginOperation('generate')) return;
    try {
      const result = await journalBridge().generate({
        projectId,
        periodType,
        periodStart,
        periodEnd,
      });
      if (result.ok) {
        if (focusedEntryId) await reload();
        else applyCatalog(result.data);
        setNotice('复盘已按真实项目记录生成。');
      } else setNotice(`复盘生成失败：${result.error.message}`);
    } finally {
      endOperation('generate');
    }
  };

  const generateCustom = async () => {
    if (!customStart || !customEnd) {
      setNotice('请先选择复盘起止日期。');
      return;
    }
    if (customStart > customEnd) {
      setNotice('复盘结束日期必须晚于或等于开始日期。');
      return;
    }
    try {
      const window = journalDateRangeWindow(customStart, customEnd, projectTimeZone);
      await generate('manual', window.start, window.end);
    } catch {
      setNotice('复盘日期范围无效，请重新选择。');
    }
  };

  const updateSchedule = async (schedule: JournalSchedule) => {
    if (readOnly || !beginOperation('schedule')) return;
    try {
      const result = await journalBridge().updatePreferences({ projectId, schedule });
      if (result.ok) {
        if (focusedEntryId) await reload();
        else applyCatalog(result.data);
        setNotice(schedule === 'off' ? '定时复盘已关闭。' : '定时复盘设置已保存。');
      } else setNotice(result.error.message);
    } finally {
      endOperation('schedule');
    }
  };

  const saveNote = async (entry: JournalEntry) => {
    const operationKey = `note:${entry.id}`;
    if (readOnly || !beginOperation(operationKey)) return;
    const revision = dirtyNoteIds.current.get(entry.id);
    try {
      const result = await journalBridge().updateNote({
        projectId,
        entryId: entry.id,
        expectedUpdatedAt: entry.updatedAt,
        authorNote: noteDrafts[entry.id]?.trim() || null,
      });
      if (result.ok) {
        const unchanged = dirtyNoteIds.current.get(entry.id) === revision;
        if (unchanged) dirtyNoteIds.current.delete(entry.id);
        if (dirtyNoteIds.current.size === 0) clearDirty();
        if (focusedEntryId) await reload();
        else applyCatalog(result.data);
        setNotice(unchanged ? '作者备注已保存。' : '已保存提交内容，后续修改尚未保存。');
      } else {
        setNotice(`备注保存失败：${result.error.message}`);
        await reload();
      }
    } finally {
      endOperation(operationKey);
    }
  };

  const promoteAuthorFeedback = async (entry: JournalEntry) => {
    const operationKey = `feedback:${projectId}:${entry.id}`;
    if (
      readOnly ||
      !entry.authorNote?.trim() ||
      dirtyNoteIds.current.has(entry.id) ||
      !beginOperation(operationKey)
    ) {
      return;
    }
    try {
      const outcome = await bridge.longformAi.getSettings(projectId, { mode: 'share' });
      if (operationRef.current !== operationKey) return;
      if (outcome.state !== 'success') {
        if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
        return;
      }
      const settings = outcome.data;
      const profile = settings.styleProfiles.find(
        (item) => item.id === settings.activeStyleProfileId,
      );
      if (!profile) {
        setNotice('请先在长篇创作设置中选择当前文风档案，再记录创作偏好。');
        return;
      }
      const confirmed = await authorPrompt({
        title: '将作者复盘记入文风档案',
        message: `只保存你确认的、以后应遵循的写作偏好到“${profile.name}”。可以先修改本期备注中的经历和细节；不会自动学习或改写正文。`,
        initialValue: entry.authorNote,
        multiline: true,
        confirmLabel: '确认加入偏好',
      });
      if (operationRef.current !== operationKey || confirmed === null) return;
      const instruction = confirmed.trim();
      if (instruction.length === 0 || instruction.length > 2_000) {
        setNotice('请填写不超过 2000 字、可重复使用的一条创作偏好。');
        return;
      }
      if (profile.instructions.includes(instruction)) {
        setNotice('当前文风档案已包含这条创作偏好。');
        return;
      }
      if (profile.instructions.length >= 32) {
        setNotice('当前文风档案已有 32 条说明，请先整理已有偏好。');
        return;
      }
      const saved = await bridge.longformAi.updateSettings(
        {
          projectId,
          authority: 'author',
          expectedUpdatedAt: settings.updatedAt,
          settings: {
            schemaVersion: 1,
            webNovel: settings.webNovel,
            activeStyleProfileId: settings.activeStyleProfileId,
            taskRoutes: settings.taskRoutes,
            styleProfiles: settings.styleProfiles.map((item) =>
              item.id === profile.id
                ? { ...item, instructions: [...item.instructions, instruction] }
                : item,
            ),
          },
        },
        { mode: 'reject', requestKey: `longform-settings-save:${projectId}` },
      );
      if (operationRef.current !== operationKey) return;
      if (saved.state === 'success') {
        setNotice('创作偏好已加入当前文风档案，用于后续生成；正文与设定未修改。');
      } else if (saved.state === 'failure') {
        setNotice(`创作偏好保存失败：${authorErrorSummary(saved.error)}`);
      }
    } catch (error) {
      if (operationRef.current === operationKey) {
        setNotice(error instanceof Error ? error.message : '创作偏好保存失败。');
      }
    } finally {
      endOperation(operationKey);
    }
  };

  const startAi = async (entry: JournalEntry) => {
    const operationKey = `ai:${entry.id}`;
    if (!providerId || readOnly) return;
    if (pendingAiEntry || activeRun) {
      setNotice('已有智能复盘正在进行，已阻止重复启动。');
      return;
    }
    if (!beginOperation(operationKey)) return;
    const result = await bridge.generation.start(
      {
        projectId,
        scopeType: 'project',
        scopeId: projectId,
        chapterId: null,
        baseDraftId: null,
        baseDraftRevision: null,
        providerId,
        continuationOfRunId: null,
        intent: { runType: 'journal_summarize', journalEntryId: entry.id },
      },
      { mode: 'replace', laneKey: `journal:${projectId}:${entry.id}` },
    );
    endOperation(operationKey);
    if (result.state === 'success') {
      setActiveRun(result.data.run);
      await reload();
      setNotice('智能复盘已启动；确定性日志可继续使用。');
    } else if (result.state === 'failure') {
      const failed = await journalBridge().markAiFailed({
        projectId,
        entryId: entry.id,
        generationRunId: null,
      });
      if (failed.ok) {
        if (focusedEntryId) await reload();
        else applyCatalog(failed.data);
      }
      setNotice(`智能复盘未启动：${authorErrorSummary(result.error)}`);
    }
  };

  const loadMore = async () => {
    if (!catalog?.nextCursor || !beginOperation('more')) return;
    try {
      const result = await journalBridge().list({
        projectId,
        limit: 30,
        before: catalog.nextCursor,
      });
      if (result.ok) {
        setCatalog({
          ...result.data,
          entries: [...catalog.entries, ...result.data.entries],
        });
        setNoteDrafts((current) => ({
          ...current,
          ...Object.fromEntries(
            result.data.entries.map((entry) => [entry.id, entry.authorNote ?? '']),
          ),
        }));
      }
    } finally {
      endOperation('more');
    }
  };

  const providerOptions = useMemo(
    () => providers.map((provider) => ({ id: provider.id, label: provider.name })),
    [providers],
  );

  return (
    <section className="feature-workbench journal-workbench" data-testid="journal-workbench">
      <header className="feature-heading">
        <div>
          <p className="eyebrow">长期项目复盘</p>
          <h1>创作日志</h1>
          <p>回看写下的文字、做过的决定，留住下一次创作值得沿用的方法。</p>
          <small>日期窗口按作品时区 {projectTimeZone} 计算。</small>
        </div>
        <div className="feature-heading__actions">
          <button
            className="primary-button"
            type="button"
            disabled={readOnly || pending !== null}
            onClick={() => {
              const window = journalCurrentDayWindow(new Date(), projectTimeZone);
              void generate('manual', window.start, window.end);
            }}
          >
            今日复盘
          </button>
          <button
            type="button"
            disabled={readOnly || pending !== null}
            onClick={() => {
              const window = journalCurrentWeekWindow(new Date(), projectTimeZone);
              void generate('manual', window.start, window.end);
            }}
          >
            本周复盘
          </button>
        </div>
      </header>

      <p className="feature-status" role="status" aria-live="polite">
        {notice}
      </p>

      <div className="journal-toolbar">
        <label>
          定时复盘
          <select
            value={catalog?.preferences.schedule ?? 'off'}
            disabled={readOnly || pending !== null}
            onChange={(event) => void updateSchedule(event.target.value as JournalSchedule)}
          >
            <option value="off">关闭</option>
            <option value="daily">每日</option>
            <option value="weekly">每周</option>
          </select>
        </label>
        <label>
          智能连接
          <select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
            <option value="">仅确定性复盘</option>
            {providerOptions.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          起始日期
          <input
            type="date"
            value={customStart}
            onChange={(event) => setCustomStart(event.target.value)}
          />
        </label>
        <label>
          结束日期
          <input
            type="date"
            value={customEnd}
            onChange={(event) => setCustomEnd(event.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={readOnly || pending !== null}
          onClick={() => void generateCustom()}
        >
          指定范围复盘
        </button>
      </div>

      {catalog === null ? <p className="empty-state">正在读取创作日志…</p> : null}
      {catalog?.entries.length === 0 ? (
        <div className="workbench-empty">
          <span className="workbench-empty__mark" aria-hidden="true">
            记
          </span>
          <h2>从今天的一笔开始</h2>
          <p>还没有日志。生成一次复盘后，这里会开始积累创作时间线。</p>
          <p>点击“今日复盘”，查看实际写作记录；无需配置智能连接。</p>
        </div>
      ) : null}

      {focusedEntryId ? (
        <div role="status">
          {!catalog
            ? '正在读取本次复盘…'
            : !catalog.entries.some((entry) => entry.id === focusedEntryId)
              ? '该次创作复盘已删除或不可用。'
              : '已定位本次复盘。'}{' '}
          <button type="button" onClick={() => setFocusedEntryId(null)} disabled={pending !== null}>
            查看全部日志
          </button>
        </div>
      ) : null}
      <ol className="journal-timeline">
        {catalog?.entries
          .filter((entry) => !focusedEntryId || entry.id === focusedEntryId)
          .map((entry) => {
            const summary = entry.deterministicSummary;
            const expanded = expandedId === entry.id;
            return (
              <li key={entry.id} className="journal-entry">
                <button
                  className="journal-entry__toggle"
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={expanded ? `journal-entry-${entry.id}` : undefined}
                  onClick={() => setExpandedId(expanded ? null : entry.id)}
                >
                  <strong>{formatPeriod(entry, projectTimeZone)}</strong>
                  <small>{statusText(entry)}</small>
                  <span aria-hidden="true">{expanded ? '收起 −' : '展开 +'}</span>
                </button>
                <dl className="journal-entry__metrics" aria-label="写作量">
                  <div>
                    <dt>净字数</dt>
                    <dd>{summary.writing.netCharacters}</dd>
                  </div>
                  <div>
                    <dt>写作会话</dt>
                    <dd>{summary.writing.sessions}</dd>
                  </div>
                  <div>
                    <dt>定稿</dt>
                    <dd>{summary.versions.finalized}</dd>
                  </div>
                  <div>
                    <dt>采用建议稿</dt>
                    <dd>{summary.generation.acceptedCandidates}</dd>
                  </div>
                  <div>
                    <dt>已处理检查</dt>
                    <dd>{summary.review.validationIssuesResolved}</dd>
                  </div>
                </dl>
                {expanded ? (
                  <div className="journal-entry-detail" id={`journal-entry-${entry.id}`}>
                    <p>
                      活跃 {Math.round(summary.writing.activeSeconds / 60)} 分钟 · 涉及章节{' '}
                      {summary.writing.touchedChapters} · 灵感转换 {summary.ideas.converted} · 备份{' '}
                      {summary.recovery.backupsCreated}
                    </p>
                    <p>
                      故事进展 · 关系变化 {summary.knowledge.relationshipChanges} · 时间线{' '}
                      {summary.knowledge.timelineChanges} · 伏笔{' '}
                      {summary.knowledge.foreshadowingChanges} · 人物成长线{' '}
                      {summary.knowledge.arcChanges}
                    </p>
                    {summary.storyUpdates?.length ? (
                      <details>
                        <summary>
                          本期更新的故事线索（最近 {summary.storyUpdates.length} 项）
                        </summary>
                        <ul>
                          {summary.storyUpdates.map((item, index) => (
                            <li key={index}>
                              {item.kind} · {item.title}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                    {summary.navigationReferences.length > 0 ? (
                      <div className="inline-actions" aria-label="本期相关内容">
                        {summary.navigationReferences.map((reference) => (
                          <button
                            type="button"
                            key={`${reference.targetType}:${reference.targetId}`}
                            onClick={() => onNavigate(navigationTarget(projectId, reference))}
                          >
                            {reference.label}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    <h3>智能复盘</h3>
                    <p>{entry.aiSummary ?? '尚未生成；确定性复盘已完整保存。'}</p>
                    <button
                      type="button"
                      disabled={
                        readOnly ||
                        !providerId ||
                        pending !== null ||
                        activeRun !== null ||
                        pendingAiEntry !== undefined
                      }
                      onClick={() => void startAi(entry)}
                    >
                      {entry.aiSummary ? '重新生成智能复盘' : '生成智能复盘'}
                    </button>
                    <label>
                      作者备注
                      <textarea
                        maxLength={20_000}
                        disabled={readOnly}
                        value={noteDrafts[entry.id] ?? ''}
                        onChange={(event) => {
                          dirtyNoteIds.current.set(entry.id, ++noteEditRevision.current);
                          markDirty();
                          setNoteDrafts((current) => ({
                            ...current,
                            [entry.id]: event.target.value,
                          }));
                        }}
                      />
                    </label>
                    <button
                      className="primary-button"
                      type="button"
                      disabled={readOnly || pending !== null}
                      onClick={() => void saveNote(entry)}
                    >
                      保存备注
                    </button>
                    <button
                      type="button"
                      disabled={
                        readOnly ||
                        pending !== null ||
                        !entry.authorNote?.trim() ||
                        dirtyNoteIds.current.has(entry.id)
                      }
                      onClick={() => void promoteAuthorFeedback(entry)}
                    >
                      记为后续创作偏好
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
      </ol>

      {catalog?.nextCursor ? (
        <button type="button" disabled={pending !== null} onClick={() => void loadMore()}>
          加载更早日志
        </button>
      ) : null}
    </section>
  );
}
