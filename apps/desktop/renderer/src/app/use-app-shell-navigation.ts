import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { confirmRegisteredUnsavedChanges } from '../runtime/unsaved-changes.js';
import {
  createPrimaryNavigationItems,
  resolvePrimaryNavigationIntent,
  type AppDisclosureMode,
  type PrimaryNavigationAvailability,
  type PrimaryNavigationId,
} from '../shell/app-shell-model.js';
import {
  authorNavigationTargetBelongsToProject,
  resolveAuthorNavigationTarget,
  type AuthorNavigationTarget,
} from '../shell/navigation-target.js';
import {
  isReferenceDestination,
  resolveReferenceDestination,
  type ReferenceDestination,
} from '../shell/reference-navigation.js';
import type { SettingsBasicSectionId } from '../shell/settings-navigation-model.js';
import type { RendererReturnLocation, RendererRouteId } from '../state/ui-state-boundary.js';
import { useRendererUiStore } from '../state/ui-store.js';
import {
  authorReturnFocusKey,
  authorReturnViewportTop,
  focusAuthorReturnTarget,
  isWritingRoute,
  type FailureView,
} from './app-shell-helpers.js';

interface AppShellNavigationInput {
  readonly activeProjectId: string | null;
  readonly disclosureMode: AppDisclosureMode;
  readonly availability: PrimaryNavigationAvailability;
  readonly flushWriting: () => Promise<boolean>;
  readonly refreshWorkspace: () => Promise<void>;
  readonly setCanonEntities: () => void;
  readonly setFailure: (failure: FailureView | null) => void;
  readonly setMessage: (message: string | null) => void;
}

