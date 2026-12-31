import type { TaskSnapshot } from '@worldforge/contracts';

import type { PrimaryNavigationAvailability, PrimaryNavigationId } from './app-shell-model.js';
import type { RendererRouteId } from '../state/ui-state-boundary.js';

export const REFERENCE_DESTINATIONS = [
  'projects',
  'agents',
  'skills',
  'materials',
  'knowledge',
  'tasks',
  'workflow',
  'inspiration',
  'settings-management',
  'characters',
  'scenes',
  'plot',
  'style',
  'style-transfer',
  'evaluation',
] as const;

export type ReferenceDestination = (typeof REFERENCE_DESTINATIONS)[number];
export type ReferenceSidebarId =
  'home' | 'projects' | 'agents' | 'skills' | 'materials' | 'knowledge' | 'tasks' | 'settings';

export const REFERENCE_SIDEBAR = [
  { id: 'home', label: '工作台', icon: 'home' },
  { id: 'projects', label: '创作项目', icon: 'folder' },
  { id: 'agents', label: 'AI Agent', icon: 'agents' },
  { id: 'skills', label: '技能中心', icon: 'skills' },
  { id: 'materials', label: '素材库', icon: 'research' },
  { id: 'knowledge', label: '知识库', icon: 'canon' },
  { id: 'tasks', label: '任务队列', icon: 'tasks' },
  { id: 'settings', label: '设置', icon: 'settings' },
] as const;

const destinationRoutes: Readonly<Record<ReferenceDestination, RendererRouteId>> = {
  projects: 'projects',
  agents: 'agents',
  skills: 'skills',
  materials: 'materials',
  knowledge: 'knowledge',
  tasks: 'tasks',
  workflow: 'workflow',
  inspiration: 'knowledge',
  'settings-management': 'knowledge',
  characters: 'knowledge',
  scenes: 'knowledge',
  plot: 'knowledge',
  style: 'knowledge',
  'style-transfer': 'knowledge',
  evaluation: 'knowledge',
};

const focusedCapabilities: Partial<Record<ReferenceDestination, PrimaryNavigationId>> = {
  inspiration: 'planning',
  'settings-management': 'canon',
  characters: 'canon',
  scenes: 'planning',
  plot: 'planning',
  style: 'settings',
  'style-transfer': 'writing',
  evaluation: 'checks',
};

export function isReferenceDestination(value: unknown): value is ReferenceDestination {
  return typeof value === 'string' && (REFERENCE_DESTINATIONS as readonly string[]).includes(value);
}

export function referenceSidebarIdForRoute(route: RendererRouteId): ReferenceSidebarId {
  if (route === 'home' || route === 'project') return 'home';
  if (route === 'settings') return 'settings';
  if (route === 'agents' || route === 'skills' || route === 'tasks') return route;
  if (route === 'materials' || route === 'research') return 'materials';
  if (route === 'knowledge' || route === 'canon') return 'knowledge';
  return 'projects';
}

export function resolveReferenceDestination(
  destination: ReferenceDestination,
  context: {
    readonly activeProjectId: string | null;
    readonly availability: Partial<PrimaryNavigationAvailability>;
  },
):
  | { readonly accepted: true; readonly route: RendererRouteId }
  | { readonly accepted: false; readonly reason: string } {
  const capability = focusedCapabilities[destination];
  if (capability && !context.activeProjectId) {
    return { accepted: false, reason: '请先打开作品。' };
  }
  if (capability && context.availability[capability] === false) {
    return { accepted: false, reason: '当前作品暂不可打开此功能，请先恢复作品连接。' };
  }
  return { accepted: true, route: destinationRoutes[destination] };
}

export function referenceTaskSummary(tasks: readonly TaskSnapshot[]) {
  const active = tasks.filter(
    (task) => task.status === 'running' || task.status === 'queued',
  ).length;
  const failed = tasks.filter((task) => task.status === 'failed').length;
  return {
    active,
    failed,
    needsAttention: active > 0 || failed > 0,
    label: `任务队列，${active} 项进行中${failed > 0 ? `，${failed} 项未完成` : ''}`,
  };
}
