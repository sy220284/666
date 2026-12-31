import { useEffect, useRef, useState } from 'react';
import type {
  ProjectCategory,
  ProjectWorkspaceSummary,
  RecentProject,
} from '@worldforge/contracts';

import { WorkbenchIcon } from '../../components/workbench-icon.js';
import type { ProjectCapabilities } from '../../runtime/capability-matrix.js';
import {
  REFERENCE_PROJECT_CATEGORIES,
  buildReferenceProjects,
  filterReferenceProjects,
  type ReferenceProjectCard,
  type ReferenceProjectPreference,
} from './reference-projects-model.js';

export interface ReferenceProjectsPageProps {
  readonly activeProject: ProjectWorkspaceSummary | null;
  readonly recentProjects: readonly RecentProject[];
  readonly projectPreferences: readonly ReferenceProjectPreference[];
  readonly projectCapabilities: ProjectCapabilities;
  readonly pendingKey: string | null;
  readonly message: string | null;
  readonly onNewProject: () => void;
  readonly onOpenSelected: (recover: boolean) => void;
  readonly onContinue: () => void;
  readonly onOpenVersions: () => void;
  readonly onOpenCandidates: () => void;
  readonly onOpenRecent: (projectId: string) => void;
  readonly onRelocateRecent: (projectId: string) => void;
  readonly onRemoveRecent: (projectId: string) => void;
  readonly onCloseProject: (projectId: string) => void;
  readonly onMoveProject: (projectId: string) => void;
  readonly onOpenRecovery: () => void;
  readonly onSetProjectCategory: (
    projectId: string,
    category: ProjectCategory | null,
  ) => Promise<boolean>;
}

