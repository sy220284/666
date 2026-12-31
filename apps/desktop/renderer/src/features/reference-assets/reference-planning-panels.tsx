import { useCallback, useState } from 'react';

import type { PlotNode } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { confirmRegisteredUnsavedChanges } from '../../runtime/unsaved-changes.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import { EntityCanonPanel } from '../canon/entity-canon-panel.js';
import { PlotNodeDialog } from '../planning/outline/plot-node-dialog.js';
import { PlotTree } from '../planning/outline/plot-tree.js';
import { SceneBeatPanel } from '../planning/scenes/scene-beat-panel.js';
import { ReferenceResourceFeedback } from './reference-assets-shared.js';

interface ReferencePlanningProps {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly readOnly: boolean;
}

export function ReferencePlotPanel({ bridge, projectId, readOnly }: ReferencePlanningProps) {
  const load = useCallback(
    () => bridge.planning.listPlotNodes(projectId, { mode: 'share' }),
    [bridge, projectId],
  );
  const outline = useBridgeQuery(`reference-outline:${projectId}`, load);
  const [editor, setEditor] = useState<{ node?: PlotNode; parentId: string | null } | null>(null);
  const [status, setStatus] = useState('');
  return (
    <section className="feature-card reference-plot-panel" aria-label="剧情结构">
      <div className="feature-card__heading">
        <h2>故事大纲</h2>
        <button
          className="primary-button"
          type="button"
          disabled={readOnly || outline.state !== 'success'}
          onClick={() => setEditor({ parentId: null })}
        >
          添加情节
        </button>
      </div>
      <ReferenceResourceFeedback resource={outline} label="故事大纲" />
      {status ? <p role="status">{status}</p> : null}
      {outline.data ? (
        <PlotTree
          bridge={bridge}
          projectId={projectId}
          readOnly={readOnly}
          nodes={outline.data.nodes}
          onEdit={(node) => {
            if (!readOnly) setEditor({ node, parentId: node.parentId });
          }}
          onCreateChild={(parentId) => {
            if (!readOnly) setEditor({ parentId });
          }}
          onRefresh={outline.refresh}
          onStatus={setStatus}
        />
      ) : null}
      {outline.state === 'success' && !outline.data?.nodes.length ? (
        <p>还没有情节，从一个章节目标开始。</p>
      ) : null}
      {editor && !readOnly ? (
        <PlotNodeDialog
          bridge={bridge}
          projectId={projectId}
          editor={editor}
          onClose={() => setEditor(null)}
          onSaved={async () => {
            setEditor(null);
            setStatus('情节已保存。');
            await outline.refresh();
          }}
        />
      ) : null}
    </section>
  );
}

export function ReferenceScenesPanel({
  bridge,
  projectId,
  readOnly,
  onNavigate,
  selectedChapterId,
}: ReferencePlanningProps & {
  readonly onNavigate: (target: AuthorNavigationTarget) => void;
  readonly selectedChapterId?: string | null;
}) {
  const loadStructure = useCallback(
    () => bridge.planning.listStructure(projectId, { mode: 'share' }),
    [bridge, projectId],
  );
  const loadEntities = useCallback(
    () => bridge.canon.list({ projectId, includeArchived: false }, { mode: 'share' }),
    [bridge, projectId],
  );
  const loadOutline = useCallback(
    () => bridge.planning.listPlotNodes(projectId, { mode: 'share' }),
    [bridge, projectId],
  );
  const structure = useBridgeQuery(`reference-scenes-structure:${projectId}`, loadStructure);
  const entities = useBridgeQuery(`reference-scenes-entities:${projectId}`, loadEntities);
  const outline = useBridgeQuery(`reference-scenes-outline:${projectId}`, loadOutline);
  const [chapterId, setChapterId] = useState(selectedChapterId ?? '');
  const [section, setSection] = useState<'scenes' | 'locations'>('scenes');
  const [status, setStatus] = useState('');
  const chapters = structure.data?.volumes.flatMap((volume) => volume.chapters) ?? [];
  const selectedChapter =
    chapters.find((chapter) => chapter.id === chapterId) ?? chapters[0] ?? null;
  return (
    <section className="reference-scenes-panel">
      <nav className="feature-tabs" aria-label="场景库分区">
        <button
          type="button"
          aria-current={section === 'scenes' ? 'page' : undefined}
          onClick={() =>
            void (async () => {
              if (await confirmRegisteredUnsavedChanges('切换到章节场景')) setSection('scenes');
            })()
          }
        >
          章节场景
        </button>
        <button
          type="button"
          aria-current={section === 'locations' ? 'page' : undefined}
          onClick={() =>
            void (async () => {
              if (await confirmRegisteredUnsavedChanges('切换到地点设定')) setSection('locations');
            })()
          }
        >
          地点设定
        </button>
      </nav>
      {section === 'locations' ? (
        <EntityCanonPanel
          onNavigate={onNavigate}
          key={`locations:${projectId}`}
          bridge={bridge}
          projectId={projectId}
          readOnly={readOnly}
          entityTypeFilter="location"
        />
      ) : (
        <>
          <div className="feature-card reference-scene-selector">
            <label>
              选择章节
              <select
                value={selectedChapter?.id ?? ''}
                disabled={!chapters.length}
                onChange={(event) => {
                  const id = event.target.value;
                  void (async () => {
                    if (await confirmRegisteredUnsavedChanges('切换章节')) setChapterId(id);
                  })();
                }}
              >
                {!chapters.length ? <option value="">还没有章节</option> : null}
                {structure.data?.volumes.map((volume) => (
                  <optgroup key={volume.id} label={volume.title}>
                    {volume.chapters.map((chapter) => (
                      <option key={chapter.id} value={chapter.id}>
                        {chapter.title}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <ReferenceResourceFeedback resource={structure} label="章节" />
            <ReferenceResourceFeedback resource={entities} label="人物与地点" />
            <ReferenceResourceFeedback resource={outline} label="故事大纲" />
            {status ? <p role="status">{status}</p> : null}
            {structure.state === 'success' && !chapters.length ? (
              <p>先为作品添加章节，再安排场景。</p>
            ) : null}
          </div>
          {selectedChapter && entities.data && outline.data ? (
            <SceneBeatPanel
              key={selectedChapter.id}
              bridge={bridge}
              projectId={projectId}
              chapterId={selectedChapter.id}
              entities={entities.data.entities}
              plotNodes={outline.data.nodes}
              readOnly={readOnly}
              onStatus={setStatus}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
