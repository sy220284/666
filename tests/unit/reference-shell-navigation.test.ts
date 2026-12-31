import { describe, expect, it } from 'vitest';
import type { TaskSnapshot } from '@worldforge/contracts';

import {
  REFERENCE_DESTINATIONS,
  REFERENCE_SIDEBAR,
  isReferenceDestination,
  referenceSidebarIdForRoute,
  referenceTaskSummary,
  resolveReferenceDestination,
} from '../../apps/desktop/renderer/src/shell/reference-navigation.js';
import {
  COMMAND_CATALOG,
  filterCommandCatalog,
} from '../../apps/desktop/renderer/src/features/command-palette/command-catalog.js';
import { restoreAppShellRoute } from '../../apps/desktop/renderer/src/shell/app-shell-model.js';
import {
  RENDERER_ROUTE_IDS,
  assertTemporaryUiState,
  createInitialRendererUiState,
  reduceRendererUiState,
} from '../../apps/desktop/renderer/src/state/ui-state-boundary.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const available = {
  home: true,
  planning: true,
  writing: true,
  canon: true,
  checks: true,
  settings: true,
};

describe('reference workstation navigation', () => {
  it('matches the eight reference sidebar names and order without duplicate entries', () => {
    expect(REFERENCE_SIDEBAR.map((item) => item.label)).toEqual([
      '工作台',
      '创作项目',
      'AI Agent',
      '技能中心',
      '素材库',
      '知识库',
      '任务队列',
      '设置',
    ]);
    expect(new Set(REFERENCE_SIDEBAR.map((item) => item.id)).size).toBe(8);
  });

  it.each(RENDERER_ROUTE_IDS)(
    'has exactly one active sidebar entry for %s, including deep routes',
    (route) => {
      const current = referenceSidebarIdForRoute(route);
      expect(REFERENCE_SIDEBAR.filter((item) => item.id === current)).toHaveLength(1);
    },
  );

  it('keeps materials and knowledge separate from projects without duplicate highlight', () => {
    expect(referenceSidebarIdForRoute('research')).toBe('materials');
    expect(referenceSidebarIdForRoute('canon')).toBe('knowledge');
    for (const route of [
      'planning',
      'writing',
      'versions',
      'checks',
      'recovery',
      'journal',
    ] as const)
      expect(referenceSidebarIdForRoute(route)).toBe('projects');
  });

  it('has registered, project-independent commands for each new hub and workflow', () => {
    const commands = filterCommandCatalog('', false, available);
    for (const route of [
      'projects',
      'agents',
      'skills',
      'materials',
      'knowledge',
      'tasks',
      'workflow',
    ] as const) {
      expect(commands.find((entry) => entry.id === `route.${route}`)).toMatchObject({
        kind: 'route',
        route,
        requiresProject: false,
      });
      expect(
        restoreAppShellRoute(route, { activeProjectId: null, disclosureMode: 'beginner' }),
      ).toBe(route);
    }
    expect(new Set(COMMAND_CATALOG.map((entry) => entry.id)).size).toBe(COMMAND_CATALOG.length);
    for (const id of [
      'navigation.planning',
      'navigation.writing',
      'navigation.canon',
      'navigation.checks',
      'route.journal',
      'route.recovery',
    ])
      expect(COMMAND_CATALOG.find((entry) => entry.id === id)).toBeDefined();
  });

  it.each(REFERENCE_DESTINATIONS)(
    'validates and resolves reference destination %s',
    (destination) => {
      expect(isReferenceDestination(destination)).toBe(true);
      const result = resolveReferenceDestination(destination, {
        activeProjectId: 'project-a',
        availability: available,
      });
      expect(result.accepted).toBe(true);
      if (!result.accepted) return;
      const state = reduceRendererUiState(createInitialRendererUiState(), {
        type: 'apply-navigation',
        route: result.route,
        selection: {},
        filters: { 'navigation.referenceDestination': destination },
        returnLocation: null,
      });
      expect(() => assertTemporaryUiState(state)).not.toThrow();
      expect(state.filters['navigation.referenceDestination']).toBe(destination);
    },
  );

  it('requires a readable project for focused feature entries but allows hub empty states', () => {
    for (const destination of [
      'inspiration',
      'settings-management',
      'characters',
      'scenes',
      'plot',
      'style',
      'style-transfer',
      'evaluation',
    ] as const) {
      expect(
        resolveReferenceDestination(destination, {
          activeProjectId: null,
          availability: available,
        }),
      ).toEqual({ accepted: false, reason: '请先打开作品。' });
    }
    for (const destination of [
      'projects',
      'agents',
      'skills',
      'materials',
      'knowledge',
      'tasks',
      'workflow',
    ] as const)
      expect(
        resolveReferenceDestination(destination, { activeProjectId: null, availability: available })
          .accepted,
      ).toBe(true);
    expect(
      resolveReferenceDestination('characters', {
        activeProjectId: 'project-a',
        availability: { canon: false },
      }).accepted,
    ).toBe(false);
    expect(
      resolveReferenceDestination('style-transfer', {
        activeProjectId: 'project-a',
        availability: { writing: false },
      }).accepted,
    ).toBe(false);
    expect(isReferenceDestination('account')).toBe(false);
    expect(isReferenceDestination(null)).toBe(false);
  });

  it('uses actual task state for the bell and never invents unread notifications', () => {
    expect(referenceTaskSummary([])).toEqual({
      active: 0,
      failed: 0,
      needsAttention: false,
      label: '任务队列，0 项进行中',
    });
    const snapshots = ['running', 'queued', 'succeeded', 'cancelled', 'failed'].map((status) =>
      contractInput<TaskSnapshot>({ status }),
    );
    expect(referenceTaskSummary(snapshots)).toEqual({
      active: 2,
      failed: 1,
      needsAttention: true,
      label: '任务队列，2 项进行中，1 项未完成',
    });
    expect(referenceTaskSummary(snapshots.slice(2, 4)).needsAttention).toBe(false);
  });
});
