import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

import type {
  AppSettings,
  AppSettingsUpdate,
  CreativePath,
  ProjectCreateInput,
  ProjectContinuationSnapshot,
  ProjectWorkspaceSummary,
  RecentProject,
  TaskSnapshot,
} from '@worldforge/contracts';

import {
  createHomeDashboardModel,
  createHomeReferenceOverview,
  filterHomeProjects,
  HOME_PROJECT_FILTERS,
  homeProjectCoverSource,
  type HomeProjectCategory,
  type HomeProjectFilter,
  type HomeHealthSignal,
} from '../../shell/home-dashboard-model.js';
import type { ProjectCapabilities } from '../../runtime/capability-matrix.js';
import type { AppDisclosureMode, PrimaryNavigationId } from '../../shell/app-shell-model.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import type { SettingsBasicSectionId } from '../../shell/settings-navigation-model.js';
import { WorkbenchIcon } from '../../components/workbench-icon.js';
import {
  HomeCreativeTools,
  HomeWorkflow,
  HomeQuickEntries,
  HomeProjectUtilities,
  type HomeReferenceDestination,
  type HomeWorkflowStage,
  type HomeReferenceAgentRole,
} from './home-workbench.js';

export interface HomePageProps {
  readonly disclosureMode: AppDisclosureMode;
  readonly activeProject: ProjectWorkspaceSummary | null;
  readonly continuation: ProjectContinuationSnapshot | null;
  readonly recentProjects: readonly RecentProject[];
  readonly healthSignals: readonly HomeHealthSignal[];
  readonly activeTaskCount: number;
  readonly pendingKey: string | null;
  readonly message: string | null;
  readonly settings: AppSettings;
  readonly providerAvailable: boolean;
  readonly projectCapabilities: ProjectCapabilities;
  readonly onboardingRequest: number;
  readonly onNavigate: (navigation: PrimaryNavigationId, section?: SettingsBasicSectionId) => void;
  readonly onCreate: (plan: OnboardingProjectPlan) => Promise<boolean>;
  readonly onSaveSettings: (update: AppSettingsUpdate) => Promise<boolean>;
  readonly onContinue: () => void;
  readonly onWritingAction?: (target: AuthorNavigationTarget) => void;
  readonly onOpenSelected: (recover: boolean) => void;
  readonly onOpenRecent: (projectId: string) => void;
  readonly onRelocateRecent: (projectId: string) => void;
  readonly onRemoveRecent: (projectId: string) => void;
  readonly onCloseProject: (projectId: string) => void;
  readonly onMoveProject: (projectId: string) => void;
  readonly onOpenRecovery: () => void;
  readonly onOpenDelivery?: () => void;
  readonly onOpenResource?: (route: 'research' | 'journal') => void;
  readonly onReferenceNavigate?: (target: HomeReferenceDestination) => void;
  readonly referenceTasks?: readonly TaskSnapshot[];
  readonly referenceMetrics?: {
    readonly pending: number | null;
    readonly weeklyOutputs: number | null;
    readonly qualityLabel: string;
    readonly weeklyAcceptedCandidates?: number | null;
    readonly weeklyFinalizedChapters?: number | null;
  };
  readonly referenceWorkflowStages?: readonly HomeWorkflowStage[];
  readonly referenceProjectKinds?: Readonly<Record<string, HomeProjectCategory>>;
  readonly referenceAgentRoles?: readonly HomeReferenceAgentRole[];
}

export interface OnboardingProjectPlan {
  readonly project: ProjectCreateInput;
  readonly creativePath: CreativePath;
  readonly destination: 'writing' | 'planning' | 'import-export';
}

type OnboardingEntry = 'sample' | 'quick' | 'complete' | 'import' | 'blank';

