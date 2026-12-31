import { useEffect, useRef, type ReactNode, type RefObject } from 'react';

import type {
  AppSettings,
  AppSettingsUpdate,
  CoreStatus,
  ProjectWorkspaceSummary,
  TaskSnapshot,
} from '@worldforge/contracts';

import { ContextHelp } from '../components/context-help.js';
import { WorkbenchIcon } from '../components/workbench-icon.js';
import { SafetyBanner } from '../components/safety-banner.js';
import { TaskBar } from '../components/task-bar.js';
import { commandPaletteShortcutLabel } from '../features/command-palette/command-catalog.js';
import type { CapabilityMatrix } from '../runtime/capability-matrix.js';
import type { RendererStatus } from '../runtime/status-arbitrator.js';
import type {
  AppDisclosureMode,
  PrimaryNavigationId,
  PrimaryNavigationItem,
} from '../shell/app-shell-model.js';
import {
  REFERENCE_SIDEBAR,
  referenceSidebarIdForRoute,
  referenceTaskSummary,
  type ReferenceDestination,
} from '../shell/reference-navigation.js';
import type { RendererRouteId } from '../state/ui-state-boundary.js';
import type { FailureView } from './app-shell-helpers.js';

interface AppShellLayoutProps {
  readonly children: ReactNode;
  readonly activeProject: ProjectWorkspaceSummary | null;
  readonly capabilities: CapabilityMatrix;
  readonly coreStatus: CoreStatus | null;
  readonly tasks: readonly TaskSnapshot[];
  readonly pendingKey: string | null;
  readonly message: string | null;
  readonly navigation: readonly PrimaryNavigationItem[];
  readonly disclosureMode: AppDisclosureMode;
  readonly route: RendererRouteId;
  readonly settings: AppSettings;
  readonly failure: FailureView | null;
  readonly globalStatus: RendererStatus | null;
  readonly globalStatusAction?: { readonly label: string; readonly run: () => void };
  readonly foregroundTaskId: string | null;
  readonly navOpen: boolean;
  readonly helpOpen: boolean;
  readonly commandPaletteOpen: boolean;
  readonly navToggle: RefObject<HTMLButtonElement | null>;
  readonly settingsTrigger: RefObject<HTMLButtonElement | null>;
  readonly helpTrigger: RefObject<HTMLButtonElement | null>;
  readonly commandPaletteTrigger: RefObject<HTMLButtonElement | null>;
  readonly mainContent: RefObject<HTMLElement | null>;
  readonly onNavOpenChange: (open: boolean) => void;
  readonly onHelpOpenChange: (open: boolean) => void;
  readonly onCommandPaletteOpenChange: (open: boolean) => void;
  readonly onNavigate: (id: PrimaryNavigationId) => void;
  readonly onReferenceNavigate: (target: ReferenceDestination) => void;
  readonly onTransitionToRoute: (route: RendererRouteId) => Promise<boolean>;
  readonly onOpenCanonSection: (section: 'continuity' | 'narrative' | 'proposals') => void;
  readonly onOpenDataToolsSection: (section: 'recovery' | 'import-export') => void;
  readonly onMoveProject: (projectId: string) => Promise<void>;
  readonly onCloseProject: (projectId: string) => Promise<void>;
  readonly onSaveSettings: (update: AppSettingsUpdate) => Promise<boolean>;
  readonly onOpenOnboarding: () => void;
  readonly onCancelTask: (taskId: string, projectId: string | null) => Promise<void>;
}

const coreStatusLabels: Readonly<Record<CoreStatus['status'], string>> = {
  stopped: '已停止',
  starting: '正在启动',
  healthy: '已就绪',
  draining: '正在收尾',
  degraded: '受限运行',
  crashed: '连接异常',
};

