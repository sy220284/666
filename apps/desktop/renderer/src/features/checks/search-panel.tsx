import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

import type {
  ProjectDictionaryEntry,
  ReplacePlan,
  SearchIndexState,
  SearchProjectResult,
  SearchSourceType,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { authorTerm } from '../../presentation/author-terms.js';
import { nextRequestGeneration, RequestGenerationGroup } from '../../runtime/request-generation.js';
import {
  searchResultNavigationTarget,
  type AuthorNavigationTarget,
} from '../../shell/navigation-target.js';

import { RenameReview } from './rename-review.js';
type SearchPanelRequestLane =
  'search' | 'replace' | 'dictionary-read' | 'dictionary-mutation' | 'index';

export function SearchPanel({
  bridge,
  projectId,
  readOnly,
  onNavigate,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly readOnly: boolean;
  readonly onNavigate: (target: AuthorNavigationTarget) => void;
}) {
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [sourceTypes, setSourceTypes] = useState<Set<SearchSourceType>>(
    new Set(['draft', 'version', 'entity', 'research']),
  );
  const [result, setResult] = useState<SearchProjectResult | null>(null);
  const [indexState, setIndexState] = useState<SearchIndexState | null>(null);
  const [plan, setPlan] = useState<ReplacePlan | null>(null);
  const [dictionary, setDictionary] = useState<readonly ProjectDictionaryEntry[]>([]);
  const [, setRequestStateVersion] = useState(0);
  const [notice, setNotice] = useState('搜索覆盖当前稿、历史版本与人物世界设定。');
  const [reloadToken, setReloadToken] = useState(0);
  const [required, setRequired] = useState('');
  const [excluded, setExcluded] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const requestGroup = useRef(new RequestGenerationGroup<SearchPanelRequestLane>()).current;
  const searchPending = requestGroup.isActive('search');
  const replacePending = requestGroup.isActive('replace');
  const dictionaryReadPending = requestGroup.isActive('dictionary-read');
  const dictionaryMutationPending = requestGroup.isActive('dictionary-mutation');
  const dictionaryPending = dictionaryReadPending || dictionaryMutationPending;
  const indexPending = requestGroup.isActive('index');
  const searchToolsPending = searchPending || replacePending || dictionaryPending || indexPending;

  const requestStateChanged = useCallback(
    (): void => setRequestStateVersion(nextRequestGeneration),
    [],
  );
  const beginRequest = useCallback(
    (lane: SearchPanelRequestLane): number => {
      const generation = requestGroup.begin(lane);
      requestStateChanged();
      return generation;
    },
    [requestGroup, requestStateChanged],
  );
  const completeRequest = useCallback(
    (lane: SearchPanelRequestLane, generation: number): void => {
      if (requestGroup.complete(lane, generation)) requestStateChanged();
    },
    [requestGroup, requestStateChanged],
  );
  const isCurrentRequest = useCallback(
    (lane: SearchPanelRequestLane, generation: number): boolean =>
      requestGroup.isCurrent(lane, generation),
    [requestGroup],
  );

  useEffect(() => {
    requestGroup.invalidateAll();
    requestStateChanged();
    setResult(null);
    setPlan(null);
    setIndexState(null);
    setDictionary([]);
    return () => requestGroup.invalidateAll();
  }, [bridge, projectId, requestGroup, requestStateChanged]);

  useEffect(() => {
    const indexGeneration = beginRequest('index');
    const dictionaryGeneration = beginRequest('dictionary-read');
    let active = true;
    setNotice('正在读取当前作品的全文搜索状态…');
    void Promise.all([
      bridge.searchTools.getIndexState({ projectId }, { mode: 'replace' }),
      bridge.searchTools.listDictionary({ projectId }, { mode: 'replace' }),
    ])
      .then(([stateOutcome, dictionaryOutcome]) => {
        if (!active) return;
        const indexCurrent = requestGroup.isCurrent('index', indexGeneration);
        const dictionaryCurrent = requestGroup.isCurrent('dictionary-read', dictionaryGeneration);
        const failures: string[] = [];
        if (indexCurrent && stateOutcome.state === 'success') setIndexState(stateOutcome.data);
        else if (indexCurrent && stateOutcome.state === 'failure')
          failures.push(`全文搜索状态读取失败：${authorErrorSummary(stateOutcome.error)}`);
        if (dictionaryCurrent && dictionaryOutcome.state === 'success') {
          setDictionary(dictionaryOutcome.data.entries);
        } else if (dictionaryCurrent && dictionaryOutcome.state === 'failure') {
          failures.push(`作品词典读取失败：${authorErrorSummary(dictionaryOutcome.error)}`);
        }
        if (indexCurrent && dictionaryCurrent) {
          setNotice(
            failures.length > 0
              ? `${failures.join(' ')} 可以重新读取。`
              : '搜索覆盖当前稿、历史版本与人物世界设定。',
          );
        }
      })
      .catch(() => {
        if (active) setNotice('搜索工具读取异常；现有作品数据没有变化，可以重新读取。');
      })
      .finally(() => {
        completeRequest('index', indexGeneration);
        completeRequest('dictionary-read', dictionaryGeneration);
      });
    return () => {
      active = false;
      requestGroup.invalidate('index');
      requestGroup.invalidate('dictionary-read');
    };
  }, [beginRequest, bridge, completeRequest, projectId, reloadToken, requestGroup]);

  const search = async (
    term: string,
    sources: Set<SearchSourceType>,
    advanced = false,
  ): Promise<void> => {
    if (!term.trim() || sources.size === 0) return;
    const filters =
      advanced && (required.trim() || excluded.trim() || caseSensitive)
        ? {
            required: required.trim() || undefined,
            excluded: excluded.trim() || undefined,
            caseSensitive,
          }
        : undefined;
    if (filters?.required && filters.required === filters.excluded) {
      setResult(null);
      setNotice('同时包含和排除不能是同一个词。');
      return;
    }
    const generation = beginRequest('search');
    try {
      const outcome = await bridge.searchTools.search({
        projectId,
        query: term,
        ...(filters ? { filters } : {}),
        sourceTypes: [...sources],
        includeArchived: false,
        limit: 100,
      });
      if (!isCurrentRequest('search', generation)) return;
      if (outcome.state === 'success') {
        setResult(outcome.data);
        setNotice(
          `找到 ${outcome.data.items.length} 项 · ${searchStrategyLabel(outcome.data.strategy)} · ${searchIndexStatusLabel(outcome.data.indexStatus)}`,
        );
      } else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      completeRequest('search', generation);
    }
  };

  const reviewOldTerm = (term: string, source: SearchSourceType): void => {
    const sources = new Set([source]);
    setRequired('');
    setExcluded('');
    setCaseSensitive(false);
    setQuery(term);
    setSourceTypes(sources);
    setResult(null);
    searchInput.current?.focus();
    void search(term, sources);
  };

  const previewReplace = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (readOnly) return;
    const generation = beginRequest('replace');
    setPlan(null);
    const values = new FormData(event.currentTarget);
    try {
      const outcome = await bridge.searchTools.previewReplace({
        projectId,
        query: String(values.get('query') ?? ''),
        replacement: String(values.get('replacement') ?? ''),
        matchCase: values.get('matchCase') === 'on',
        maxMatches: 2_000,
      });
      if (!isCurrentRequest('replace', generation)) return;
      if (outcome.state === 'success') {
        setPlan(outcome.data);
        setNotice(
          `替换范围已预览 · 可以替换 ${outcome.data.eligibleCount} · 已锁定跳过 ${outcome.data.lockedCount}`,
        );
      } else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      completeRequest('replace', generation);
    }
  };

  const applyReplace = async (): Promise<void> => {
    if (!plan || readOnly) return;
    const generation = beginRequest('replace');
    try {
      const outcome = await bridge.searchTools.applyReplace({
        projectId,
        planId: plan.planId,
      });
      if (!isCurrentRequest('replace', generation)) return;
      if (outcome.state === 'success') {
        const { changedDrafts, skippedLockedCount } = outcome.data;
        const count = changedDrafts.reduce((sum, item) => sum + item.replacementCount, 0);
        setPlan(outcome.data.plan);
        setResult(null);
        setNotice(
          `替换完成 · ${changedDrafts.length} 个当前稿 · 已替换 ${count} 处 · 锁定保留 ${skippedLockedCount} 处 · 已创建恢复点。`,
        );
      } else if (outcome.state === 'failure') {
        setNotice(authorErrorSummary(outcome.error));
      }
    } finally {
      completeRequest('replace', generation);
    }
  };

  const saveDictionary = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (readOnly) return;
    const generation = beginRequest('dictionary-mutation');
    const form = event.currentTarget;
    const values = new FormData(form);
    const action = String(values.get('action')) as 'canonical' | 'alias' | 'ignore' | 'replace';
    const replacementTerm = String(values.get('replacementTerm') ?? '').trim();
    try {
      const outcome = await bridge.searchTools.upsertDictionary({
        projectId,
        authority: 'author',
        term: String(values.get('term') ?? ''),
        category: 'terminology',
        action,
        replacementTerm: replacementTerm || null,
        notes: String(values.get('notes') ?? ''),
      });
      if (!isCurrentRequest('dictionary-mutation', generation)) return;
      if (outcome.state === 'success') {
        setDictionary(outcome.data.entries);
        form.reset();
        setNotice('作品词典已保存。');
      } else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      completeRequest('dictionary-mutation', generation);
    }
  };

  const rebuildIndex = async (): Promise<void> => {
    const generation = beginRequest('index');
    try {
      const outcome = await bridge.searchTools.rebuildIndex({ projectId });
      if (!isCurrentRequest('index', generation)) return;
      if (outcome.state === 'failure') {
        setNotice(authorErrorSummary(outcome.error));
        return;
      }
      if (outcome.state !== 'success') return;
      setNotice(`全文搜索重建完成 · ${searchIndexStatusLabel(outcome.data.status)}`);
      const stateOutcome = await bridge.searchTools.getIndexState({ projectId });
      if (!isCurrentRequest('index', generation)) return;
      if (stateOutcome.state === 'success') setIndexState(stateOutcome.data);
    } finally {
      completeRequest('index', generation);
    }
  };

  const deleteDictionary = async (entry: ProjectDictionaryEntry): Promise<void> => {
    const generation = beginRequest('dictionary-mutation');
    try {
      const outcome = await bridge.searchTools.deleteDictionary({
        projectId,
        authority: 'author',
        term: entry.term,
      });
      if (!isCurrentRequest('dictionary-mutation', generation)) return;
      if (outcome.state === 'success') {
        setDictionary(outcome.data.entries);
        setNotice('作品词典词条已删除。');
      } else if (outcome.state === 'failure') setNotice(authorErrorSummary(outcome.error));
    } finally {
      completeRequest('dictionary-mutation', generation);
    }
  };

  const navigateToResult = (item: SearchProjectResult['items'][number]): void => {
    const target = searchResultNavigationTarget(projectId, item, result?.query ?? query);
    if (!target) {
      setNotice('目标章节已经变化，系统没有跳转到可能错误的位置。请重新搜索。');
      return;
    }
    onNavigate(target);
  };

  return (
    <section className="feature-card" data-project-search>
      <div className="feature-card__heading">
        <div>
          <h2>全文搜索与安全替换</h2>
          <p>历史版本与设定只读；替换范围只能包含正在使用的当前稿正文段落。</p>
        </div>
        <div className="inline-actions">
          <button
            disabled={searchToolsPending}
            type="button"
            onClick={() => setReloadToken(nextRequestGeneration)}
          >
            重新读取搜索状态
          </button>
          <button
            disabled={searchToolsPending || readOnly}
            type="button"
            onClick={() => void rebuildIndex()}
          >
            {indexPending ? '正在重建…' : '重建全文搜索'}
          </button>
        </div>
      </div>
      <p className="feature-status" role="status">
        {notice}
        {indexState
          ? ` · 等待更新 ${indexState.pendingCount} · 失败 ${indexState.failedCount}`
          : ''}
      </p>
      <form
        className="filter-bar"
        onSubmit={(event) => {
          event.preventDefault();
          void search(query, sourceTypes, true);
        }}
      >
        <input
          ref={searchInput}
          aria-label="全文搜索词"
          placeholder="搜索正文、历史版本、设定和研究资料"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {(['draft', 'version', 'entity', 'research'] as const).map((source) => (
          <label key={source}>
            <input
              checked={sourceTypes.has(source)}
              type="checkbox"
              onChange={(event) =>
                setSourceTypes((current) => {
                  const next = new Set(current);
                  if (event.target.checked) next.add(source);
                  else next.delete(source);
                  return next;
                })
              }
            />
            {source === 'draft'
              ? authorTerm('draft')
              : source === 'version'
                ? authorTerm('version')
                : source === 'research'
                  ? '研究资料'
                  : '人物设定'}
          </label>
        ))}
        <details>
          <summary>高级查找{required || excluded || caseSensitive ? '（已启用）' : ''}</summary>
          <p>在同一段或同一字段内按字面匹配。启用后不展开词典，不影响安全替换。</p>
          <label>
            同时包含
            <input
              maxLength={120}
              value={required}
              disabled={searchPending}
              onChange={(e) => {
                setRequired(e.currentTarget.value);
                setResult(null);
              }}
            />
          </label>
          <label>
            排除
            <input
              maxLength={120}
              value={excluded}
              disabled={searchPending}
              onChange={(e) => {
                setExcluded(e.currentTarget.value);
                setResult(null);
              }}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={caseSensitive}
              disabled={searchPending}
              onChange={(e) => {
                setCaseSensitive(e.currentTarget.checked);
                setResult(null);
              }}
            />
            区分英文大小写
          </label>
          <button
            type="button"
            disabled={searchPending}
            onClick={() => {
              setRequired('');
              setExcluded('');
              setCaseSensitive(false);
              setResult(null);
            }}
          >
            清除高级条件
          </button>
        </details>
        <button disabled={searchToolsPending} type="submit">
          {searchPending ? '正在搜索…' : '搜索'}
        </button>
      </form>
      {result?.items.length === 0 ? (
        <div className="workbench-empty workbench-empty--compact">
          <h3>没有找到相关内容</h3>
          <p>换一个关键词，或勾选更多搜索范围。历史版本和研究资料也可以一起检索。</p>
        </div>
      ) : null}
      <div className="ledger-list">
        {result?.items.map((item) => (
          <article
            className="ledger-record"
            data-search-source={item.sourceType}
            key={`${item.sourceType}:${item.targetId}:${item.anchorId ?? ''}`}
          >
            <h3>{item.title}</h3>
            <p>{searchSourceLabel(item.sourceType)}</p>
            <p>{item.excerpt}</p>
            <button
              data-author-return-key={`search:${item.sourceType}:${item.targetId}:${item.anchorId ?? 'root'}`}
              type="button"
              onClick={() => navigateToResult(item)}
            >
              {item.sourceType === 'entity' ? '打开人物设定' : '打开命中位置'}
            </button>
          </article>
        ))}
      </div>

      <details>
        <summary>批量替换</summary>
        <form className="form-grid" onSubmit={(event) => void previewReplace(event)}>
          <label>
            查找
            <input name="query" disabled={replacePending} required onChange={() => setPlan(null)} />
          </label>
          <label>
            替换为
            <input name="replacement" disabled={replacePending} onChange={() => setPlan(null)} />
          </label>
          <label>
            <input
              defaultChecked
              disabled={replacePending}
              name="matchCase"
              type="checkbox"
              onChange={() => setPlan(null)}
            />
            区分大小写
          </label>
          <button disabled={searchToolsPending || readOnly} type="submit">
            {replacePending ? '正在处理…' : '预览替换范围'}
          </button>
        </form>
        {plan ? (
          <div data-replace-plan={plan.planId}>
            <p>
              {replacePlanStatusLabel(plan.status)} · 命中 {plan.itemCount} ·{' '}
              {replaceItemLabel(plan.status)} {plan.eligibleCount} · 已锁定跳过 {plan.lockedCount}
            </p>
            {plan.status === 'applied' && plan.query.trim() ? (
              <div className="inline-actions">
                <RenameReview
                  key={plan.planId}
                  bridge={bridge}
                  plan={plan}
                  onNavigate={onNavigate}
                />
                <span>人物设定和历史版本保持原样。核对“{plan.query}”</span>
                <button
                  disabled={searchToolsPending}
                  type="button"
                  onClick={() => reviewOldTerm(plan.query, 'entity')}
                >
                  查找相关设定
                </button>
                <button
                  disabled={searchToolsPending}
                  type="button"
                  onClick={() => reviewOldTerm(plan.query, 'version')}
                >
                  查找历史版本
                </button>
                <button
                  disabled={searchToolsPending}
                  type="button"
                  onClick={() => reviewOldTerm(plan.query, 'draft')}
                >
                  复查当前稿
                </button>
              </div>
            ) : null}
            {plan.items.map((item) => (
              <p key={item.planItemId}>
                {item.locked ? '已锁定，跳过' : replaceItemLabel(plan.status)} · {item.matchedText}
                {item.locked ? null : ` → ${item.replacement}`}
              </p>
            ))}
            <button
              disabled={searchToolsPending || readOnly || plan.status !== 'preview'}
              type="button"
              onClick={() => void applyReplace()}
            >
              {replacePending ? '正在替换…' : '创建恢复点并替换'}
            </button>
          </div>
        ) : null}
      </details>

      <details>
        <summary>作品词典</summary>
        <form className="form-grid" onSubmit={(event) => void saveDictionary(event)}>
          <input name="term" aria-label="专名或别名" placeholder="专名或别名" required />
          <select name="action" aria-label="词条类型" defaultValue="canonical">
            <option value="canonical">规范词</option>
            <option value="alias">别名</option>
            <option value="ignore">忽略</option>
            <option value="replace">替换建议</option>
          </select>
          <input name="replacementTerm" aria-label="别名或替换目标" placeholder="别名或替换目标" />
          <input name="notes" aria-label="词条备注" placeholder="备注" />
          <button disabled={dictionaryPending || readOnly} type="submit">
            {dictionaryMutationPending ? '正在保存…' : '保存词条'}
          </button>
        </form>
        {dictionary.map((entry) => (
          <p key={entry.normalizedTerm}>
            {entry.term} · {dictionaryActionLabel(entry.action)}
            {entry.replacementTerm ? ` → ${entry.replacementTerm}` : ''}
            <button
              disabled={dictionaryPending || readOnly}
              type="button"
              onClick={() => void deleteDictionary(entry)}
            >
              删除
            </button>
          </p>
        ))}
      </details>
    </section>
  );
}

