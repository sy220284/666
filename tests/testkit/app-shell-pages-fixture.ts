import { vi } from 'vitest';
import {
  AppSettingsSchema,
  DEFAULT_APP_SETTINGS,
  DEFAULT_APPEARANCE_PREFERENCES,
  type CoreStatus,
  type ProjectWorkspaceSummary,
} from '@worldforge/contracts';

import {
  AppShellPages,
  type AppShellPagesProps,
} from '../../apps/desktop/renderer/src/app/app-shell-pages.js';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { resolveAiReadiness } from '../../apps/desktop/renderer/src/runtime/ai-readiness.js';
import { deriveCapabilityMatrix } from '../../apps/desktop/renderer/src/runtime/capability-matrix.js';
import { createInitialRendererUiState } from '../../apps/desktop/renderer/src/state/ui-state-boundary.js';
import { strictTestDouble } from './strict-test-doubles.js';
import { installRendererHookDispatcher } from './renderer-hook-dispatcher.js';

export function createShellProjectFixture(
  overrides: Partial<ProjectWorkspaceSummary> = {},
): ProjectWorkspaceSummary {
  return {
    projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: '覆盖测试作品',
    channel: '悬疑',
    workspacePath: '/works/shell-fixture',
    schemaVersion: 1,
    databaseMode: 'read-write',
    compatibility: 'current',
    readOnlyReason: null,
    createdAt: '2026-08-12T08:00:00.000Z',
    ...overrides,
  };
}

/** Shared shell computations receive valid contracts, even when a test only inspects one route. */
export function createAppShellPagesFixture(
  overrides: Partial<AppShellPagesProps> = {},
): AppShellPagesProps {
  const activeProject = overrides.activeProject ?? null;
  const providers = overrides.providers ?? [];
  const coreStatus: CoreStatus | null =
    overrides.coreStatus === undefined
      ? {
          status: 'healthy',
          pid: 12345,
          restartCount: 0,
          lastErrorCode: null,
          diagnosticId: null,
        }
      : overrides.coreStatus;
  return {
    bridge: strictTestDouble<RendererBridgeAdapter>('AppShellPages.bridge', {}),
    route: 'home',
    referenceDestination: null,
    activeProject,
    continuation: null,
    recentProjects: [],
    tasks: [],
    healthSignals: [],
    capabilities: deriveCapabilityMatrix({
      hydrated: true,
      coreStatus,
      project: activeProject,
      providerCount: providers.length,
      verifiedProviderCount: 0,
    }),
    disclosureMode: 'beginner',
    aiReadiness: resolveAiReadiness(providers, new Set()),
    providers,
    settings: AppSettingsSchema.parse(DEFAULT_APP_SETTINGS),
    appearance: { ...DEFAULT_APPEARANCE_PREFERENCES },
    coreStatus,
    message: null,
    onboardingRequest: 0,
    pendingKey: null,
    canonSection: 'entities',
    dataToolsSection: 'recovery',
    writingPanel: 'editor',
    selection: createInitialRendererUiState().selection,
    navigationQuery: null,
    navigationGenerationMode: null,
    onCreateFromOnboarding: vi.fn(async () => true),
    onCloseProject: vi.fn(async () => undefined),
    onMoveProject: vi.fn(async () => undefined),
    onOpenRecent: vi.fn(async () => undefined),
    onOpenSelected: vi.fn(async () => undefined),
    onRelocateRecent: vi.fn(async () => undefined),
    onRemoveRecent: vi.fn(async () => undefined),
    onNavigate: vi.fn(),
    onReferenceNavigate: vi.fn(),
    onNavigateToAuthorTarget: vi.fn(),
    onTransitionToRoute: vi.fn(async () => true),
    onCloseSettings: vi.fn(),
    onReturnToAuthorSource: vi.fn(async () => undefined),
    onSaveSettings: vi.fn(async () => true),
    onResetSettings: vi.fn(async () => undefined),
    onSaveAppearance: vi.fn(async () => true),
    onRestartCore: vi.fn(async () => undefined),
    onProvidersChanged: vi.fn(),
    onProviderConnectionVerified: vi.fn(),
    onProviderInvalidated: vi.fn(),
    onOpenOnboarding: vi.fn(),
    onCanonSectionChange: vi.fn(),
    onDataToolsSectionChange: vi.fn(),
    onProjectRestored: vi.fn(async () => undefined),
    onWritingStatus: vi.fn(),
    ...overrides,
  };
}

/** Shallow route inspection; page effects are covered by the separate interaction tests. */
export function renderAppShellPagesFixture(props: AppShellPagesProps) {
  const restore = installRendererHookDispatcher({ states: [], index: 0, effects: [] });
  try {
    return AppShellPages(props);
  } finally {
    restore();
  }
}
