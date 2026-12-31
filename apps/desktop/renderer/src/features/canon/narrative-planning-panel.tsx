import { useCallback, useState } from 'react';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { focusNarrative, type CanonLinkedTarget } from './canon-link-target.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { ChapterNameSelect, type CanonAuthorReferences } from './canon-author-fields.js';
import { ForeshadowEvidence } from './foreshadow-evidence.js';
import { NarrativePlanningEditors } from './narrative-planning-editors.js';
import { NarrativePlanningResults } from './narrative-planning-results.js';

export function NarrativePlanningPanel({
  bridge,
  projectId,
  projectName,
  readOnly,
  references,
  linkedTarget,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly projectName: string;
  readonly readOnly: boolean;
  readonly references: CanonAuthorReferences;
  readonly linkedTarget?: CanonLinkedTarget | null;
}) {
  const [showAll, setShowAll] = useState(false);
  const focus = !showAll ? linkedTarget : null;
  const [query, setQuery] = useState('');
  const [chapter, setChapter] = useState('');
  const [includeResolved, setIncludeResolved] = useState(true);
  const load = useCallback(
    () =>
      bridge.narrativePlanning.list(
        { projectId, query, includeResolved, referenceChapterId: chapter || null },
        { mode: 'replace', laneKey: `narrative:${projectId}:list` },
      ),
    [bridge, chapter, includeResolved, projectId, query],
  );
  const resource = useBridgeQuery(
    `narrative:${projectId}:${query}:${chapter}:${includeResolved}`,
    load,
  );

  return (
    <section className="feature-card canon-narrative-panel" data-narrative-planning-dialog>
      <div className="feature-card__heading">
        <div>
          <h2>伏笔生命周期与人物弧光</h2>
          <p>计划、实际命中和作者确认来源并列展示。</p>
        </div>
        <button
          data-refresh-narrative-planning
          type="button"
          onClick={() => void resource.refresh()}
        >
          读取
        </button>
      </div>
      <div className="filter-bar">
        <input
          aria-label="搜索伏笔、弧光或节点"
          data-narrative-planning-query
          placeholder="搜索伏笔、弧光或节点"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ChapterNameSelect
          aria-label="参考章节"
          data-narrative-reference-chapter
          emptyLabel="全部章节"
          references={references}
          value={chapter}
          onChange={(event) => setChapter(event.target.value)}
        />
        <label>
          <input
            data-narrative-include-resolved
            type="checkbox"
            checked={includeResolved}
            onChange={(event) => setIncludeResolved(event.target.checked)}
          />
          包含已结束记录
        </label>
      </div>
      <p className="feature-status" data-narrative-planning-status role="status">
        {resource.error
          ? `读取失败：${authorErrorSummary(resource.error)}`
          : resource.state === 'success'
            ? `项目：${projectName}`
            : '读取中…'}
      </p>
      {focus ? (
        <div className="inline-actions" role="status" data-linked-target={focus.id}>
          <span>
            {resource.state === 'success' && resource.data && !focusNarrative(resource.data, focus)
              ? '关联内容已删除或不可用。'
              : '已定位关联内容。'}
          </span>
          <button type="button" onClick={() => setShowAll(true)}>
            查看全部
          </button>
        </div>
      ) : null}
      <NarrativePlanningResults
        catalog={focus && resource.data ? focusNarrative(resource.data, focus) : resource.data}
        references={references}
      />
      {resource.data?.foreshadowings.some((item) => item.chapterLinks.length > 0) && (
        <details className="feature-card">
          <summary>伏笔原文证据</summary>
          {resource.data.foreshadowings.map(
            (item) =>
              item.chapterLinks.length > 0 && (
                <article key={item.id}>
                  <h4>{item.title}</h4>
                  {item.chapterLinks.map((link) => {
                    const chapter = references.chapters.find((c) => c.id === link.chapterId);
                    const key = link.chapterId + link.role;
                    return chapter ? (
                      <div key={key}>
                        <strong>
                          {
                            {
                              plant: '埋设',
                              reinforce: '强化',
                              partial_reveal: '部分揭示',
                              reveal: '揭示',
                              reference: '引用',
                            }[link.role]
                          }
                        </strong>
                        <ForeshadowEvidence
                          bridge={bridge}
                          item={item}
                          chapter={chapter}
                          link={link}
                          readOnly={readOnly}
                          onRefresh={resource.refresh}
                        />
                      </div>
                    ) : (
                      <p key={key}>章节不可用，请复核来源。</p>
                    );
                  })}
                </article>
              ),
          )}
        </details>
      )}
      <NarrativePlanningEditors
        bridge={bridge}
        catalog={resource.data}
        projectId={projectId}
        readOnly={readOnly}
        references={references}
        onRefresh={resource.refresh}
      />
    </section>
  );
}
