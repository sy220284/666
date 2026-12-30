import type { RecentProject, TaskSnapshot } from '@worldforge/contracts';

import type { AppDisclosureMode } from './app-shell-model.js';

export type HomeHealthSeverity = 'data-risk' | 'high' | 'normal';
export type HomePromptIntent = 'recovery' | 'checks' | 'settings';
export type RecentProjectIntent = 'open' | 'relocate';

export interface HomeHealthSignal {
  readonly id: string;
  readonly severity: HomeHealthSeverity;
  readonly title: string;
  readonly message: string;
  readonly intent: HomePromptIntent;
}

export interface HomeContinuation {
  readonly projectId: string;
  readonly projectName: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
}

export interface HomeDashboardInput {
  readonly disclosureMode: AppDisclosureMode;
  readonly continuation: HomeContinuation | null;
  readonly recentProjects: readonly RecentProject[];
  readonly healthSignals: readonly HomeHealthSignal[];
  readonly activeTaskCount: number;
}

export interface HomePromptCard extends HomeHealthSignal {
  readonly priority: number;
}

export interface RecentProjectCard {
  readonly projectId: string;
  readonly displayName: string;
  readonly workspacePath: string;
  readonly lastOpenedAt: string;
  readonly missing: boolean;
  readonly primaryIntent: RecentProjectIntent;
}

export interface HomeDashboardModel {
  readonly disclosureMode: AppDisclosureMode;
  readonly continuation: HomeContinuation | null;
  readonly promptLimit: 1 | 2;
  readonly prompts: readonly HomePromptCard[];
  readonly recentProjects: readonly RecentProjectCard[];
  readonly activeTaskCount: number;
  readonly showDetailedTaskSummary: boolean;
  readonly showDetailedHealthSummary: boolean;
  readonly createProjectAvailable: true;
  readonly importProjectAvailable: true;
}

const HOME_HEALTH_PRIORITY: Readonly<Record<HomeHealthSeverity, number>> = {
  'data-risk': 0,
  high: 1,
  normal: 2,
};

export function createHomeDashboardModel(input: HomeDashboardInput): HomeDashboardModel {
  const promptLimit = input.disclosureMode === 'beginner' ? 1 : 2;
  const prompts = [...input.healthSignals]
    .sort((left, right) => {
      const priorityDifference =
        HOME_HEALTH_PRIORITY[left.severity] - HOME_HEALTH_PRIORITY[right.severity];
      if (priorityDifference !== 0) return priorityDifference;
      return left.id.localeCompare(right.id);
    })
    .slice(0, promptLimit)
    .map((signal) => ({
      ...signal,
      priority: HOME_HEALTH_PRIORITY[signal.severity],
    }));

  const recentProjects = [...input.recentProjects]
    .sort((left, right) => Date.parse(right.lastOpenedAt) - Date.parse(left.lastOpenedAt))
    .map((project) => ({
      projectId: project.projectId,
      displayName: project.displayName,
      workspacePath: project.workspacePath,
      lastOpenedAt: project.lastOpenedAt,
      missing: project.missingSince !== null,
      primaryIntent: project.missingSince === null ? 'open' : 'relocate',
    })) satisfies RecentProjectCard[];

  return {
    disclosureMode: input.disclosureMode,
    continuation: input.continuation,
    promptLimit,
    prompts,
    recentProjects,
    activeTaskCount: Math.max(0, Math.trunc(input.activeTaskCount)),
    showDetailedTaskSummary: input.disclosureMode === 'professional',
    showDetailedHealthSummary: input.disclosureMode === 'professional',
    createProjectAvailable: true,
    importProjectAvailable: true,
  };
}

export type HomeProjectCategory = 'novel' | 'script' | 'world' | 'setting';
export type HomeProjectFilter = 'all' | HomeProjectCategory;

export const HOME_PROJECT_FILTERS: readonly { id: HomeProjectFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'novel', label: '小说' },
  { id: 'script', label: '剧本' },
  { id: 'world', label: '世界观' },
  { id: 'setting', label: '设定集' },
];

/** Only author-saved categories are filters; a name, audience channel or cover is not a type. */
export function filterHomeProjects(
  projects: readonly RecentProjectCard[],
  filter: HomeProjectFilter,
  categories: Readonly<Record<string, HomeProjectCategory>> = {},
): readonly RecentProjectCard[] {
  return filter === 'all'
    ? projects
    : projects.filter((project) => categories[project.projectId] === filter);
}

export interface HomeReferenceOverview {
  readonly running: number;
  readonly pending: number | null;
  readonly weeklyOutputs: number | null;
}

/** Queue facts only. Weekly authored output and quality need separate authoritative summaries. */
export function createHomeReferenceOverview(
  tasks: readonly TaskSnapshot[] | undefined,
  fallbackActiveCount: number,
): HomeReferenceOverview {
  if (!tasks) {
    return {
      running: Math.max(0, Math.trunc(fallbackActiveCount)),
      pending: null,
      weeklyOutputs: null,
    };
  }
  const latest = new Map<string, TaskSnapshot>();
  for (const task of tasks) {
    const previous = latest.get(task.taskId);
    if (!previous || task.lastSequence >= previous.lastSequence) latest.set(task.taskId, task);
  }
  const snapshots = [...latest.values()];
  return {
    running: snapshots.filter((task) => task.status === 'running').length,
    pending: snapshots.filter((task) => task.status === 'queued' || task.status === 'failed')
      .length,
    weeklyOutputs: null,
  };
}

const CATEGORY_COVER: Readonly<Record<HomeProjectCategory, number>> = {
  novel: 1,
  world: 2,
  script: 3,
  setting: 3,
};

/** Author-selected categories choose decorative art; uncategorized projects retain a stable fallback. */
export function homeProjectCoverIndex(
  projectId: string,
  category?: HomeProjectCategory | null,
): number {
  if (category) return CATEGORY_COVER[category];
  let bucket = 0;
  for (const character of projectId) bucket = (bucket * 31 + character.charCodeAt(0)) % 3;
  return bucket + 1;
}

export function homeProjectCoverSource(
  projectId: string,
  category?: HomeProjectCategory | null,
): string {
  return `./assets/reference-cover-${homeProjectCoverIndex(projectId, category)}.webp`;
}