export function useAppShellNavigation({
  activeProjectId,
  disclosureMode,
  availability,
  flushWriting,
  refreshWorkspace,
  setCanonEntities,
  setFailure,
  setMessage,
}: AppShellNavigationInput) {
  const route = useRendererUiStore((state) => state.route);
  const selection = useRendererUiStore((state) => state.selection);
  const filters = useRendererUiStore((state) => state.filters);
  const returnLocation = useRendererUiStore((state) => state.returnLocation);
  const navigationQuery = useRendererUiStore((state) => state.filters['navigation.query'] ?? null);
  const navigationGenerationMode = useRendererUiStore(
    (state) => state.filters['navigation.generationMode'] ?? null,
  );
  const referenceDestination = isReferenceDestination(filters['navigation.referenceDestination'])
    ? filters['navigation.referenceDestination']
    : null;
  const foregroundTaskId = useRendererUiStore((state) => state.foregroundRequestKey);
  const dispatch = useRendererUiStore((state) => state.dispatch);
  const [navOpen, setNavOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] =
    useState<SettingsBasicSectionId>('general');
  const [pendingReturnRestore, setPendingReturnRestore] = useState<RendererReturnLocation | null>(
    null,
  );
  const navToggle = useRef<HTMLButtonElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const settingsReturnRoute = useRef<RendererRouteId>('home');
  const settingsReturnReferenceDestination = useRef<ReferenceDestination | null>(null);
  const mainContent = useRef<HTMLElement>(null);

  // The dashboard shares its scroll container with longer project lists.
  // Explicit return locations are restored by the effect below.
  useLayoutEffect(() => {
    if ((route === 'home' || route === 'project') && mainContent.current) {
      mainContent.current.scrollTop = 0;
    }
  }, [route]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && navOpen && !event.isComposing) {
        setNavOpen(false);
        navToggle.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navOpen]);

  // A drawer belongs only to compact layout. Restore the normal rail on resize.
  useEffect(() => {
    if (!navOpen) return;
    const closeOutsideCompact = (): void => {
      if (document.body.dataset.layoutMode !== 'compact') setNavOpen(false);
    };
    const observer = new MutationObserver(closeOutsideCompact);
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-layout-mode'] });
    closeOutsideCompact();
    return () => observer.disconnect();
  }, [navOpen]);

  useEffect(() => {
    const location = pendingReturnRestore;
    if (!location || route !== location.route) return;

    let frameId: number | null = null;
    let observer: MutationObserver | null = null;

    const restore = (): boolean => {
      if (mainContent.current) mainContent.current.scrollTop = location.scrollTop;
      if (
        !focusAuthorReturnTarget(location.focusKey, mainContent.current, location.focusViewportTop)
      )
        return false;
      setPendingReturnRestore((current) => (current === location ? null : current));
      return true;
    };

    const restoreAfterCommit = (): void => {
      if (frameId !== null) return;
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        if (restore()) observer?.disconnect();
      });
    };

    if (restore()) return;

    observer = new MutationObserver(restoreAfterCommit);
    observer.observe(mainContent.current ?? document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'tabindex'],
    });
    restoreAfterCommit();

    return () => {
      observer?.disconnect();
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, [pendingReturnRestore, route]);

  const navigation = useMemo(
    () =>
      createPrimaryNavigationItems({
        activeProjectId,
        currentRoute: route,
        disclosureMode,
        availability,
      }),
    [activeProjectId, availability, disclosureMode, route],
  );

  const transitionToRoute = useCallback(
    async (nextRoute: RendererRouteId, target?: ReferenceDestination): Promise<boolean> => {
      const destination = target ?? (isReferenceDestination(nextRoute) ? nextRoute : undefined);
      if (route === nextRoute && (!destination || destination === referenceDestination))
        return true;
      if (!(await confirmRegisteredUnsavedChanges('离开当前页面'))) {
        setMessage('已保留当前页面的未保存修改。');
        return false;
      }
      if (isWritingRoute(route) && !(await flushWriting())) {
        setMessage('自动保存失败，已阻止离开当前写作会话。');
        return false;
      }
      setFailure(null);
      setMessage(null);
      if (destination) {
        dispatch({
          type: 'apply-navigation',
          route: nextRoute,
          selection: {},
          filters: { 'navigation.referenceDestination': destination },
          returnLocation: null,
        });
      } else {
        dispatch({ type: 'navigate', route: nextRoute });
        if (referenceDestination)
          dispatch({ type: 'set-filter', key: 'navigation.referenceDestination', value: null });
      }
      return true;
    },
    [dispatch, flushWriting, referenceDestination, route, setFailure, setMessage],
  );

  const navigate = useCallback(
    (navigationId: PrimaryNavigationId, section: SettingsBasicSectionId = 'general'): void => {
      const resolution = resolvePrimaryNavigationIntent(navigationId, {
        activeProjectId,
        currentRoute: route,
        disclosureMode,
        availability,
      });
      if (!resolution.accepted) {
        setMessage(resolution.reason);
        return;
      }
      setNavOpen(false);
      if (resolution.route === 'settings' && route !== 'settings') {
        settingsReturnRoute.current = route;
        settingsReturnReferenceDestination.current = referenceDestination;
        setSettingsInitialSection(section);
      }
      void transitionToRoute(resolution.route).then((changed) => {
        if (changed && navigationId === 'home') void refreshWorkspace();
      });
    },
    [
      activeProjectId,
      availability,
      disclosureMode,
      refreshWorkspace,
      referenceDestination,
      route,
      setMessage,
      transitionToRoute,
    ],
  );

  const navigateReference = useCallback(
    (target: ReferenceDestination): void => {
      const resolution = resolveReferenceDestination(target, { activeProjectId, availability });
      if (!resolution.accepted) {
        setMessage(resolution.reason);
        return;
      }
      setNavOpen(false);
      void transitionToRoute(resolution.route, target);
    },
    [activeProjectId, availability, setMessage, transitionToRoute],
  );

  const navigateToAuthorTarget = useCallback(
    (target: AuthorNavigationTarget): void => {
      void (async () => {
        if (!authorNavigationTargetBelongsToProject(activeProjectId, target)) {
          setMessage('目标不属于当前项目，已阻止跨项目跳转。');
          return;
        }
        const sourceElement = document.activeElement;
        const focusKey = authorReturnFocusKey(sourceElement);
        // Capture what the author actually activated, before any save/confirmation
        // can refresh the workspace and change the displayed layout or focus.
        const sourceLocation: RendererReturnLocation = {
          route,
          selection: { ...selection },
          filters: { ...filters },
          scrollTop: Math.max(0, Math.round(mainContent.current?.scrollTop ?? 0)),
          focusKey,
          focusViewportTop: focusKey
            ? authorReturnViewportTop(mainContent.current, sourceElement)
            : null,
        };
        if (!(await confirmRegisteredUnsavedChanges('打开目标内容'))) {
          setMessage('已保留当前页面的未保存修改。');
          return;
        }
        const resolution = resolveAuthorNavigationTarget(target);
        if (route !== resolution.route && isWritingRoute(route) && !(await flushWriting())) {
          setMessage('自动保存失败，已阻止离开当前写作会话。');
          return;
        }
        setFailure(null);
        setMessage(null);

        if (
          target.type === 'entity' ||
          (target.type === 'research-link-target' && target.targetType === 'entity')
        )
          setCanonEntities();
        dispatch({
          type: 'apply-navigation',
          route: resolution.route,
          selection: resolution.selection,
          filters: resolution.filters,
          returnLocation: sourceLocation,
        });
      })();
    },
    [
      activeProjectId,
      dispatch,
      filters,
      flushWriting,
      route,
      selection,
      setCanonEntities,
      setFailure,
      setMessage,
    ],
  );

  const returnToAuthorSource = useCallback(async (): Promise<void> => {
    if (!returnLocation) return;
    if (!(await confirmRegisteredUnsavedChanges('返回来源页面'))) {
      setMessage('已保留当前页面的未保存修改。');
      return;
    }
    if (isWritingRoute(route) && !(await flushWriting())) {
      setMessage('自动保存失败，已阻止返回来源页面。');
      return;
    }
    const location = returnLocation;
    setPendingReturnRestore(location);
    dispatch({ type: 'return-to-source' });
  }, [dispatch, flushWriting, returnLocation, route, setMessage]);

  return {
    route,
    selection,
    filters,
    returnLocation,
    navigationQuery,
    referenceDestination,
    navigationGenerationMode,
    foregroundTaskId,
    dispatch,
    navigation,
    navOpen,
    setNavOpen,
    navToggle,
    settingsTrigger,
    settingsReturnRoute,
    settingsReturnReferenceDestination,
    settingsInitialSection,
    mainContent,
    transitionToRoute,
    navigate,
    navigateReference,
    navigateToAuthorTarget,
    returnToAuthorSource,
  };
}
