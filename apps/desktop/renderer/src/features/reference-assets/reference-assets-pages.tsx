import { useState } from 'react';
import { CanonWorkbench, type CanonSection } from '../canon/canon-workbench.js';
import { EntityCanonPanel } from '../canon/entity-canon-panel.js';
import { StoryKnowledgeWorkspace } from '../canon/story-knowledge-workspace.js';
import { ChecksWorkbench } from '../checks/checks-workbench.js';
import { IdeaCapsulePanel } from '../planning/idea-capsule-panel.js';
import { ResearchWorkbench } from '../research/research-workbench.js';
import { LongformAiSettingsPanel } from '../settings/longform-ai-settings.js';
import {
  referenceAuthorEntries,
  type ReferenceAuthorDestination,
} from './reference-assets-model.js';
import { ReferenceAssetsFrame, type ReferenceAssetsPageProps } from './reference-assets-shared.js';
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
  return (
    <StoryKnowledgeWorkspace
      embedded
      bridge={props.bridge}
      projectId={props.project.projectId}
      readOnly={props.project.databaseMode !== 'read-write'}
      selectedEntityId={props.selectedEntityId ?? null}
      selectedChapterId={props.selectedChapterId ?? null}
      onNavigate={props.onNavigate}
      onManage={(offerCharacter) =>
        props.onNavigateReference(offerCharacter ? 'characters' : 'settings-management')
      }
    />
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
