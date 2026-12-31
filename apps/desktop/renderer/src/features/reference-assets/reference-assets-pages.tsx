import { useCallback, useState } from 'react';

import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { CanonWorkbench, type CanonSection } from '../canon/canon-workbench.js';
import { EntityCanonPanel } from '../canon/entity-canon-panel.js';
import { StoryKnowledgePanel } from '../canon/story-knowledge-panel.js';
import { ChecksWorkbench } from '../checks/checks-workbench.js';
import { IdeaCapsulePanel } from '../planning/idea-capsule-panel.js';
import { ResearchWorkbench } from '../research/research-workbench.js';
import { LongformAiSettingsPanel } from '../settings/longform-ai-settings.js';
import {
  referenceAuthorEntries,
  type ReferenceAuthorDestination,
} from './reference-assets-model.js';
import {
  ReferenceAssetsFrame,
  ReferenceResourceFeedback,
  type ReferenceAssetsPageProps,
} from './reference-assets-shared.js';
import { ReferencePlotPanel, ReferenceScenesPanel } from './reference-planning-panels.js';
import { ReferenceStyleTransferPanel } from './reference-style-transfer.js';

export type { ReferenceAssetsPageProps } from './reference-assets-shared.js';
export type {
  ReferenceAssetsDestination,
  ReferenceAuthorDestination,
} from './reference-assets-model.js';
export { isReferenceAuthorDestination } from './reference-assets-model.js';

export function ReferenceMaterialsPage(props: ReferenceAssetsPageProps) {
  return (
    <ReferenceAssetsFrame
      {...props}
      title="素材库"
      description="收藏资料，留住创作线索。"
      destination="materials"
    >
      {props.project ? (
        <ReferenceMaterialsContent
          key={props.project.projectId}
          {...props}
          project={props.project}
        />
      ) : null}
    </ReferenceAssetsFrame>
  );
}

function ReferenceMaterialsContent(
  props: ReferenceAssetsPageProps & {
    readonly project: NonNullable<ReferenceAssetsPageProps['project']>;
  },
) {
  const [selectedNoteId, setSelectedNoteId] = useState(props.selectedNoteId ?? null);
  return (
    <ResearchWorkbench
      embedded
      bridge={props.bridge}
      projectId={props.project.projectId}
      readOnly={props.project.databaseMode !== 'read-write'}
      selectedNoteId={selectedNoteId}
      navigationQuery={props.navigationQuery ?? null}
      onNavigate={props.onNavigate}
      onSelectNote={setSelectedNoteId}
      onReturn={props.onReturn}
      onClose={() => props.onNavigateReference('knowledge')}
    />
  );
}

export function ReferenceKnowledgePage(
  props: ReferenceAssetsPageProps & { readonly destination?: ReferenceAuthorDestination | null },
) {
  if (props.destination)
    return (
      <ReferenceAuthorPage
        key={`${props.project?.projectId ?? 'none'}:${props.destination}`}
        {...props}
        destination={props.destination}
      />
    );
  return (
    <ReferenceAssetsFrame
      {...props}
      title="知识库"
      description="串起人物、关系与故事脉络。"
      destination="knowledge"
    >
      {props.project ? (
        <ReferenceKnowledgeOverview
          key={props.project.projectId}
          {...props}
          project={props.project}
        />
      ) : null}
    </ReferenceAssetsFrame>
  );
}