function searchSourceLabel(source: SearchSourceType): string {
  if (source === 'draft') return '当前稿';
  if (source === 'version') return '历史版本 · 只读';
  if (source === 'research') return '研究资料';
  return '人物世界设定 · 专用编辑入口';
}

function searchStrategyLabel(strategy: SearchProjectResult['strategy']): string {
  if (strategy === 'fts') return '全文搜索';
  if (strategy === 'dictionary') return '作品词典';
  return '权威数据补充搜索';
}

function searchIndexStatusLabel(status: SearchProjectResult['indexStatus']): string {
  if (status === 'ready') return '全文搜索已就绪';
  if (status === 'rebuilding') return '正在重建全文搜索';
  return '全文搜索需要更新';
}

function replaceItemLabel(status: ReplacePlan['status']): string {
  if (status === 'applied') return '已替换';
  return status === 'preview' ? '可以替换' : '已过期';
}

function replacePlanStatusLabel(status: ReplacePlan['status']): string {
  if (status === 'preview') return '等待确认';
  if (status === 'applied') return '已经替换';
  if (status === 'stale') return '预览已经过期';
  return '已取消';
}

function dictionaryActionLabel(action: ProjectDictionaryEntry['action']): string {
  if (action === 'canonical') return '规范词';
  if (action === 'alias') return '别名';
  if (action === 'ignore') return '忽略';
  return '替换建议';
}