export function AppShellLayout(props: AppShellLayoutProps) {
  const dashboard = props.route === 'home' || props.route === 'project';
  const selectedNavigation = referenceSidebarIdForRoute(props.route);
  const taskSummary = referenceTaskSummary(props.tasks);
  // Routine notices stay readable and actionable without shifting the reference hero.
  // Safety and failure states must still interrupt the dashboard prominently.
  const deferDashboardNotice =
    dashboard &&
    props.globalStatus !== null &&
    props.globalStatus.priority !== 'P0' &&
    props.globalStatus.id !== 'failure' &&
    props.globalStatus.id !== 'core';
  const globalBanner = props.globalStatus ? (
    <SafetyBanner
      action={props.globalStatusAction}
      diagnosticId={
        props.globalStatus.id === 'failure' ? (props.failure?.diagnosticId ?? null) : null
      }
      kind={
        props.globalStatus.id === 'failure' || props.globalStatus.id === 'core'
          ? 'danger'
          : props.globalStatus.priority === 'P0' || props.globalStatus.priority === 'P2'
            ? 'warning'
            : 'info'
      }
      message={props.globalStatus.message}
      title={
        props.globalStatus.id === 'failure'
          ? (props.failure?.title ?? '操作失败')
          : props.globalStatus.priority === 'P0'
            ? '保护状态'
            : '工作区状态'
      }
    />
  ) : null;
  const creatorMenu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (creatorMenu.current) creatorMenu.current.open = false;
  }, [props.route]);
  return (
    <div
      className="react-app-shell reference-app-shell"
      data-react-runtime="running"
      data-react-shell
      data-shell-route={props.route}
      data-dashboard={dashboard}
    >
      <img
        className="study-backdrop"
        src="./assets/worldforge-autumn-study.webp"
        width="1672"
        height="941"
        alt=""
        draggable={false}
      />
      <header className="react-top-bar reference-top-bar">
        <button
          aria-expanded={props.navOpen}
          aria-label="打开一级导航"
          className="icon-button react-nav-toggle"
          ref={props.navToggle}
          type="button"
          onClick={() => props.onNavOpenChange(!props.navOpen)}
        >
          <WorkbenchIcon name="menu" />
        </button>
        {!dashboard ? (
          <span className="reference-page-title">
            {REFERENCE_SIDEBAR.find((item) => item.id === selectedNavigation)?.label}
          </span>
        ) : null}
        <div className="reference-top-actions">
          <button
            aria-expanded={props.commandPaletteOpen}
            aria-label="搜索与命令"
            data-command-id="system.commandPalette"
            className="icon-button react-command-palette-trigger"
            data-open-command-palette
            ref={props.commandPaletteTrigger}
            title={`搜索与命令 · ${commandPaletteShortcutLabel(globalThis.navigator?.platform ?? '', props.settings.shortcutOverrides)}`}
            type="button"
            onClick={() => props.onCommandPaletteOpenChange(true)}
          >
            <WorkbenchIcon name="search" />
          </button>
          <button
            className="icon-button reference-task-trigger"
            aria-label={taskSummary.label}
            title={taskSummary.label}
            data-open-task-queue
            data-command-id="route.tasks"
            type="button"
            onClick={() => props.onReferenceNavigate('tasks')}
          >
            <WorkbenchIcon name="bell" />
            {taskSummary.needsAttention ? (
              <span
                className="reference-task-dot"
                aria-hidden="true"
                data-task-attention={taskSummary.failed > 0 ? 'failed' : 'active'}
              />
            ) : null}
          </button>
          <details
            className="reference-creator-menu"
            ref={creatorMenu}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}
          >
            <summary aria-label="创作者菜单">
              <span className="reference-creator-avatar" aria-hidden="true">
                <img src="./assets/worldforge-reference-avatar.webp" alt="" />
              </span>
              <span>创作者</span>
              <WorkbenchIcon name="chevron" />
            </summary>
            <div className="reference-creator-popover">
              <strong>本地创作者</strong>
              <div className="react-top-bar__status" aria-live="polite">
                <span data-status={props.coreStatus?.status ?? 'starting'}>
                  {props.coreStatus ? coreStatusLabels[props.coreStatus.status] : '正在连接'}
                </span>
                <span>
                  {props.activeProject?.databaseMode === 'read-only' ? '作品只读' : '本地保存'}
                </span>
              </div>
              <button
                aria-label="设置"
                className="quiet-button"
                data-command-id="navigation.settings"
                data-open-local-settings
                type="button"
                onClick={() => props.onNavigate('settings')}
              >
                <WorkbenchIcon name="settings" />
                <span>设置</span>
              </button>
              <button
                aria-expanded={props.helpOpen}
                aria-label="帮助"
                className="quiet-button"
                data-open-context-help
                ref={props.helpTrigger}
                type="button"
                onClick={() => props.onHelpOpenChange(!props.helpOpen)}
              >
                <WorkbenchIcon name="help" />
                <span>帮助</span>
              </button>
              {dashboard && props.activeProject ? <ProjectContext {...props} /> : null}
            </div>
          </details>
        </div>
      </header>

      <div className="react-shell-grid" data-nav-open={props.navOpen}>
        <nav className="react-primary-nav" aria-label="一级导航">
          <button className="react-brand" type="button" onClick={() => props.onNavigate('home')}>
            <span className="react-brand__mark">
              <img src="./assets/worldforge-reference-flame.webp" alt="" />
            </span>
            <span className="react-brand__wordmark">
              <strong>WorldForge</strong>
              <small>创世工坊</small>
            </span>
          </button>
          <div className="reference-nav-items">
            {REFERENCE_SIDEBAR.map((item) => (
              <button
                aria-current={selectedNavigation === item.id ? 'page' : undefined}
                className="react-primary-nav__item"
                data-command-id={
                  item.id === 'home' || item.id === 'settings'
                    ? `navigation.${item.id}`
                    : `route.${item.id}`
                }
                data-current={selectedNavigation === item.id}
                data-primary-navigation={item.id}
                data-open-settings={item.id === 'settings' ? '' : undefined}
                ref={item.id === 'settings' ? props.settingsTrigger : undefined}
                key={item.id}
                type="button"
                onClick={() => {
                  props.onNavOpenChange(false);
                  if (item.id === 'home' || item.id === 'settings') props.onNavigate(item.id);
                  else props.onReferenceNavigate(item.id);
                }}
              >
                <WorkbenchIcon name={item.icon} />
                <span className="react-primary-nav__copy">
                  <strong>{item.label}</strong>
                </span>
              </button>
            ))}
          </div>
        </nav>
        {props.navOpen ? (
          <button
            aria-label="关闭一级导航"
            className="react-nav-scrim"
            type="button"
            onClick={() => props.onNavOpenChange(false)}
          />
        ) : null}

        <main className="react-main" ref={props.mainContent}>
          {!dashboard && props.activeProject ? <ProjectContext {...props} /> : null}
          {!deferDashboardNotice ? globalBanner : null}
          {props.helpOpen ? (
            <ContextHelp
              disclosureMode={props.disclosureMode}
              route={props.route}
              seenTips={props.settings.onboardingTipsSeen}
              onClose={() => {
                props.onHelpOpenChange(false);
                window.requestAnimationFrame(() => props.helpTrigger.current?.focus());
              }}
              onDismissTip={(tip) =>
                void props.onSaveSettings({
                  onboardingTipsSeen: [...new Set([...props.settings.onboardingTipsSeen, tip])],
                })
              }
              onOpenOnboarding={props.onOpenOnboarding}
            />
          ) : null}
          {props.children}
          {deferDashboardNotice ? (
            <div className="reference-dashboard-notice" data-dashboard-notice>
              {globalBanner}
            </div>
          ) : null}
        </main>
      </div>

      <TaskBar
        foregroundTaskId={props.foregroundTaskId}
        tasks={props.tasks}
        onCancel={(taskId, projectId) => void props.onCancelTask(taskId, projectId)}
      />
    </div>
  );
}