function ReferenceKnowledgeOverview(
  props: ReferenceAssetsPageProps & {
    readonly project: NonNullable<ReferenceAssetsPageProps['project']>;
  },
) {
  const loadEntities = useCallback(
    () =>
      props.bridge.canon.list(
        { projectId: props.project.projectId, includeArchived: false },
        { mode: 'share' },
      ),
    [props.bridge, props.project.projectId],
  );
  const loadStructure = useCallback(
    () => props.bridge.planning.listStructure(props.project.projectId, { mode: 'share' }),
    [props.bridge, props.project.projectId],
  );
  const entities = useBridgeQuery(
    `reference-knowledge-entities:${props.project.projectId}`,
    loadEntities,
  );
  const structure = useBridgeQuery(
    `reference-knowledge-chapters:${props.project.projectId}`,
    loadStructure,
  );
  const [entityId, setEntityId] = useState(props.selectedEntityId ?? '');
  const [chapterId, setChapterId] = useState(props.selectedChapterId ?? '');
  const characters =
    entities.data?.entities.filter((entity) => entity.entityType === 'character') ?? [];
  const offerCharacter =
    entities.data && !characters.length && props.project.databaseMode === 'read-write';
  const selectedEntity =
    characters.find((entity) => entity.id === entityId) ?? characters[0] ?? null;
  const chapters = structure.data?.volumes.flatMap((volume) => volume.chapters) ?? [];
  const selectedChapter = chapters.find((chapter) => chapter.id === chapterId) ?? null;
  return (
    <>
      <div className="feature-card reference-knowledge-selection">
        <label>
          人物
          <select
            value={selectedEntity?.id ?? ''}
            onChange={(event) => setEntityId(event.target.value)}
            disabled={!characters.length}
          >
            {!characters.length ? <option value="">还没有人物</option> : null}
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
            value={selectedChapter?.id ?? ''}
            onChange={(event) => setChapterId(event.target.value)}
          >
            <option value="">全书</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                {chapter.title}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="quiet-button"
          onClick={() =>
            props.onNavigateReference(offerCharacter ? 'characters' : 'settings-management')
          }
        >
          {offerCharacter ? '前往角色库添加人物' : '管理设定'}
        </button>
        <ReferenceResourceFeedback resource={entities} label="人物" />
        <ReferenceResourceFeedback resource={structure} label="章节" />
      </div>
      <StoryKnowledgePanel
        embedded
        bridge={props.bridge}
        projectId={props.project.projectId}
        readOnly={props.project.databaseMode !== 'read-write'}
        selectedEntityId={selectedEntity?.id ?? null}
        selectedChapterId={selectedChapter?.id ?? null}
        onNavigate={props.onNavigate}
      />
    </>
  );
}

export function ReferenceAuthorPage(
  props: ReferenceAssetsPageProps & { readonly destination: ReferenceAuthorDestination },
) {
  const entry = referenceAuthorEntries.find((item) => item.id === props.destination)!;
  const project = props.project;
  const readOnly = project?.databaseMode !== 'read-write';
  return (
    <ReferenceAssetsFrame
      {...props}
      title={entry.label}
      description={entry.hint}
      destination={entry.id}
    >
      {project ? (
        <>
          {entry.id === 'inspiration' ? (
            <IdeaCapsulePanel
              bridge={props.bridge}
              projectId={project.projectId}
              readOnly={readOnly}
              onNavigate={props.onNavigate}
            />
          ) : null}
          {entry.id === 'settings-management' ? (
            <ReferenceSettingsManagement {...props} project={project} />
          ) : null}
          {entry.id === 'characters' ? (
            <EntityCanonPanel
              onNavigate={props.onNavigate}
              key={entry.id}
              bridge={props.bridge}
              projectId={project.projectId}
              readOnly={readOnly}
              selectedEntityId={props.selectedEntityId ?? null}
              entityTypeFilter="character"
            />
          ) : null}
          {entry.id === 'scenes' ? (
            <ReferenceScenesPanel
              onNavigate={props.onNavigate}
              bridge={props.bridge}
              projectId={project.projectId}
              readOnly={readOnly}
              selectedChapterId={props.selectedChapterId ?? null}
            />
          ) : null}
          {entry.id === 'plot' ? (
            <ReferencePlotPanel
              bridge={props.bridge}
              projectId={project.projectId}
              readOnly={readOnly}
            />
          ) : null}
          {entry.id === 'style' ? (
            <LongformAiSettingsPanel
              bridge={props.bridge}
              project={project}
              providers={props.providers}
              readOnly={readOnly}
              section="style"
            />
          ) : null}
          {entry.id === 'style-transfer' ? (
            <ReferenceStyleTransferPanel
              bridge={props.bridge}
              project={project}
              selectedChapterId={props.selectedChapterId ?? null}
              onManageStyle={() => props.onNavigateReference('style')}
            />
          ) : null}
          {entry.id === 'evaluation' ? (
            <ChecksWorkbench
              bridge={props.bridge}
              projectId={project.projectId}
              readOnly={readOnly}
              onNavigate={props.onNavigate}
            />
          ) : null}
        </>
      ) : null}
    </ReferenceAssetsFrame>
  );
}

function ReferenceSettingsManagement(
  props: ReferenceAssetsPageProps & {
    readonly project: NonNullable<ReferenceAssetsPageProps['project']>;
  },
) {
  const [section, setSection] = useState<CanonSection>('entities');
  return (
    <CanonWorkbench
      bridge={props.bridge}
      projectId={props.project.projectId}
      projectName={props.project.name}
      readOnly={props.project.databaseMode !== 'read-write'}
      section={section}
      selectedEntityId={props.selectedEntityId ?? null}
      selectedChapterId={props.selectedChapterId ?? null}
      onSectionChange={setSection}
      onNavigate={props.onNavigate}
      onReturn={props.onReturn}
    />
  );
}
