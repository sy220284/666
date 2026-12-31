import type {
  AppSettings,
  AppSettingsUpdate,
  AppearancePreferences,
  CoreStatus,
  ProjectContinuationSnapshot,
  ProjectWorkspaceSummary,
  ProviderConnectionTestResult,
  ProviderSummary,
  RecentProject,
  TaskSnapshot,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../bridge/renderer-bridge-adapter.js';
import { CanonWorkbench, type CanonSection } from '../features/canon/canon-workbench.js';
import { ChecksWorkbench } from '../features/checks/checks-workbench.js';
import {
  DataToolsWorkbench,
  type DataToolsSection,
} from '../features/data-tools/data-tools-workbench.js';
import { RecoveryOverviewGate } from '../features/data-tools/recovery-overview-gate.js';
import { HomePage, type OnboardingProjectPlan } from '../features/home/home-page.js';
import { JournalWorkbench } from '../features/journal/journal-workbench.js';
import { PlanningWorkbench } from '../features/planning/planning-workbench.js';
import { ResearchWorkbench } from '../features/research/research-workbench.js';
import { SettingsPage } from '../features/settings/settings-page.js';
import {
  ReferenceAgentPage,
  ReferenceTasksPage,
  buildReferenceAgentRoles,
  type ReferenceAgentRoleId,
  type ReferenceTaskTarget,
} from '../features/reference-agent/index.js';
import {
  ReferenceMaterialsPage,
  ReferenceKnowledgePage,
} from '../features/reference-assets/reference-assets-pages.js';
import { isReferenceAuthorDestination } from '../features/reference-assets/reference-assets-model.js';
import { ReferenceProjectsPage } from '../features/reference-projects/reference-projects-page.js';
import {
  ReferenceSkillsPage,
  ReferenceWorkflowPage,
} from '../features/reference-skills/reference-skills-page.js';
import {
  getReferenceWorkflowStages,
  type ReferenceWritingMode,
} from '../features/reference-skills/reference-skills-model.js';
import type { ReferenceDestination } from '../shell/reference-navigation.js';
import { WritingWorkbench, type WritingPanel } from '../features/writing/writing-workbench.js';
import type { AiReadiness } from '../runtime/ai-readiness.js';
import type { CapabilityMatrix } from '../runtime/capability-matrix.js';
import type { AppDisclosureMode, PrimaryNavigationId } from '../shell/app-shell-model.js';
import type { AuthorNavigationTarget } from '../shell/navigation-target.js';
import type { SettingsBasicSectionId } from '../shell/settings-navigation-model.js';
import type { HomeHealthSignal } from '../shell/home-dashboard-model.js';
import { useRendererUiStore } from '../state/ui-store.js';
import type { RendererRouteId, RendererSelectionState } from '../state/ui-state-boundary.js';
import { continuationRoute, isWritingRoute } from './app-shell-helpers.js';
import type { WorkspaceAttention } from '../runtime/workspace-attention.js';
import { useReferenceHomeMetrics } from './use-reference-home-metrics.js';
import { ReferenceProjectReadGate } from './reference-project-read-gate.js';

export interface AppShellPagesProps {
  readonly bridge: RendererBridgeAdapter;
  readonly route: RendererRouteId;
  readonly referenceDestination: ReferenceDestination | null;
  readonly workspaceAttention?: WorkspaceAttention | null;
  readonly onReferenceNavigate: (destination: ReferenceDestination) => void;
  readonly activeProject: ProjectWorkspaceSummary | null;
  readonly continuation: ProjectContinuationSnapshot | null;
  readonly recentProjects: readonly RecentProject[];
  readonly tasks: readonly TaskSnapshot[];
  readonly healthSignals: readonly HomeHealthSignal[];
  readonly capabilities: CapabilityMatrix;
  readonly disclosureMode: AppDisclosureMode;
  readonly aiReadiness: AiReadiness;
  readonly providers: readonly ProviderSummary[];
  readonly settings: AppSettings;
  readonly appearance: AppearancePreferences;
  readonly coreStatus: CoreStatus | null;
  readonly message: string | null;
  readonly onboardingRequest: number;
  readonly pendingKey: string | null;
  readonly canonSection: CanonSection;
  readonly dataToolsSection: DataToolsSection;
  readonly writingPanel: WritingPanel;
  readonly selection: RendererSelectionState;
  readonly navigationQuery: string | null;
  readonly navigationGenerationMode: string | null;
  readonly onCreateFromOnboarding: (plan: OnboardingProjectPlan) => Promise<boolean>;
  readonly onCloseProject: (projectId: string) => Promise<void>;
  readonly onMoveProject: (projectId: string) => Promise<void>;
  readonly onOpenRecent: (projectId: string) => Promise<void>;
  readonly onOpenSelected: (recover: boolean) => Promise<void>;
  readonly onRelocateRecent: (projectId: string) => Promise<void>;
  readonly onRemoveRecent: (projectId: string) => Promise<void>;
  readonly onNavigate: (
    navigationId: PrimaryNavigationId,
    section?: SettingsBasicSectionId,
  ) => void;
  readonly settingsInitialSection?: SettingsBasicSectionId;
  readonly onNavigateToAuthorTarget: (target: AuthorNavigationTarget) => void;
  readonly onTransitionToRoute: (route: RendererRouteId) => Promise<boolean>;
  readonly onCloseSettings: () => void;
  readonly onReturnToAuthorSource: () => Promise<void>;
  readonly onSaveSettings: (update: AppSettingsUpdate) => Promise<boolean>;
  readonly onResetSettings: () => Promise<void>;
  readonly onSaveAppearance: (appearance: AppearancePreferences) => Promise<boolean>;
  readonly onRestartCore: () => Promise<void>;
  readonly onProvidersChanged: (providers: readonly ProviderSummary[]) => void;
  readonly onProviderConnectionVerified: (result: ProviderConnectionTestResult) => void;
  readonly onProviderInvalidated: (providerId: string) => void;
  readonly onOpenOnboarding: () => void;
  readonly onCanonSectionChange: (section: CanonSection) => void;
  readonly onDataToolsSectionChange: (section: DataToolsSection) => void;
  readonly onProjectRestored: () => Promise<void>;
  readonly onWritingStatus: (message: string) => void;
}

export function AppShellPages(props: AppShellPagesProps) {
  const taskFilters = useRendererUiStore((state) => state.filters) ?? {};
  const readOnly = props.activeProject?.databaseMode === 'read-only';
  const projectId = props.activeProject?.projectId ?? null;
  const referenceMetrics = useReferenceHomeMetrics(
    props.bridge,
    projectId,
    (props.route === 'home' || props.route === 'project') &&
      props.capabilities.project.projectReadable,
    props.workspaceAttention ?? null,
  );
  const onContinue = () => {
    if (props.activeProject) {
      void props.onTransitionToRoute(continuationRoute(props.continuation));
      return;
    }
    const recent = [...props.recentProjects]
      .filter((project) => project.missingSince === null)
      .sort((left, right) => Date.parse(right.lastOpenedAt) - Date.parse(left.lastOpenedAt))[0];
    if (recent) void props.onOpenRecent(recent.projectId);
  };
  const onOpenDelivery = () => {
    props.onDataToolsSectionChange('import-export');
    void props.onTransitionToRoute('recovery');
  };
  const openWriting = (generationMode: ReferenceWritingMode, chapterId?: string | null) => {
    if (!projectId) {
      props.onReferenceNavigate('projects');
      return;
    }
    props.onNavigateToAuthorTarget({
      type: 'writing-action',
      projectId,
      generationMode,
      ...(chapterId ? { chapterId } : {}),
    });
  };
  const onOpenRole = (role: ReferenceAgentRoleId) => {
    if (!projectId) {
      props.onReferenceNavigate('projects');
      return;
    }
    switch (role) {
      case 'assembler':
        props.onNavigate('planning');
        break;
      case 'writer':
        openWriting('chapter');
        break;
      case 'merger':
        openWriting('merge');
        break;
      case 'tracker':
        void props.onTransitionToRoute('versions');
        break;
      case 'auditor':
        props.onNavigate('checks');
        break;
      case 'cleaner':
        props.onNavigate('canon');
        break;
    }
  };
  const onOpenTask = (target: ReferenceTaskTarget) => {
    if (!projectId || (target.projectId && target.projectId !== projectId)) return;
    const result = target.resultRefs[0];
    if (result) {
      props.onNavigateToAuthorTarget({
        type: 'task-result',
        projectId,
        chapterId: target.chapterId,
        result,
        generationMode: target.generationMode,
      });
      return;
    }
    if (target.generationMode) {
      openWriting(target.generationMode, target.chapterId);
    } else {
      void props.onTransitionToRoute(target.route);
    }
  };
  const referenceContext = {
    project: props.activeProject,
    providers: props.providers,
    tasks: props.tasks,
    aiReadiness: props.aiReadiness,
    capabilities: props.capabilities,
  };
  const skillContext = {
    projectId,
    ...(props.activeProject ? { projectName: props.activeProject.name } : {}),
    readOnly,
    providerAvailable: props.aiReadiness.status === 'ready',
    pending: Boolean(props.pendingKey),
    onNavigate: props.onReferenceNavigate,
    onWritingAction: openWriting,
    onOpenDelivery,
    onOpenJournal: () => void props.onTransitionToRoute('journal'),
    onOpenStateReview: () => {
      void props.onTransitionToRoute('canon').then((changed) => {
        if (changed) props.onCanonSectionChange('proposals');
      });
    },
  };
  const assetsContext = {
    bridge: props.bridge,
    project: props.activeProject,
    providers: props.providers,
    selectedEntityId: props.selection.entityId,
    selectedChapterId: props.selection.chapterId,
    selectedNoteId: props.selection.researchNoteId,
    navigationQuery: props.navigationQuery,
    onNavigate: props.onNavigateToAuthorTarget,
    onNavigateReference: props.onReferenceNavigate,
    onOpenProjects: () => props.onReferenceNavigate('projects'),
    onReturn: () => void props.onReturnToAuthorSource(),
  };
  const projectPreferences = props.settings.projectPreferences ?? [];
  const projectKinds = Object.fromEntries(
    projectPreferences.flatMap((item) =>
      item.category ? [[item.projectId, item.category] as const] : [],
    ),
  );
  return (
    <>
      {props.route === 'home' || props.route === 'project' ? (
        <HomePage
          activeProject={props.activeProject}
          activeTaskCount={props.tasks.length}
          continuation={props.continuation}
          disclosureMode={props.disclosureMode}
          healthSignals={props.healthSignals}
          message={props.message}
          onboardingRequest={props.onboardingRequest}
          pendingKey={props.pendingKey}
          projectCapabilities={props.capabilities.project}
          providerAvailable={props.aiReadiness.status === 'ready'}
          recentProjects={props.recentProjects}
          settings={props.settings}
          onCloseProject={(projectId) => void props.onCloseProject(projectId)}
          onCreate={props.onCreateFromOnboarding}
          onContinue={onContinue}
          onReferenceNavigate={props.onReferenceNavigate}
          referenceTasks={props.tasks}
          referenceMetrics={referenceMetrics}
          referenceProjectKinds={projectKinds}
          referenceWorkflowStages={getReferenceWorkflowStages(props.settings, projectId)}
          referenceAgentRoles={buildReferenceAgentRoles(referenceContext)}
          onMoveProject={(projectId) => void props.onMoveProject(projectId)}
          onNavigate={props.onNavigate}
          onWritingAction={props.onNavigateToAuthorTarget}
          onOpenRecent={(projectId) => void props.onOpenRecent(projectId)}
          onOpenRecovery={() => {
            props.onDataToolsSectionChange('recovery');
            void props.onTransitionToRoute('recovery');
          }}
          onOpenDelivery={onOpenDelivery}
          onOpenResource={(route) => void props.onTransitionToRoute(route)}
          onOpenSelected={(recover) => void props.onOpenSelected(recover)}
          onRelocateRecent={(projectId) => void props.onRelocateRecent(projectId)}
          onRemoveRecent={(projectId) => void props.onRemoveRecent(projectId)}
          onSaveSettings={props.onSaveSettings}
        />
      ) : null}

      {props.route === 'projects' ? (
        <ReferenceProjectsPage
          activeProject={props.activeProject}
          recentProjects={props.recentProjects}
          projectPreferences={projectPreferences}
          projectCapabilities={props.capabilities.project}
          pendingKey={props.pendingKey}
          message={props.message}
          onNewProject={props.onOpenOnboarding}
          onOpenRecovery={() => {
            props.onDataToolsSectionChange('recovery');
            void props.onTransitionToRoute('recovery');
          }}
          onOpenSelected={(recover) => void props.onOpenSelected(recover)}
          onContinue={() => void props.onTransitionToRoute('writing')}
          onOpenVersions={() => void props.onTransitionToRoute('versions')}
          onOpenCandidates={() => void props.onTransitionToRoute('candidates')}
          onOpenRecent={(id) => void props.onOpenRecent(id)}
          onRelocateRecent={(id) => void props.onRelocateRecent(id)}
          onRemoveRecent={(id) => void props.onRemoveRecent(id)}
          onCloseProject={(id) => void props.onCloseProject(id)}
          onMoveProject={(id) => void props.onMoveProject(id)}
          onSetProjectCategory={(id, category) =>
            props.onSaveSettings({ projectPreference: { projectId: id, category } })
          }
        />
      ) : null}

      {props.route === 'agents' ? (
        <ReferenceAgentPage
          {...referenceContext}
          bridge={props.bridge}
          onOpenTask={onOpenTask}
          onNavigate={props.onReferenceNavigate}
          onOpenRole={onOpenRole}
          onOpenProviders={() => props.onNavigate('settings', 'providers')}
        />
      ) : null}

      {props.route === 'tasks' ? (
        <ReferenceTasksPage
          bridge={props.bridge}
          project={props.activeProject}
          tasks={props.tasks}
          capabilities={props.capabilities}
          onNavigate={props.onReferenceNavigate}
          onOpenTask={onOpenTask}
        />
      ) : null}

      {props.route === 'skills' ? <ReferenceSkillsPage {...skillContext} /> : null}
      {props.route === 'workflow' ? (
        <ReferenceProjectReadGate
          project={props.activeProject}
          capabilities={props.capabilities}
          pending={Boolean(props.pendingKey)}
          onOpenRecovery={() => {
            void props.onTransitionToRoute('recovery').then((changed) => {
              if (changed) props.onDataToolsSectionChange('recovery');
            });
          }}
          onOpenSettings={() => props.onNavigate('settings', 'advanced')}
        >
          {() => (
            <ReferenceWorkflowPage
              {...skillContext}
              {...(projectId && props.capabilities.project.projectReadable
                ? {
                    progress: {
                      bridge: props.bridge,
                      chapterId:
                        (props.selection.projectId === projectId
                          ? props.selection.chapterId
                          : null) ??
                        (props.continuation?.projectId === projectId
                          ? props.continuation.chapterId
                          : null),
                      onNavigateTarget: props.onNavigateToAuthorTarget,
                      onOpenReview: (chapterId: string, versionId: string) =>
                        props.onNavigateToAuthorTarget({
                          type: 'chapter-checks',
                          projectId,
                          chapterId,
                          versionId,
                        }),
                    },
                  }
                : {})}
              settings={props.settings}
              onSaveSettings={props.onSaveSettings}
            />
          )}
        </ReferenceProjectReadGate>
      ) : null}

      {props.route === 'materials' || props.route === 'knowledge' ? (
        <ReferenceProjectReadGate
          project={props.activeProject}
          capabilities={props.capabilities}
          pending={Boolean(props.pendingKey)}
          onOpenRecovery={() => {
            void props.onTransitionToRoute('recovery').then((changed) => {
              if (changed) props.onDataToolsSectionChange('recovery');
            });
          }}
          onOpenSettings={() => props.onNavigate('settings', 'advanced')}
        >
          {() =>
            props.route === 'materials' ? (
              <ReferenceMaterialsPage {...assetsContext} />
            ) : (
              <ReferenceKnowledgePage
                {...assetsContext}
                destination={
                  isReferenceAuthorDestination(props.referenceDestination)
                    ? props.referenceDestination
                    : null
                }
              />
            )
          }
        </ReferenceProjectReadGate>
      ) : null}

      {props.route === 'settings' ? (
        <SettingsPage
          appearance={props.appearance}
          bridge={props.bridge}
          coreStatus={props.coreStatus}
          disclosureMode={props.disclosureMode}
          message={props.message}
          pendingKey={props.pendingKey}
          project={props.activeProject}
          providers={props.providers}
          settings={props.settings}
          aiReady={props.aiReadiness.status === 'ready'}
          initialSection={props.settingsInitialSection ?? 'general'}
          onProvidersChanged={props.onProvidersChanged}
          onProviderConnectionVerified={props.onProviderConnectionVerified}
          onProviderInvalidated={props.onProviderInvalidated}
          onClose={props.onCloseSettings}
          onResetSettings={() => void props.onResetSettings()}
          onRestartCore={() => void props.onRestartCore()}
          onSaveAppearance={props.onSaveAppearance}
          onSaveSettings={props.onSaveSettings}
          onOpenOnboarding={props.onOpenOnboarding}
        />
      ) : null}

      {(props.route === 'planning' || props.route === 'structure') && props.activeProject ? (
        <PlanningWorkbench
          bridge={props.bridge}
          projectId={props.activeProject.projectId}
          readOnly={readOnly}
          disclosureMode={props.route === 'structure' ? 'professional' : props.disclosureMode}
          selectedVolumeId={props.route === 'structure' ? props.selection.volumeId : null}
          onDisclosureModeChange={(mode) => {
            if (props.route === 'structure' && mode === 'beginner') {
              void props.onTransitionToRoute('planning').then((changed) => {
                if (changed) void props.onSaveSettings({ defaultMode: mode });
              });
            } else void props.onSaveSettings({ defaultMode: mode });
          }}
          onNavigate={props.onNavigateToAuthorTarget}
          onClose={() => void props.onTransitionToRoute('writing')}
          onReturn={() => void props.onReturnToAuthorSource()}
        />
      ) : null}

      {props.route === 'canon' && props.activeProject ? (
        <CanonWorkbench
          bridge={props.bridge}
          projectId={props.activeProject.projectId}
          projectName={props.activeProject.name}
          readOnly={readOnly}
          section={props.canonSection}
          selectedEntityId={props.selection.entityId}
          selectedChapterId={props.selection.chapterId}
          onNavigate={props.onNavigateToAuthorTarget}
          onSectionChange={props.onCanonSectionChange}
          onReturn={() => void props.onReturnToAuthorSource()}
        />
      ) : null}

      {props.route === 'research' && props.activeProject ? (
        <ResearchWorkbench
          bridge={props.bridge}
          projectId={props.activeProject.projectId}
          readOnly={readOnly}
          selectedNoteId={props.selection.researchNoteId}
          navigationQuery={props.navigationQuery}
          onNavigate={props.onNavigateToAuthorTarget}
          onReturn={() => void props.onReturnToAuthorSource()}
          onSelectNote={(noteId) => {
            if (!noteId) return;
            props.onNavigateToAuthorTarget({
              type: 'research-note',
              projectId: props.activeProject!.projectId,
              noteId,
              query: null,
            });
          }}
          onClose={() => void props.onTransitionToRoute('writing')}
        />
      ) : null}

      {props.route === 'journal' && props.activeProject ? (
        <JournalWorkbench
          key={projectId + ':' + (taskFilters['navigation.journalEntryId'] ?? '')}
          selectedEntryId={taskFilters['navigation.journalEntryId'] ?? null}
          bridge={props.bridge}
          projectId={props.activeProject.projectId}
          readOnly={readOnly}
          onNavigate={props.onNavigateToAuthorTarget}
        />
      ) : null}

      {props.route === 'recovery' && props.activeProject ? (
        <RecoveryOverviewGate bridge={props.bridge} projectId={props.activeProject.projectId}>
          {(recoveryBridge) => (
            <DataToolsWorkbench
              bridge={recoveryBridge}
              publicationPresets={
                projectPreferences.find((pref) => pref.projectId === projectId)
                  ?.publicationPresets ?? []
              }
              onSaveSettings={props.onSaveSettings}
              originalPath={props.activeProject!.workspacePath}
              onNavigate={props.onNavigateToAuthorTarget}
              projectId={props.activeProject!.projectId}
              readOnly={readOnly}
              section={props.dataToolsSection}
              onClose={() => void props.onTransitionToRoute('writing')}
              onProjectRestored={props.onProjectRestored}
              onSectionChange={props.onDataToolsSectionChange}
            />
          )}
        </RecoveryOverviewGate>
      ) : null}

      {isWritingRoute(props.route) && props.activeProject ? (
        <WritingWorkbench
          key={props.activeProject.projectId}
          bridge={props.bridge}
          disclosureMode={props.disclosureMode}
          initialContinuation={props.continuation}
          panel={props.writingPanel}
          project={props.activeProject}
          typewriterMode={props.settings.typewriterMode}
          typewriterAnchorPercent={props.settings.typewriterAnchorPercent}
          onTypewriterModeChange={(enabled) => props.onSaveSettings({ typewriterMode: enabled })}
          navigationChapterId={props.selection.chapterId}
          navigationLogicalBlockId={props.selection.logicalBlockId}
          navigationVersionId={props.selection.versionId}
          navigationQuery={props.navigationQuery}
          navigationGenerationMode={props.navigationGenerationMode}
          navigationCandidateId={taskFilters['navigation.candidateId'] ?? null}
          navigationCandidateReviewRunId={taskFilters['navigation.candidateReviewRunId'] ?? null}
          onNavigate={props.onNavigateToAuthorTarget}
          onPanelChange={(panel) =>
            void props.onTransitionToRoute(
              panel === 'versions' ? 'versions' : panel === 'candidates' ? 'candidates' : 'writing',
            )
          }
          onStatus={props.onWritingStatus}
          onReturn={() => void props.onReturnToAuthorSource()}
        />
      ) : null}

      {props.route === 'checks' && props.activeProject ? (
        <ChecksWorkbench
          key={
            projectId +
            ':' +
            (taskFilters['navigation.validationBatchId'] ?? '') +
            ':' +
            (taskFilters['navigation.chapterChecksVersionId'] ?? '')
          }
          selectedBatchId={taskFilters['navigation.validationBatchId'] ?? null}
          selectedVersionId={taskFilters['navigation.chapterChecksVersionId'] ?? null}
          selectedChapterId={props.selection.chapterId}
          bridge={props.bridge}
          projectId={props.activeProject.projectId}
          readOnly={readOnly}
          onNavigate={props.onNavigateToAuthorTarget}
        />
      ) : null}
    </>
  );
}
