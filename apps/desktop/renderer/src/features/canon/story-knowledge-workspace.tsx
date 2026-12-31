import { useCallback, useState } from 'react';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { ResourceFeedback } from '../../components/resource-feedback.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import { StoryKnowledgePanel } from './story-knowledge-panel.js';

interface StoryKnowledgeWorkspaceProps {
  readonly embedded?: boolean;
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly readOnly: boolean;
  readonly selectedEntityId: string | null;
  readonly selectedChapterId: string | null;
  readonly onNavigate: (target: AuthorNavigationTarget) => void;
  readonly onManage?: (offerCharacter: boolean) => void;
}

/** Both knowledge entrances use the same local selection and real story projections. */
export function StoryKnowledgeWorkspace(props: StoryKnowledgeWorkspaceProps) {
  return (
    <KnowledgeSelection
      key={JSON.stringify([props.projectId, props.selectedEntityId, props.selectedChapterId])}
      {...props}
    />
  );
}

function KnowledgeSelection(props: StoryKnowledgeWorkspaceProps) {
  const loadEntities = useCallback(
    () =>
      props.bridge.canon.list(
        { projectId: props.projectId, includeArchived: false },
        { mode: 'share', requestKey: `story-knowledge-entities:${props.projectId}` },
      ),
    [props.bridge, props.projectId],
  );
  const loadStructure = useCallback(
    () =>
      props.bridge.planning.listStructure(props.projectId, {
        mode: 'share',
        requestKey: `story-knowledge-chapters:${props.projectId}`,
      }),
    [props.bridge, props.projectId],
  );
  const entities = useBridgeQuery(`story-knowledge-entities:${props.projectId}`, loadEntities);
  const structure = useBridgeQuery(`story-knowledge-chapters:${props.projectId}`, loadStructure);
  const [entityId, setEntityId] = useState(props.selectedEntityId ?? '');
  const [chapterId, setChapterId] = useState(props.selectedChapterId ?? '');
  const characters =
    entities.data?.entities.filter((entity) => entity.entityType === 'character') ?? [];
  const selectedEntity =
    characters.find((entity) => entity.id === entityId) ??
    (!entityId ? characters[0] : null) ??
    null;
  const chapters =
    structure.data?.volumes.flatMap((volume) =>
      volume.chapters.map((chapter) => ({
        id: chapter.id,
        label: `${volume.title} / ${chapter.title}`,
      })),
    ) ?? [];
  const selectedChapter = chapters.find((chapter) => chapter.id === chapterId) ?? null;
  const offerCharacter = Boolean(entities.data && !characters.length && !props.readOnly);
  const onManage = props.onManage;
  return (
    <>
      <div className="feature-card reference-knowledge-selection">
        <label>
          人物
          <select
            data-story-knowledge-character
            value={selectedEntity?.id ?? ''}
            onChange={(event) => setEntityId(event.target.value)}
            disabled={!characters.length}
          >
            {!selectedEntity ? (
              <option value="">{characters.length ? '请选择人物' : '还没有人物'}</option>
            ) : null}
            {characters.map((entity) => (
              <option key={entity.id} value={entity.id}>
                {entity.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          查看范围
          <select
            data-story-knowledge-chapter
            value={selectedChapter?.id ?? ''}
            onChange={(event) => setChapterId(event.target.value)}
            disabled={!chapters.length}
          >
            <option value="">全书</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                {chapter.label}
              </option>
            ))}
          </select>
        </label>
        {onManage ? (
          <button type="button" className="quiet-button" onClick={() => onManage(offerCharacter)}>
            {offerCharacter ? '前往角色库添加人物' : '管理设定'}
          </button>
        ) : null}
        <ResourceFeedback resource={entities} label="人物" />
        <ResourceFeedback resource={structure} label="章节" />
      </div>
      <StoryKnowledgePanel
        embedded={props.embedded ?? false}
        bridge={props.bridge}
        projectId={props.projectId}
        readOnly={props.readOnly}
        selectedEntityId={selectedEntity?.id ?? null}
        selectedChapterId={selectedChapter?.id ?? null}
        onNavigate={props.onNavigate}
      />
    </>
  );
}