function ProjectContext(props: AppShellLayoutProps) {
  const project = props.activeProject;
  if (!project) return null;
  return (
    <details
      className="react-project-context"
      data-active-project
      data-react-project-context
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}
    >
      <summary>
        <WorkbenchIcon name="folder" />
        <strong data-active-project-name>{project.name}</strong>
        <span data-active-project-mode>
          {project.databaseMode === 'read-only' ? '只读' : '已打开'}
        </span>
        <WorkbenchIcon name="chevron" />
      </summary>
      <div className="reference-project-popover">
        <span data-active-project-path title={project.workspacePath}>
          {project.workspacePath}
        </span>
        {project.databaseMode === 'read-only' ? (
          <span data-active-project-readonly>{project.readOnlyReason ?? '兼容性保护'}</span>
        ) : null}
        {props.message ? (
          <span data-project-operation-status role="status">
            {props.message}
          </span>
        ) : null}
        <div className="react-project-context__actions">
          {[
            ['continuity', '连续性账本', '当前作品处于恢复保护状态，连续性账本暂不可读取。'],
            ['narrative', '伏笔与弧光', '当前作品处于恢复保护状态，伏笔与弧光暂不可读取。'],
            ['proposals', '智能审阅', '当前作品处于恢复保护状态，智能审阅暂不可读取。'],
          ].map(([section, label, title]) => (
            <button
              className="quiet-button"
              data-open-continuity={section === 'continuity' ? '' : undefined}
              data-open-narrative-planning={section === 'narrative' ? '' : undefined}
              data-open-state-proposals={section === 'proposals' ? '' : undefined}
              disabled={!props.capabilities.project.canonReadable || Boolean(props.pendingKey)}
              key={section}
              title={props.capabilities.project.canonReadable ? undefined : title}
              type="button"
              onClick={() =>
                props.onOpenCanonSection(section as 'continuity' | 'narrative' | 'proposals')
              }
            >
              {label}
            </button>
          ))}
          <button
            className="quiet-button"
            data-open-recovery
            disabled={
              (!props.capabilities.project.restoreAvailable &&
                !props.capabilities.project.exportAvailable) ||
              Boolean(props.pendingKey)
            }
            type="button"
            onClick={() => props.onOpenDataToolsSection('recovery')}
          >
            恢复与导出
          </button>
          <button
            className="quiet-button"
            data-open-text-io
            disabled={!props.capabilities.project.exportAvailable || Boolean(props.pendingKey)}
            title={
              props.capabilities.project.exportAvailable
                ? undefined
                : '当前作品无法安全导入或导出。'
            }
            type="button"
            onClick={() => props.onOpenDataToolsSection('import-export')}
          >
            导入导出
          </button>
          <button
            className="quiet-button"
            data-move-project
            disabled={!props.capabilities.project.moveAvailable || Boolean(props.pendingKey)}
            type="button"
            onClick={() => void props.onMoveProject(project.projectId)}
          >
            移动项目
          </button>
          <button
            className="quiet-button"
            data-close-project
            disabled={Boolean(props.pendingKey)}
            type="button"
            onClick={() => void props.onCloseProject(project.projectId)}
          >
            关闭项目
          </button>
        </div>
      </div>
    </details>
  );
}
