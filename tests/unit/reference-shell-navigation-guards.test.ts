import { createRequire } from 'node:module';

import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createInitialRendererUiState,
  type RendererUiState,
} from '../../apps/desktop/renderer/src/state/ui-state-boundary.js';
import type { ReferenceDestination } from '../../apps/desktop/renderer/src/shell/reference-navigation.js';

const controls = vi.hoisted(() => ({
  state: {} as RendererUiState,
  dispatch: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../apps/desktop/renderer/src/state/ui-store.js', () => ({
  useRendererUiStore: (
    selector: (state: RendererUiState & { dispatch: typeof controls.dispatch }) => unknown,
  ) => selector({ ...controls.state, dispatch: controls.dispatch }),
}));
vi.mock('../../apps/desktop/renderer/src/runtime/unsaved-changes.js', () => ({
  confirmRegisteredUnsavedChanges: controls.confirm,
}));

import { useAppShellNavigation } from '../../apps/desktop/renderer/src/app/use-app-shell-navigation.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
interface TestRenderer {
  unmount(): void;
}
const { create, act } = rendererRequire('react-test-renderer') as {
  readonly create: (element: ReactElement) => TestRenderer;
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
};
type Navigation = ReturnType<typeof useAppShellNavigation>;
const availability = {
  home: true,
  planning: true,
  writing: true,
  canon: true,
  checks: true,
  settings: true,
};
const mounted: TestRenderer[] = [];
const flushWriting = vi.fn().mockResolvedValue(true);
const setMessage = vi.fn();
const setCanonEntities = vi.fn();

async function renderNavigation(activeProjectId: string | null = 'project-a') {
  let current: Navigation | null = null;
  function Harness() {
    current = useAppShellNavigation({
      activeProjectId,
      disclosureMode: 'professional',
      availability,
      flushWriting,
      refreshWorkspace: vi.fn().mockResolvedValue(undefined),
      setCanonEntities,
      setFailure: vi.fn(),
      setMessage,
    });
    return null;
  }
  await act(async () => {
    mounted.push(create(createElement(Harness)));
  });
  return (): Navigation => {
    if (!current) throw new Error('REFERENCE_NAVIGATION_NOT_EXPOSED');
    return current;
  };
}

beforeEach(() => {
  controls.state = createInitialRendererUiState();
  controls.dispatch.mockClear();
  controls.confirm.mockReset().mockResolvedValue(true);
  flushWriting.mockReset().mockResolvedValue(true);
  setMessage.mockClear();
  setCanonEntities.mockClear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

afterEach(async () => {
  await act(async () => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
  vi.unstubAllGlobals();
});

describe('reference navigation uses existing data-protection boundaries', () => {
  it('opens the entity section for a linked character from the materials page', async () => {
    controls.state = { ...controls.state, route: 'research' };
    vi.stubGlobal('document', { activeElement: null });
    vi.stubGlobal('HTMLElement', class {});
    const navigation = await renderNavigation();
    await act(async () =>
      navigation().navigateToAuthorTarget({
        type: 'research-link-target',
        projectId: 'project-a',
        targetType: 'entity',
        targetId: 'character-a',
      }),
    );
    expect(setCanonEntities).toHaveBeenCalledOnce();
    expect(controls.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'apply-navigation',
        route: 'canon',
        selection: expect.objectContaining({ entityId: 'character-a' }),
      }),
    );
  });
  it('blocks a switch between two knowledge subpages when the author keeps unsaved work', async () => {
    controls.state = {
      ...controls.state,
      route: 'knowledge',
      filters: { 'navigation.referenceDestination': 'characters' },
    };
    controls.confirm.mockResolvedValue(false);
    const navigation = await renderNavigation();
    await act(async () => navigation().navigateReference('style'));
    expect(controls.confirm).toHaveBeenCalledWith('离开当前页面');
    expect(controls.dispatch).not.toHaveBeenCalled();
    expect(setMessage).toHaveBeenCalledWith('已保留当前页面的未保存修改。');
  });

  it('switches knowledge subpages in a single state transition when the author agrees', async () => {
    controls.state = {
      ...controls.state,
      route: 'knowledge',
      filters: { 'navigation.referenceDestination': 'characters' },
    };
    const navigation = await renderNavigation();
    await act(async () => navigation().navigateReference('scenes'));
    expect(controls.dispatch).toHaveBeenCalledExactlyOnceWith({
      type: 'apply-navigation',
      route: 'knowledge',
      selection: {},
      filters: { 'navigation.referenceDestination': 'scenes' },
      returnLocation: null,
    });
  });

  it('does not ask again or reset state when the current subpage is selected', async () => {
    controls.state = {
      ...controls.state,
      route: 'knowledge',
      filters: { 'navigation.referenceDestination': 'characters' },
    };
    const navigation = await renderNavigation();
    await act(async () => navigation().navigateReference('characters'));
    expect(controls.confirm).not.toHaveBeenCalled();
    expect(controls.dispatch).not.toHaveBeenCalled();
  });

  it('does not leave writing when the current draft fails to flush', async () => {
    controls.state = { ...controls.state, route: 'writing' };
    flushWriting.mockResolvedValue(false);
    const navigation = await renderNavigation();
    await act(async () => navigation().navigateReference('agents'));
    expect(flushWriting).toHaveBeenCalledOnce();
    expect(controls.dispatch).not.toHaveBeenCalled();
    expect(setMessage).toHaveBeenCalledWith('自动保存失败，已阻止离开当前写作会话。');
  });

  it('removes the focused reference filter when opening a legacy deep route', async () => {
    controls.state = {
      ...controls.state,
      route: 'knowledge',
      filters: { 'navigation.referenceDestination': 'characters' },
    };
    const navigation = await renderNavigation();
    await act(async () => {
      expect(await navigation().transitionToRoute('writing')).toBe(true);
    });
    expect(controls.dispatch).toHaveBeenNthCalledWith(1, { type: 'navigate', route: 'writing' });
    expect(controls.dispatch).toHaveBeenNthCalledWith(2, {
      type: 'set-filter',
      key: 'navigation.referenceDestination',
      value: null,
    });
  });

  it.each(['characters', 'style', 'style-transfer'] satisfies ReferenceDestination[])(
    'keeps %s as the return destination when settings opens',
    async (destination) => {
      controls.state = {
        ...controls.state,
        route: 'knowledge',
        filters: { 'navigation.referenceDestination': destination },
      };
      const navigation = await renderNavigation();
      await act(async () => navigation().navigate('settings'));
      expect(navigation().settingsReturnRoute.current).toBe('knowledge');
      expect(navigation().settingsReturnReferenceDestination.current).toBe(destination);
      expect(controls.dispatch).toHaveBeenCalledWith({ type: 'navigate', route: 'settings' });
    },
  );

  it('rejects focused tools without a project before starting a transition', async () => {
    const navigation = await renderNavigation(null);
    await act(async () => navigation().navigateReference('characters'));
    expect(controls.confirm).not.toHaveBeenCalled();
    expect(controls.dispatch).not.toHaveBeenCalled();
    expect(setMessage).toHaveBeenCalledWith('请先打开作品。');
  });
});
