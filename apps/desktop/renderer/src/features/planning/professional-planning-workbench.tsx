import { useCallback, useState } from 'react';

import type { PlotNode } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { StructureNavigator } from '../structure/structure-navigator.js';
import { ProjectBriefEditor } from './brief/project-brief-editor.js';
import { PlotNodeDialog } from './outline/plot-node-dialog.js';
import { PlotTree } from './outline/plot-tree.js';
import { PlanningContextPanel } from './planning-context-panel.js';
import { PlanningInlineError } from './planning-inline-error.js';
import { StoryMap } from './story-map.js';
import { SceneBeatPanel } from './scenes/scene-beat-panel.js';

interface PlanningWorkbenchProps {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly readOnly: boolean;
  readonly selectedVolumeId?: string | null;
  readonly onClose: () => void;
}

export function PlanningWorkbench({
  bridge,
  projectId,
  readOnly,
  selectedVolumeId,
  onClose,
}: PlanningWorkbenchProps) {
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const loadBrief = useCallback(
    () => bridge.planning.getBrief(projectId, { mode: 'replace' }),
    [bridge, projectId],
  );
  const loadOutline = useCallback(
    () => bridge.planning.listPlotNodes(projectId, { mode: 'replace' }),
    [bridge, projectId],
  );
  const loadEntities = useCallback(
    () => bridge.canon.list({ projectId, includeArchived: false }, { mode: 'replace' }),
    [bridge, projectId],
  );
  const [offset, setOffset] = useState(0);
  const [sceneFilter, setSceneFilter] = useState('');
  const [mapOpen, setMapOpen] = useState(false);
  const scope = mapOpen ? sceneFilter : '';
  const loadNarrative = useCallback(
    () =>
      bridge.narrativePlanning.list(
        {
          projectId,
          query: '',
          includeResolved: true,
          ...(scope
            ? {
                sceneOffset: offset,
                sceneFilter: scope.startsWith('view:')
                  ? { kind: 'viewpoint' as const, id: scope.slice(5) || null }
                  : {
                      kind: scope.startsWith('plot:') ? ('plot' as const) : ('entity' as const),
                      id: scope.slice(scope.indexOf(':') + 1),
                    },
              }
            : {}),
          referenceChapterId: selectedChapterId,
        },
        { mode: 'replace' },
      ),
    [bridge, projectId, selectedChapterId, scope, offset],
  );
  const brief = useBridgeQuery(`brief:${projectId}`, loadBrief);
  const outline = useBridgeQuery(`outline:${projectId}`, loadOutline);
  const entities = useBridgeQuery(`planning-entities:${projectId}`, loadEntities);
  const narrative = useBridgeQuery(
    `planning-narrative:${projectId}:${selectedChapterId ?? 'all'}:${scope}:${offset}`,
    loadNarrative,
  );
  const [briefSkipped, setBriefSkipped] = useState(false);
  const [plotEditor, setPlotEditor] = useState<{ node?: PlotNode; parentId: string | null } | null>(
    null,
  );
  const [status, setStatus] = useState('规划只修改权威规划数据，不会自动改写正文。');

  return (
    <section className="planning-workbench" data-planning-dialog aria-label="规划工作台">
      <header className="feature-heading">
        <div>
          <p className="eyebrow">完整规划</p>
          <h1>完整规划工作台</h1>
          <p>卷章与大纲、作品核心、场景及相关设定在同一上下文中协作。</p>
        </div>
        <div className="feature-heading__actions">
          <button className="quiet-button" data-close-planning type="button" onClick={onClose}>
            返回写作
          </button>
        </div>
      </header>

      <p className="feature-status" data-planning-status role="status">
        {status}
      </p>

      <div className="planning-grid">
        <StructureNavigator
          bridge={bridge}
          projectId={projectId}
          readOnly={readOnly}
          selectedChapterId={selectedChapterId}
          selectedVolumeId={selectedVolumeId ?? null}
          onSelectChapter={setSelectedChapterId}
          renderOverview={(structure, select) => (
            <details open={mapOpen} onToggle={(event) => setMapOpen(event.currentTarget.open)}>
              <summary>故事地图 · 伏笔与人物弧光</summary>
              {mapOpen && (
                <label>
                  按场景关联筛选
                  <select
                    value={sceneFilter}
                    onChange={(e) => {
                      setOffset(0);
                      setSceneFilter(e.currentTarget.value);
                    }}
                  >
                    <option value="">全部卷章</option>
                    <optgroup label="叙事视角">
                      <option value="view:">未指定视角</option>
                      <option value="view:omniscient">全知视角</option>
                      <option value="view:observer">旁观视角</option>
                      {entities.data?.entities
                        .filter((e) => e.entityType === 'character')
                        .map((e) => (
                          <option key={e.id} value={'view:' + e.id}>
                            视角 · {e.name}
                          </option>
                        ))}
                    </optgroup>
                    <optgroup label="人物与地点">
                      {entities.data?.entities
                        .filter((e) => e.entityType === 'character' || e.entityType === 'location')
                        .map((e) => (
                          <option key={e.id} value={'entity:' + e.id}>
                            {e.entityType === 'character' ? '人物' : '地点'} · {e.name}
                          </option>
                        ))}
                    </optgroup>
                    <optgroup label="大纲节点">
                      {outline.data?.nodes.map((n) => (
                        <option key={n.id} value={'plot:' + n.id}>
                          {n.title}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
              )}
              {mapOpen && scope && (
                <div className="inline-actions">
                  {offset > 0 && (
                    <button type="button" onClick={() => setOffset(offset - 500)}>
                      上一页
                    </button>
                  )}
                  {narrative.data?.sceneMatches?.truncated && (
                    <button type="button" onClick={() => setOffset(offset + 500)}>
                      下一页
                    </button>
                  )}
                </div>
              )}
              {mapOpen &&
                (narrative.data ? (
                  <StoryMap
                    structure={structure}
                    entities={entities.data?.entities ?? []}
                    catalog={narrative.data}
                    selected={selectedChapterId}
                    select={select}
                  />
                ) : narrative.error ? (
                  <PlanningInlineError error={narrative.error} onRetry={narrative.refresh} />
                ) : (
                  <p>正在读取故事地图…</p>
                ))}
            </details>
          )}
          onStatus={setStatus}
        />

        <div className="planning-center">
          {briefSkipped ? (
            <section className="feature-card" id="planning-core" tabIndex={-1} data-brief-skipped>
              <h2>作品核心已暂时收起</h2>
              <p>可继续自由规划；恢复后仍从本地服务读取已保存内容。</p>
              <button
                className="quiet-button"
                data-restore-brief
                type="button"
                onClick={() => setBriefSkipped(false)}
              >
                恢复作品核心
              </button>
            </section>
          ) : (
            <ProjectBriefEditor
              brief={brief.data}
              disabled={readOnly}
              loading={brief.state === 'loading'}
              bridge={bridge}
              onRefresh={brief.refresh}
              onSkip={() => setBriefSkipped(true)}
              onStatus={setStatus}
            />
          )}

          <section className="feature-card outline-card" id="planning-outline" tabIndex={-1}>
            <div className="feature-card__heading">
              <div>
                <h2>故事大纲</h2>
                <p>拖到节点的“作为子节点”目标即可调整层级；不会移动正文。</p>
              </div>
              <button
                className="primary-button"
                data-create-root-plot-node
                disabled={readOnly}
                type="button"
                onClick={() => setPlotEditor({ parentId: null })}
              >
                新建根节点
              </button>
            </div>
            {outline.state === 'loading' ? <p>正在读取大纲…</p> : null}
            {outline.error ? (
              <PlanningInlineError error={outline.error} onRetry={outline.refresh} />
            ) : null}
            {outline.data?.nodes.length ? (
              <PlotTree
                bridge={bridge}
                nodes={outline.data.nodes}
                projectId={projectId}
                readOnly={readOnly}
                onEdit={(node) => setPlotEditor({ node, parentId: node.parentId })}
                onCreateChild={(parentId) => setPlotEditor({ parentId })}
                onRefresh={outline.refresh}
                onStatus={setStatus}
              />
            ) : outline.state === 'success' ? (
              <p data-outline-empty>尚无大纲节点。可从卷、弧光或章节目标开始。</p>
            ) : null}
          </section>

          {selectedChapterId ? (
            <SceneBeatPanel
              bridge={bridge}
              onChanged={scope ? narrative.refresh : undefined}
              chapterId={selectedChapterId}
              entities={entities.data?.entities ?? []}
              plotNodes={outline.data?.nodes ?? []}
              projectId={projectId}
              readOnly={readOnly}
              onStatus={setStatus}
            />
          ) : (
            <section
              className="feature-card planning-scene-empty"
              id="planning-scenes"
              tabIndex={-1}
            >
              <h2>章节与场景</h2>
              <p>先在卷章目录选择一章，再安排这章的目标、冲突与结果。</p>
            </section>
          )}
        </div>

        <PlanningContextPanel entities={entities.data?.entities ?? []} narrative={narrative.data} />
      </div>

      {plotEditor ? (
        <PlotNodeDialog
          bridge={bridge}
          editor={plotEditor}
          projectId={projectId}
          onClose={() => setPlotEditor(null)}
          onSaved={async () => {
            setPlotEditor(null);
            setStatus('大纲节点已保存。');
            await outline.refresh();
          }}
        />
      ) : null}
    </section>
  );
}