export function ReferenceProjectsPage(props: ReferenceProjectsPageProps) {
  const [category, setCategory] = useState<ProjectCategory | 'all'>('all');
  const [query, setQuery] = useState('');
  const [savingCategory, setSavingCategory] = useState<string | null>(null);
  const [categoryMessage, setCategoryMessage] = useState<string | null>(null);
  const request = useRef(0);
  const saving = useRef(false);
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );
  const projects = buildReferenceProjects(
    props.activeProject,
    props.recentProjects,
    props.projectPreferences,
  );
  const visible = filterReferenceProjects(projects, category, query);
  const pending = Boolean(props.pendingKey) || savingCategory !== null;
  const sessionOpen = Boolean(props.activeProject);

  const saveCategory = async (
    projectId: string,
    selected: ProjectCategory | null,
  ): Promise<void> => {
    if (props.pendingKey || saving.current) return;
    saving.current = true;
    const token = ++request.current;
    setSavingCategory(projectId);
    setCategoryMessage(null);
    try {
      const saved = await props.onSetProjectCategory(projectId, selected);
      if (token === request.current)
        setCategoryMessage(saved ? '分类已保存' : '分类未保存，请重试。');
    } catch {
      if (token === request.current) setCategoryMessage('分类未保存，请重试。');
    } finally {
      if (token === request.current) {
        setSavingCategory(null);
        saving.current = false;
      }
    }
  };

  return (
    <section
      className="reference-projects"
      data-reference-projects
      aria-labelledby="reference-projects-title"
    >
      <header className="reference-projects__heading" data-study-banner>
        <div>
          <span className="reference-projects__eyebrow">WorldForge</span>
          <h1 id="reference-projects-title">
            <WorkbenchIcon name="folder" />
            创作项目
          </h1>
          <p>按分类整理作品，回到上次写作的地方。</p>
        </div>
      </header>
      <div className="reference-projects__toolbar">
        <nav className="reference-projects__filters" aria-label="作品分类">
          {[{ id: 'all', label: '全部' }, ...REFERENCE_PROJECT_CATEGORIES].map((item) => (
            <button
              className="quiet-button"
              type="button"
              key={item.id}
              aria-pressed={category === item.id}
              data-project-category={item.id}
              onClick={() => setCategory(item.id as ProjectCategory | 'all')}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <label className="reference-projects__search">
          <WorkbenchIcon name="search" />
          <input
            aria-label="搜索作品"
            type="search"
            placeholder="搜索作品"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="reference-projects__heading-actions">
          <button
            className="quiet-button"
            type="button"
            disabled={pending || sessionOpen}
            title={sessionOpen ? '请先关闭当前作品' : undefined}
            onClick={() => props.onOpenSelected(false)}
          >
            <WorkbenchIcon name="folder" />
            打开作品
          </button>
          <button
            className="primary-button"
            type="button"
            disabled={pending || sessionOpen}
            title={sessionOpen ? '请先关闭当前作品' : undefined}
            onClick={props.onNewProject}
          >
            <WorkbenchIcon name="plus" />
            新建创作
          </button>
        </div>
      </div>
      {props.message || categoryMessage ? (
        <p className="reference-projects__message" role="status" aria-live="polite">
          {categoryMessage ?? props.message}
        </p>
      ) : null}
      <div className="reference-projects__summary">
        <span aria-live="polite">{visible.length} 部作品</span>
        {props.activeProject ? (
          <nav
            className="reference-projects__heading-actions"
            aria-label="当前作品操作"
            data-project-workspace
          >
            <span>《{props.activeProject.name}》</span>
            <button
              className="primary-button"
              type="button"
              disabled={
                pending ||
                (!props.projectCapabilities.projectReadable &&
                  !props.projectCapabilities.restoreAvailable)
              }
              onClick={
                props.projectCapabilities.projectReadable ? props.onContinue : props.onOpenRecovery
              }
            >
              <WorkbenchIcon name="write" />
              {!props.projectCapabilities.projectReadable
                ? '恢复作品'
                : props.activeProject.databaseMode === 'read-only'
                  ? '查看正文'
                  : '继续写作'}
            </button>
            <button
              className="quiet-button"
              type="button"
              disabled={pending || !props.projectCapabilities.projectReadable}
              onClick={props.onOpenVersions}
            >
              历史版本
            </button>
            <button
              className="quiet-button"
              type="button"
              disabled={pending || !props.projectCapabilities.projectReadable}
              onClick={props.onOpenCandidates}
            >
              建议稿
            </button>
          </nav>
        ) : null}
      </div>
      {visible.length > 0 ? (
        <div className="reference-projects__grid">
          {visible.map((project) => (
            <ProjectCard
              key={project.projectId}
              project={project}
              pending={pending}
              openingBlocked={sessionOpen && !project.active}
              canContinue={props.projectCapabilities.projectReadable}
              canMove={props.projectCapabilities.moveAvailable}
              canRecover={props.projectCapabilities.restoreAvailable}
              saving={savingCategory === project.projectId}
              onContinue={props.onContinue}
              onOpen={props.onOpenRecent}
              onRelocate={props.onRelocateRecent}
              onRemove={props.onRemoveRecent}
              onClose={props.onCloseProject}
              onMove={props.onMoveProject}
              onRecover={props.onOpenRecovery}
              onSetCategory={(value) => void saveCategory(project.projectId, value)}
            />
          ))}
        </div>
      ) : (
        <div className="reference-projects__empty" data-projects-empty>
          <WorkbenchIcon name="book" />
          <h2>
            {query
              ? '没有找到这部作品'
              : category === 'all'
                ? '从一个故事开始'
                : `还没有${REFERENCE_PROJECT_CATEGORIES.find((item) => item.id === category)?.label ?? ''}项目`}
          </h2>
          {query || category !== 'all' ? (
            <button
              className="quiet-button"
              type="button"
              onClick={() => {
                setCategory('all');
                setQuery('');
              }}
            >
              查看全部作品
            </button>
          ) : (
            <button
              className="primary-button"
              type="button"
              disabled={pending || sessionOpen}
              onClick={props.onNewProject}
            >
              新建创作
            </button>
          )}
        </div>
      )}
      <footer className="reference-projects__footer">
        <button
          className="quiet-button"
          type="button"
          disabled={pending || sessionOpen}
          title={sessionOpen ? '请先关闭当前作品' : undefined}
          onClick={() => props.onOpenSelected(true)}
        >
          <WorkbenchIcon name="history" />
          恢复受损作品
        </button>
      </footer>
    </section>
  );
}

function ProjectCard(props: {
  readonly project: ReferenceProjectCard;
  readonly pending: boolean;
  readonly openingBlocked: boolean;
  readonly canContinue: boolean;
  readonly canMove: boolean;
  readonly canRecover: boolean;
  readonly saving: boolean;
  readonly onContinue: () => void;
  readonly onOpen: (id: string) => void;
  readonly onRelocate: (id: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onClose: (id: string) => void;
  readonly onMove: (id: string) => void;
  readonly onRecover: () => void;
  readonly onSetCategory: (category: ProjectCategory | null) => void;
}) {
  const project = props.project;
  const needsRecovery = project.active && !props.canContinue;
  const blocked = props.pending || props.openingBlocked || (needsRecovery && !props.canRecover);
  const label = project.active
    ? needsRecovery
      ? '恢复作品'
      : project.readOnly
        ? '查看作品'
        : '继续写作'
    : project.missing
      ? '重新定位'
      : '打开作品';
  return (
    <article
      className="reference-project-card"
      data-reference-project-card
      data-project-id={project.projectId}
      data-active={project.active}
      data-missing={project.missing}
    >
      <button
        className="reference-project-card__cover"
        type="button"
        disabled={project.missing ? props.pending : blocked}
        title={props.openingBlocked ? '请先关闭当前作品' : project.name}
        onClick={() =>
          project.missing
            ? props.onRelocate(project.projectId)
            : project.active
              ? needsRecovery
                ? props.onRecover()
                : props.onContinue()
              : props.onOpen(project.projectId)
        }
        aria-label={`${label}：${project.name}`}
      >
        <img src={`./assets/reference-cover-${project.cover}.webp`} alt="" />
        <span className="reference-project-card__caption">
          <strong>{project.name}</strong>
          <span>
            {REFERENCE_PROJECT_CATEGORIES.find((item) => item.id === project.category)?.label ??
              '未分类'}
          </span>
        </span>
        <span className="reference-project-card__status">
          {project.status}
          <span className="study-project-action">
            {label}
            <WorkbenchIcon name="arrow" />
          </span>
        </span>
      </button>
      <div className="reference-project-card__body">
        <div className="reference-project-card__meta">
          <time dateTime={project.lastOpenedAt ?? undefined}>
            {project.lastOpenedAt
              ? `最近打开 ${new Date(project.lastOpenedAt).toLocaleDateString('zh-CN')}`
              : '当前作品'}
          </time>
          <label>
            <span className="sr-only">《{project.name}》分类</span>
            <select
              aria-label={`《${project.name}》分类`}
              value={project.category ?? ''}
              disabled={props.pending}
              onChange={(event) =>
                props.onSetCategory((event.target.value || null) as ProjectCategory | null)
              }
            >
              <option value="">未分类</option>
              {REFERENCE_PROJECT_CATEGORIES.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {props.saving ? <span role="status">正在保存分类…</span> : null}
        <details className="reference-project-card__details">
          <summary>管理作品</summary>
          <p className="reference-project-card__path">{project.workspacePath}</p>
          <div className="reference-project-card__actions">
            {project.active ? (
              <>
                <button
                  className="quiet-button"
                  type="button"
                  disabled={props.pending || !props.canMove}
                  title={!props.canMove ? '当前作品无法移动' : undefined}
                  onClick={() => props.onMove(project.projectId)}
                >
                  移动作品
                </button>
                <button
                  className="quiet-button"
                  type="button"
                  disabled={props.pending}
                  onClick={() => props.onClose(project.projectId)}
                >
                  关闭作品
                </button>
              </>
            ) : (
              <>
                <button
                  className="quiet-button"
                  type="button"
                  disabled={props.pending}
                  onClick={() => props.onRelocate(project.projectId)}
                >
                  重新定位
                </button>
                <button
                  className="quiet-button"
                  type="button"
                  disabled={props.pending}
                  title="仅移除列表记录，不删除作品文件"
                  onClick={() => props.onRemove(project.projectId)}
                >
                  移除记录
                </button>
              </>
            )}
          </div>
        </details>
      </div>
    </article>
  );
}
