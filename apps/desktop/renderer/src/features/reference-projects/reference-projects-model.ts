import type {
  ProjectCategory,
  ProjectPreference,
  ProjectWorkspaceSummary,
  RecentProject,
} from '@worldforge/contracts';

import { homeProjectCoverIndex } from '../../shell/home-dashboard-model.js';

export const REFERENCE_PROJECT_CATEGORIES = [
  { id: 'novel', label: '小说' },
  { id: 'script', label: '剧本' },
  { id: 'world', label: '世界观' },
  { id: 'setting', label: '设定集' },
] as const satisfies readonly { readonly id: ProjectCategory; readonly label: string }[];

export type ReferenceProjectPreference = Readonly<
  Pick<ProjectPreference, 'projectId' | 'category'>
>;

export interface ReferenceProjectCard {
  readonly projectId: string;
  readonly name: string;
  readonly workspacePath: string;
  readonly category: ProjectCategory | null;
  readonly active: boolean;
  readonly missing: boolean;
  readonly readOnly: boolean;
  readonly lastOpenedAt: string | null;
  readonly status: '打开中' | '只读' | '路径丢失' | '最近打开';
  readonly cover: number;
}

/** 分类来自作者保存的偏好，题材、名称与列表位置都不作为类别依据。 */
export function buildReferenceProjects(
  activeProject: ProjectWorkspaceSummary | null,
  recentProjects: readonly RecentProject[],
  preferences: readonly ReferenceProjectPreference[],
): readonly ReferenceProjectCard[] {
  const categories = new Map(preferences.map((item) => [item.projectId, item.category ?? null]));
  const rows = recentProjects.map((project): ReferenceProjectCard => {
    const active = project.projectId === activeProject?.projectId;
    const missing = !active && project.missingSince !== null;
    const readOnly = active && activeProject?.databaseMode === 'read-only';
    return {
      projectId: project.projectId,
      name: active ? activeProject.name : project.displayName,
      workspacePath: active ? activeProject.workspacePath : project.workspacePath,
      category: categories.get(project.projectId) ?? null,
      active,
      missing,
      readOnly,
      lastOpenedAt: project.lastOpenedAt,
      status: active ? (readOnly ? '只读' : '打开中') : missing ? '路径丢失' : '最近打开',
      cover: homeProjectCoverIndex(project.projectId, categories.get(project.projectId)),
    };
  });
  if (activeProject && !rows.some((row) => row.projectId === activeProject.projectId)) {
    rows.push({
      projectId: activeProject.projectId,
      name: activeProject.name,
      workspacePath: activeProject.workspacePath,
      category: categories.get(activeProject.projectId) ?? null,
      active: true,
      missing: false,
      readOnly: activeProject.databaseMode === 'read-only',
      lastOpenedAt: null,
      status: activeProject.databaseMode === 'read-only' ? '只读' : '打开中',
      cover: homeProjectCoverIndex(
        activeProject.projectId,
        categories.get(activeProject.projectId),
      ),
    });
  }
  return rows.sort((left, right) => {
    if (left.active !== right.active) return left.active ? -1 : 1;
    return (
      Date.parse(right.lastOpenedAt ?? '1970-01-01') -
        Date.parse(left.lastOpenedAt ?? '1970-01-01') ||
      left.projectId.localeCompare(right.projectId)
    );
  });
}

export function filterReferenceProjects(
  projects: readonly ReferenceProjectCard[],
  category: ProjectCategory | 'all',
  query: string,
): readonly ReferenceProjectCard[] {
  const search = query.trim().toLocaleLowerCase('zh-CN');
  return projects.filter(
    (project) =>
      (category === 'all' || project.category === category) &&
      (!search ||
        `${project.name}\n${project.workspacePath}`.toLocaleLowerCase('zh-CN').includes(search)),
  );
}