export function HomePage(props: HomePageProps) {
  const [creating, setCreating] = useState(false);
  const [entry, setEntry] = useState<OnboardingEntry>('quick');
  const [projectFilter, setProjectFilter] = useState<HomeProjectFilter>('all');
  const [outputProjectId, setOutputProjectId] = useState<string | null>(null);
  const outputTrigger = useRef<HTMLButtonElement>(null);
  const createTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setOutputProjectId(null);
  }, [props.activeProject?.projectId]);
  const utilitiesRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (props.onboardingRequest <= 0) return;
    setEntry('complete');
    setCreating(true);
  }, [props.onboardingRequest]);
  const closeCreateDialog = (): void => {
    setCreating(false);
    window.requestAnimationFrame(() => createTrigger.current?.focus());
  };
  const startCreation = (): void => {
    setEntry('quick');
    setCreating(true);
  };
  const model = createHomeDashboardModel({
    disclosureMode: props.disclosureMode,
    continuation:
      props.activeProject && props.continuation?.status === 'ready'
        ? {
            projectId: props.activeProject.projectId,
            projectName: props.activeProject.name,
            chapterId: props.continuation.chapterId,
            chapterTitle: props.continuation.chapterTitle,
          }
        : null,
    recentProjects: props.recentProjects,
    healthSignals: props.healthSignals,
    activeTaskCount: props.activeTaskCount,
  });
  const overview = createHomeReferenceOverview(props.referenceTasks, props.activeTaskCount);
  const metrics = props.referenceMetrics ?? {
    pending: overview.pending,
    weeklyOutputs: overview.weeklyOutputs,
    qualityLabel: '未获取',
  };
  const visibleProjects = filterHomeProjects(
    model.recentProjects,
    projectFilter,
    props.referenceProjectKinds,
  ).slice(0, 3);
  const openProjectManager = (): void => {
    if (props.onReferenceNavigate) props.onReferenceNavigate('projects');
    else if (utilitiesRef.current) {
      utilitiesRef.current.open = true;
      utilitiesRef.current.scrollIntoView({ block: 'start' });
    }
  };

  return (
    <section className="react-home-page home-reference" data-react-home>
      <header className="home-hero" aria-labelledby="home-title">
        <div className="home-hero__content">
          <h1 id="home-title">AI执笔 · 作者导演</h1>
          <p className="home-hero__subtitle">从灵感到成稿，让创作更自由</p>
        </div>
        <aside className="home-hero__summary reference-panel" aria-label="本地创作概况">
          <strong>你好，创作者</strong>
          <p>今日宜：构思 · 创作 · 迭代</p>
          <dl>
            <div data-home-stat="running">
              <dd>
                <WorkbenchIcon name="canon" />
                {overview.running}
              </dd>
              <dt>进行中</dt>
            </div>
            <div data-home-stat="pending">
              <dd>
                <WorkbenchIcon name="check" />
                {metrics.pending ?? '—'}
              </dd>
              <dt>待处理</dt>
            </div>
            <div data-home-stat="weekly">
              <dd>
                <WorkbenchIcon name="tasks" />
                {metrics.weeklyOutputs ?? '—'}
                {metrics.weeklyOutputs !== null ? <small>字</small> : null}
              </dd>
              <dt>
                <button
                  className="home-project-see-all"
                  type="button"
                  ref={outputTrigger}
                  data-home-output-details
                  aria-haspopup="dialog"
                  disabled={!props.activeProject}
                  title={props.activeProject ? '查看本周创作明细' : '请先打开作品'}
                  onClick={() => setOutputProjectId(props.activeProject?.projectId ?? null)}
                >
                  本周手写
                </button>
              </dt>
            </div>
            <div data-home-stat="quality">
              <dd className="home-quality-pending">{metrics.qualityLabel}</dd>
              <dt>检查状态</dt>
            </div>
          </dl>
        </aside>
      </header>

      <div className="home-reference-content">
        <div className="home-reference-grid">
          <div className="home-reference-main">
            <HomeWorkflow {...props} />
            <section
              className="home-reference-projects reference-panel"
              aria-labelledby="react-recent-heading"
            >
              <header className="home-section-heading">
                <h2 id="react-recent-heading">
                  <WorkbenchIcon name="canon" />
                  最近项目
                </h2>
                <div className="home-project-filters" role="group" aria-label="项目类型">
                  {HOME_PROJECT_FILTERS.map((filter) => (
                    <button
                      type="button"
                      key={filter.id}
                      aria-pressed={projectFilter === filter.id}
                      data-home-project-filter={filter.id}
                      onClick={() => setProjectFilter(filter.id)}
                    >
                      {filter.label}
                    </button>
                  ))}
                </div>
                <button className="home-project-see-all" type="button" onClick={openProjectManager}>
                  查看全部
                  <WorkbenchIcon name="chevron" />
                </button>
              </header>
              {visibleProjects.length > 0 ? (
                <div className="home-reference-project-list">
                  {visibleProjects.map((project) => {
                    const current = props.activeProject?.projectId === project.projectId;
                    const category = props.referenceProjectKinds?.[project.projectId];
                    const latest = model.recentProjects[0]?.projectId === project.projectId;
                    const label = category
                      ? HOME_PROJECT_FILTERS.find((filter) => filter.id === category)?.label
                      : '未分类';
                    const canOpen =
                      !props.pendingKey &&
                      (!props.activeProject ||
                        (current && props.projectCapabilities.draftReadable));
                    const open = (): void => {
                      if (current) props.onContinue();
                      else props.onOpenRecent(project.projectId);
                    };
                    return (
                      <article
                        className="home-reference-project"
                        data-recent-card
                        data-react-recent-card
                        data-missing={project.missing}
                        data-project-missing={project.missing}
                        key={project.projectId}
                      >
                        <img
                          className="home-reference-project__cover"
                          src={homeProjectCoverSource(project.projectId, category)}
                          alt=""
                          loading="lazy"
                        />
                        <div className="home-reference-project__body">
                          <h3>
                            {project.displayName}
                            <span>{label}</span>
                          </h3>
                          <p>
                            {project.missing
                              ? '路径已丢失'
                              : current && props.continuation?.status === 'ready'
                                ? props.continuation.chapterTitle
                                : '本地作品'}
                            <span>
                              {current
                                ? '进行中'
                                : new Date(project.lastOpenedAt).toLocaleDateString('zh-CN', {
                                    month: 'numeric',
                                    day: 'numeric',
                                  })}
                            </span>
                          </p>
                          <div className="home-reference-project__actions">
                            {project.missing ? (
                              <button
                                className="home-project-primary"
                                type="button"
                                data-relocate-recent
                                disabled={Boolean(props.pendingKey)}
                                onClick={() => props.onRelocateRecent(project.projectId)}
                              >
                                重新定位
                                <WorkbenchIcon name="arrow" />
                              </button>
                            ) : (
                              <button
                                className="home-project-primary"
                                type="button"
                                data-open-recent
                                disabled={!canOpen}
                                title={
                                  !canOpen && props.activeProject ? '请先关闭当前作品' : undefined
                                }
                                onClick={open}
                              >
                                {current || latest ? '继续写作' : '打开'}
                                <WorkbenchIcon name="arrow" />
                              </button>
                            )}
                            <details className="home-project-menu">
                              <summary aria-label={`${project.displayName}更多操作`}>···</summary>
                              <div>
                                <p title={project.workspacePath}>{project.workspacePath}</p>
                                <button
                                  type="button"
                                  data-remove-recent
                                  disabled={Boolean(props.pendingKey)}
                                  onClick={() => props.onRemoveRecent(project.projectId)}
                                >
                                  移除记录
                                </button>
                              </div>
                            </details>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="home-reference-empty" data-recent-empty>
                  <WorkbenchIcon name="book" />
                  <strong>
                    {projectFilter === 'all'
                      ? '还没有最近作品'
                      : `暂无${HOME_PROJECT_FILTERS.find((filter) => filter.id === projectFilter)?.label}项目`}
                  </strong>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={
                      Boolean(props.pendingKey) ||
                      (projectFilter === 'all' && Boolean(props.activeProject))
                    }
                    onClick={
                      projectFilter === 'all'
                        ? () => props.onOpenSelected(false)
                        : openProjectManager
                    }
                  >
                    {projectFilter === 'all' ? '打开作品' : '管理分类'}
                    <WorkbenchIcon name="arrow" />
                  </button>
                </div>
              )}
            </section>
          </div>
          <HomeCreativeTools {...props} />
        </div>
        <HomeQuickEntries
          {...props}
          createTrigger={createTrigger}
          onCreateProject={startCreation}
        />

        {props.message ? (
          <p className="react-operation-message" role="status" aria-live="polite">
            {props.message}
          </p>
        ) : null}
        {model.prompts.length > 0 ? (
          <div className="react-health-grid" aria-label="作品状态提示">
            {model.prompts.map((prompt) => (
              <article
                className="react-health-card"
                data-severity={prompt.severity}
                key={prompt.id}
              >
                <strong>{prompt.title}</strong>
                <p>{prompt.message}</p>
              </article>
            ))}
          </div>
        ) : null}

        <details className="home-utilities reference-panel" ref={utilitiesRef}>
          <summary>
            作品管理与恢复
            <WorkbenchIcon name="chevron" />
          </summary>
          <div className="home-utilities__body">
            <div className="react-page-actions">
              <button
                type="button"
                className="quiet-button"
                disabled={Boolean(props.activeProject) || Boolean(props.pendingKey)}
                onClick={startCreation}
              >
                新建作品
              </button>
              <button
                type="button"
                className="quiet-button"
                data-react-open-project
                disabled={Boolean(props.activeProject) || Boolean(props.pendingKey)}
                onClick={() => props.onOpenSelected(false)}
              >
                打开作品
              </button>
              <button
                type="button"
                className="quiet-button"
                data-recover-unreadable-project
                disabled={Boolean(props.activeProject) || Boolean(props.pendingKey)}
                onClick={() => props.onOpenSelected(true)}
              >
                恢复受损作品
              </button>
              {model.showDetailedTaskSummary ? (
                <span>活动任务：{model.activeTaskCount}</span>
              ) : null}
            </div>
            <HomeProjectUtilities {...props} />
            {props.activeProject ? (
              <>
                {props.settings.onboardingCompleted &&
                !props.settings.onboardingScaffoldDismissed ? (
                  <aside className="react-onboarding-scaffold" aria-label="下一步建议">
                    <div>
                      <strong>下一步建议</strong>
                      <p>可先补充作品规划和人物边界，也可以直接继续正文；作品功能不会受影响。</p>
                    </div>
                    <button
                      className="quiet-button"
                      type="button"
                      onClick={() =>
                        void props.onSaveSettings({ onboardingScaffoldDismissed: true })
                      }
                    >
                      知道了
                    </button>
                  </aside>
                ) : null}
                <ActiveProjectCard
                  project={props.activeProject}
                  continuation={props.continuation}
                  creativePath={props.settings.creativePath}
                  pending={Boolean(props.pendingKey)}
                  projectCapabilities={props.projectCapabilities}
                  providerAvailable={props.providerAvailable}
                  onContinue={props.onContinue}
                  onNavigate={props.onNavigate}
                  {...(props.onWritingAction ? { onWritingAction: props.onWritingAction } : {})}
                  onClose={() => props.onCloseProject(props.activeProject?.projectId ?? '')}
                  onMove={() => props.onMoveProject(props.activeProject?.projectId ?? '')}
                  onOpenRecovery={props.onOpenRecovery}
                  onSaveSettings={props.onSaveSettings}
                />
              </>
            ) : (
              <section className="react-onboarding-entry" aria-labelledby="onboarding-entry-title">
                <header>
                  <h2 id="onboarding-entry-title">选择开始方式</h2>
                  <p>从一句灵感开始，或接着已有作品写。之后可以随时调整创作方式。</p>
                </header>
                <div className="react-onboarding-entry__grid">
                  {onboardingEntries.map((item) => (
                    <button
                      className="react-onboarding-entry__card"
                      data-onboarding-entry={item.id}
                      key={item.id}
                      type="button"
                      disabled={Boolean(props.pendingKey)}
                      onClick={() => {
                        setEntry(item.id);
                        setCreating(true);
                      }}
                    >
                      <span className="home-entry-symbol" aria-hidden="true">
                        <WorkbenchIcon
                          name={
                            item.id === 'quick'
                              ? 'write'
                              : item.id === 'complete'
                                ? 'plan'
                                : item.id === 'import'
                                  ? 'folder'
                                  : item.id === 'sample'
                                    ? 'book'
                                    : 'plus'
                          }
                        />
                      </span>
                      <strong>{item.title}</strong>
                      <span>{item.description}</span>
                      <WorkbenchIcon className="home-entry-arrow" name="arrow" />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        </details>
      </div>
      {props.activeProject && outputProjectId === props.activeProject.projectId
        ? createPortal(
            <HomeOutputDialog
              projectName={props.activeProject.name}
              metrics={metrics}
              onClose={() => {
                setOutputProjectId(null);
                window.requestAnimationFrame(() => outputTrigger.current?.focus());
              }}
              onOpenJournal={
                props.onOpenResource
                  ? () => {
                      setOutputProjectId(null);
                      props.onOpenResource?.('journal');
                    }
                  : null
              }
            />,
            document.body,
          )
        : null}
      {creating
        ? createPortal(
            <CreateProjectDialog
              disclosureMode={props.disclosureMode}
              entry={entry}
              pending={props.pendingKey === 'project.create'}
              providerAvailable={props.providerAvailable}
              onCancel={closeCreateDialog}
              onCreate={async (plan) => {
                const created = await props.onCreate(plan);
                if (created) closeCreateDialog();
              }}
              onEntryChange={setEntry}
            />,
            document.body,
          )
        : null}
    </section>
  );
}

function HomeOutputDialog({
  projectName,
  metrics,
  onClose,
  onOpenJournal,
}: {
  readonly projectName: string;
  readonly metrics: NonNullable<HomePageProps['referenceMetrics']>;
  readonly onClose: () => void;
  readonly onOpenJournal: (() => void) | null;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  const value = (count: number | null | undefined, unit: string): string =>
    count == null ? '未获取' : `${count} ${unit}`;
  return (
    <div className="react-dialog-backdrop" data-home-output-dialog>
      <section
        className="react-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="home-output-title"
        aria-describedby="home-output-description"
        onKeyDown={(event) => handleDialogKeyDown(event, dialogRef.current, onClose)}
      >
        <header>
          <h2 id="home-output-title">本周创作</h2>
          <p id="home-output-description">{projectName} · 按作品时区统计本周已记录的创作</p>
        </header>
        <dl>
          <div>
            <dt>手写净增</dt>
            <dd>{value(metrics.weeklyOutputs, '字')}</dd>
          </div>
          <div>
            <dt>AI 已采用</dt>
            <dd>{value(metrics.weeklyAcceptedCandidates, '份')}</dd>
          </div>
          <div>
            <dt>本周定稿</dt>
            <dd>{value(metrics.weeklyFinalizedChapters, '章')}</dd>
          </div>
        </dl>
        <p>删除计入手写净增；采用和定稿按当前保留记录计数。</p>
        <footer className="react-page-actions">
          {onOpenJournal ? (
            <button type="button" className="quiet-button" onClick={onOpenJournal}>
              查看创作日志
            </button>
          ) : null}
          <button
            type="button"
            ref={closeRef}
            data-home-output-close
            className="quiet-button"
            onClick={onClose}
          >
            关闭
          </button>
        </footer>
      </section>
    </div>
  );
}

interface ActiveProjectCardProps {
  readonly project: ProjectWorkspaceSummary;
  readonly continuation: ProjectContinuationSnapshot | null;
  readonly pending: boolean;
  readonly creativePath: CreativePath;
  readonly providerAvailable: boolean;
  readonly projectCapabilities: ProjectCapabilities;
  readonly onContinue: () => void;
  readonly onNavigate: (navigation: PrimaryNavigationId) => void;
  readonly onWritingAction?: (target: AuthorNavigationTarget) => void;
  readonly onClose: () => void;
  readonly onMove: () => void;
  readonly onOpenRecovery: () => void;
  readonly onSaveSettings: (update: AppSettingsUpdate) => Promise<boolean>;
}

function ActiveProjectCard({
  project,
  continuation,
  pending,
  creativePath,
  providerAvailable,
  projectCapabilities,
  onContinue,
  onNavigate,
  onWritingAction,
  onClose,
  onMove,
  onOpenRecovery,
  onSaveSettings,
}: ActiveProjectCardProps) {
  const readOnly = project.databaseMode === 'read-only';
  const intelligentActionAvailable =
    providerAvailable && Boolean(onWritingAction) && projectCapabilities.draftWritable;
  const primaryLabel =
    creativePath === 'ai-first' && intelligentActionAvailable
      ? '生成本章建议稿'
      : creativePath === 'hybrid'
        ? intelligentActionAvailable
          ? '规划本章并协作'
          : '先规划本章'
        : '继续写作';
  const runPrimaryAction = (): void => {
    if (creativePath === 'hybrid') {
      if (!intelligentActionAvailable) {
        onNavigate('planning');
        return;
      }
      onWritingAction?.({
        type: 'writing-action',
        projectId: project.projectId,
        generationMode: 'skeleton',
      });
      return;
    }
    if (creativePath === 'ai-first' && intelligentActionAvailable) {
      onWritingAction?.({
        type: 'writing-action',
        projectId: project.projectId,
        generationMode: 'chapter',
      });
      return;
    }
    onContinue();
  };
  const recommendations =
    creativePath === 'ai-first'
      ? (['canon', 'planning'] as const)
      : (['planning', 'canon'] as const);
  return (
    <article className="react-active-project" data-react-active-project>
      <div>
        <p className="eyebrow">当前作品</p>
        <h2>{project.name}</h2>
        <p title={project.workspacePath}>{project.workspacePath}</p>
        <span>{readOnly ? '只读保护' : '可以写作 · 本地保存'}</span>
        {continuation?.status === 'ready' ? (
          <p data-continuation-summary>上次写到：{continuation.chapterTitle}</p>
        ) : continuation?.status === 'stale' ? (
          <p data-continuation-stale>上次位置已变化，将打开首个可用章节。</p>
        ) : null}
      </div>
      {readOnly ? (
        <p className="react-readonly-notice" role="alert">
          作品以只读方式打开（{project.readOnlyReason ?? '兼容性保护'}
          ）。浏览与安全导出可用，写入和移动已禁用。
        </p>
      ) : null}
      <label className="react-inline-setting">
        <span>创作路径</span>
        <select
          aria-describedby="creative-path-note"
          disabled={pending}
          value={creativePath}
          onChange={(event) =>
            void onSaveSettings({ creativePath: event.target.value as CreativePath })
          }
        >
          <option value="autonomous">自主创作</option>
          <option value="hybrid">人机协作</option>
          <option disabled={!providerAvailable} value="ai-first">
            智能优先{providerAvailable ? '' : '（需先配置智能连接）'}
          </option>
        </select>
        <small id="creative-path-note">
          {creativePath === 'autonomous'
            ? '先继续正文，需要时再查看作品规划和人物设定。'
            : creativePath === 'hybrid'
              ? '先确定本章规划，再由你决定是否生成和采用建议稿。'
              : '先生成本章建议稿，再由你审阅、修改并决定是否采用。'}
        </small>
      </label>
      <div className="react-card-actions">
        <button
          className="primary-button"
          data-continue-writing={creativePath === 'autonomous' ? '' : undefined}
          data-creative-path-primary={creativePath}
          disabled={!projectCapabilities.draftReadable || pending}
          title={
            projectCapabilities.draftReadable
              ? undefined
              : '当前作品仅允许恢复与安全导出，正文暂不可读取。'
          }
          type="button"
          onClick={runPrimaryAction}
        >
          {primaryLabel}
        </button>
        {creativePath !== 'autonomous' ? (
          <button
            className="quiet-button"
            data-continue-writing
            disabled={!projectCapabilities.draftReadable || pending}
            type="button"
            onClick={onContinue}
          >
            继续写作
          </button>
        ) : null}
        {recommendations.map((navigation) => (
          <button
            className="quiet-button"
            data-creative-path-recommendation={navigation}
            disabled={
              navigation === 'planning'
                ? !projectCapabilities.structureReadable || pending
                : !projectCapabilities.canonReadable || pending
            }
            key={navigation}
            type="button"
            onClick={() => onNavigate(navigation)}
          >
            {navigation === 'planning' ? '作品规划' : '人物与设定'}
          </button>
        ))}
        <button
          className="quiet-button"
          disabled={
            (!projectCapabilities.restoreAvailable && !projectCapabilities.exportAvailable) ||
            pending
          }
          type="button"
          onClick={onOpenRecovery}
        >
          恢复中心
        </button>
        <button
          className="quiet-button"
          disabled={!projectCapabilities.moveAvailable || pending}
          type="button"
          onClick={onMove}
        >
          移动作品目录
        </button>
        <button className="quiet-button" disabled={pending} type="button" onClick={onClose}>
          关闭作品
        </button>
      </div>
    </article>
  );
}

interface CreateProjectDialogProps {
  readonly disclosureMode: AppDisclosureMode;
  readonly entry: OnboardingEntry;
  readonly pending: boolean;
  readonly providerAvailable: boolean;
  readonly onCancel: () => void;
  readonly onCreate: (plan: OnboardingProjectPlan) => Promise<void>;
  readonly onEntryChange: (entry: OnboardingEntry) => void;
}

function CreateProjectDialog({
  disclosureMode,
  entry,
  pending,
  providerAvailable,
  onCancel,
  onCreate,
  onEntryChange,
}: CreateProjectDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement>(null);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '').trim();
    const channel = String(data.get('channel') ?? '').trim() || '未指定';
    const initialStructure =
      entry === 'blank' ? 'blank' : String(data.get('initialStructure') ?? 'starter');
    if (!name || !channel || !['starter', 'blank'].includes(initialStructure)) {
      setError('请填写作品名称。');
      return;
    }
    const creativePath = String(data.get('creativePath') ?? 'autonomous') as CreativePath;
    if (creativePath === 'ai-first' && !providerAvailable) {
      setError('智能优先需要先配置智能连接；自主创作和人机协作可直接使用。');
      return;
    }
    setError(null);
    if (entry === 'sample') {
      void onCreate({
        project: {
          name,
          channel: '悬疑',
          initialStructure: 'starter',
          onboarding: {
            sample: 'fog-harbor',
            brief: null,
            protagonist: {
              name: '沈砚',
              identity: '雾港邮差',
              goal: '查明寄信人',
              boundary: '第一章尚未读信',
            },
            firstChapter: { title: '第一章 雾中来信', targetWordMin: null, targetWordMax: null },
            sceneGoals: ['送出最后一封信', '收下铜铃，天亮前不拆信'],
          },
        },
        creativePath: 'autonomous',
        destination: 'writing',
      });
      return;
    }
    const concept = field(data, 'concept');
    const readingPromise = field(data, 'readingPromise');
    const protagonistGoal = field(data, 'protagonistGoal');
    const coreConflict = field(data, 'coreConflict');
    const endingIntent = field(data, 'endingIntent');
    const required = lines(field(data, 'required'));
    const forbidden = lines(field(data, 'forbidden'));
    const protagonistName = field(data, 'protagonistName');
    const chapterTitle = field(data, 'chapterTitle');
    const sceneGoals = lines(field(data, 'sceneGoals')).slice(0, 20);
    const brief = [
      concept,
      readingPromise,
      protagonistGoal,
      coreConflict,
      endingIntent,
      ...required,
      ...forbidden,
    ].some(Boolean)
      ? {
          concept,
          readingPromise,
          protagonistGoal,
          coreConflict,
          endingIntent,
          required,
          forbidden,
        }
      : null;
    void onCreate({
      project: {
        name,
        channel,
        initialStructure: initialStructure as 'starter' | 'blank',
        onboarding:
          entry === 'blank'
            ? undefined
            : {
                brief,
                protagonist: protagonistName
                  ? {
                      name: protagonistName,
                      identity: field(data, 'protagonistIdentity'),
                      goal: protagonistGoal,
                      boundary: field(data, 'protagonistBoundary'),
                    }
                  : null,
                firstChapter: chapterTitle
                  ? {
                      title: chapterTitle,
                      targetWordMin: optionalNumber(data, 'targetWordMin'),
                      targetWordMax: optionalNumber(data, 'targetWordMax'),
                    }
                  : null,
                sceneGoals,
              },
      },
      creativePath,
      destination:
        entry === 'import' ? 'import-export' : entry === 'complete' ? 'planning' : 'writing',
    });
  };

  return (
    <div className="react-dialog-backdrop" data-create-project-dialog data-react-project-dialog>
      <section
        className="react-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-title"
        aria-describedby="create-description"
        onKeyDown={(event) => handleDialogKeyDown(event, dialogRef.current, onCancel)}
      >
        <header>
          <h2 id="create-title">{entryTitle(entry)}</h2>
          <p id="create-description">
            选择保存位置后，应用会一次完成作品创建和必要准备；取消不会留下半成品。
          </p>
        </header>
        <nav className="react-onboarding-tabs" aria-label="开始方式">
          {onboardingEntries.map((item) => (
            <button
              aria-current={entry === item.id ? 'step' : undefined}
              className="quiet-button"
              data-onboarding-dialog-entry={item.id}
              key={item.id}
              type="button"
              onClick={() => onEntryChange(item.id)}
            >
              {item.title}
            </button>
          ))}
        </nav>
        <form key={entry} onSubmit={submit}>
          <fieldset>
            <legend>{entry === 'complete' ? '1. 作品基础' : '作品基础'}</legend>
            <label>
              <span>作品名称</span>
              <input
                autoFocus
                defaultValue={entry === 'sample' ? '雾港来信（练习）' : ''}
                data-project-name
                maxLength={240}
                name="name"
                required
              />
            </label>
            {entry === 'sample' ? (
              <div data-sample-guide>
                <strong>本地练习 · 四章，两章有正文，两章留白</strong>
                <ol>
                  <li>打开第一章，悬停在“沈砚”上查看人物卡，再把第一章定稿。</li>
                  <li>全书查找“沈砚”，预览替换为“顾舟”。核对人物卡和定稿里的旧名。</li>
                  <li>在恢复中心找到替换前的恢复点，核对时间后恢复为新项目。</li>
                  <li>在导出预览中核对第一章。第二章仍是草稿，后两章为空。</li>
                </ol>
                <small>练习作品保存在新目录，可自行改名，无需智能连接。</small>
              </div>
            ) : null}
            {entry !== 'quick' && entry !== 'sample' ? (
              <>
                <label>
                  <span>创作频道（可跳过）</span>
                  <input
                    data-project-channel
                    defaultValue="未指定"
                    maxLength={120}
                    name="channel"
                  />
                </label>
                <label>
                  <span>初始结构</span>
                  <select
                    defaultValue={
                      entry === 'blank' || disclosureMode === 'professional' ? 'blank' : 'starter'
                    }
                    data-project-initial-structure
                    disabled={entry === 'blank'}
                    name="initialStructure"
                  >
                    <option value="starter">首卷、第一章与当前稿</option>
                    <option value="blank">空白作品</option>
                  </select>
                </label>
              </>
            ) : null}
          </fieldset>
          {entry === 'import' ? (
            <p className="react-dialog-note">
              创建安全作品目录后进入导入预览；只有确认预览才会写入稿件内容。
            </p>
          ) : null}
          {entry !== 'blank' && entry !== 'quick' && entry !== 'sample' ? (
            <>
              <fieldset>
                <legend>
                  {entry === 'complete' ? '2. 故事核心（均可跳过）' : '故事起点（可跳过）'}
                </legend>
                <label>
                  <span>这个故事大概讲什么？</span>
                  <textarea name="concept" maxLength={4000} />
                </label>
                <label>
                  <span>主角现在最想得到什么？</span>
                  <textarea name="protagonistGoal" maxLength={4000} />
                </label>
                {entry === 'complete' ? (
                  <>
                    <label>
                      <span>希望读者持续期待什么？</span>
                      <textarea name="readingPromise" maxLength={4000} />
                    </label>
                    <label>
                      <span>核心冲突</span>
                      <textarea name="coreConflict" maxLength={4000} />
                    </label>
                    <label>
                      <span>终局方向</span>
                      <textarea name="endingIntent" maxLength={4000} />
                    </label>
                    <label>
                      <span>必须兑现（每行一条）</span>
                      <textarea name="required" />
                    </label>
                    <label>
                      <span>禁止事项（每行一条）</span>
                      <textarea name="forbidden" />
                    </label>
                  </>
                ) : null}
              </fieldset>
              {entry === 'complete' ? (
                <fieldset>
                  <legend>3. 关键人物（可跳过）</legend>
                  <label>
                    <span>姓名</span>
                    <input name="protagonistName" maxLength={240} />
                  </label>
                  <label>
                    <span>身份</span>
                    <input name="protagonistIdentity" maxLength={500} />
                  </label>
                  <label>
                    <span>不能突破的边界</span>
                    <input name="protagonistBoundary" maxLength={500} />
                  </label>
                </fieldset>
              ) : null}
              <fieldset>
                <legend>{entry === 'complete' ? '4. 第一章（可跳过）' : '第一章（可跳过）'}</legend>
                <label>
                  <span>章节标题</span>
                  <input name="chapterTitle" maxLength={240} />
                </label>
                {entry === 'complete' ? (
                  <div className="react-inline-fields">
                    <label>
                      <span>最低字数</span>
                      <input min={0} max={1000000} name="targetWordMin" type="number" />
                    </label>
                    <label>
                      <span>最高字数</span>
                      <input min={0} max={1000000} name="targetWordMax" type="number" />
                    </label>
                  </div>
                ) : null}
                <label>
                  <span>想先发生什么？（每行一个场景）</span>
                  <textarea name="sceneGoals" />
                </label>
              </fieldset>
            </>
          ) : null}
          {entry === 'complete' ? (
            <fieldset>
              <legend>5. 创作方式</legend>
              <label>
                <span>默认推荐方式</span>
                <select defaultValue="autonomous" name="creativePath">
                  <option value="autonomous">自主创作</option>
                  <option value="hybrid">人机协作</option>
                  <option disabled={!providerAvailable} value="ai-first">
                    智能优先
                  </option>
                </select>
              </label>
              <small>
                {providerAvailable
                  ? '智能功能只在你明确触发后向已配置连接发送必要上下文。'
                  : '尚未配置智能连接；自主创作完整可用，智能优先暂不可选。'}
              </small>
            </fieldset>
          ) : null}
          {error ? <p className="react-field-error">{error}</p> : null}
          <footer>
            <button className="quiet-button" disabled={pending} type="button" onClick={onCancel}>
              取消
            </button>
            <button
              className="primary-button"
              data-confirm-create-project
              disabled={pending}
              type="submit"
            >
              {pending ? '正在创建…' : '选择位置并创建作品'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

const onboardingEntries: readonly {
  readonly id: OnboardingEntry;
  readonly title: string;
  readonly description: string;
}[] = [
  { id: 'quick', title: '快速开始', description: '自动创建第一卷和第一章，直接开始写。' },
  { id: 'complete', title: '完整流程', description: '按五步准备故事、人物与第一章。' },
  { id: 'import', title: '导入已有作品', description: '先建安全工作区，再进入受控导入预览。' },
  {
    id: 'sample',
    title: '体验示例',
    description: '用《雾港来信》练习人物回查、改名、恢复和交稿。',
  },
  { id: 'blank', title: '空白作品', description: '不预建卷章，自己搭建目录。' },
];

function entryTitle(entry: OnboardingEntry): string {
  return onboardingEntries.find((item) => item.id === entry)?.title ?? '新建本地作品';
}

function field(data: FormData, name: string): string {
  return String(data.get(name) ?? '').trim();
}

function lines(value: string): string[] {
  return value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 100);
}

function optionalNumber(data: FormData, name: string): number | null {
  const value = field(data, name);
  if (!value) return null;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 1_000_000 ? number : null;
}

function handleDialogKeyDown(
  event: KeyboardEvent<HTMLElement>,
  dialog: HTMLElement | null,
  onCancel: () => void,
): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    onCancel();
    return;
  }
  if (event.key !== 'Tab' || !dialog) return;
  const controls = [
    ...dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
    ),
  ].filter((control) => control.tabIndex >= 0);
  const first = controls[0];
  const last = controls.at(-1);
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
