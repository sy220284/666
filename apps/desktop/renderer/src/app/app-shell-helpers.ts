import type { ProjectContinuationSnapshot } from '@worldforge/contracts';

import type { BridgeRequestOutcome } from '../bridge/request-lifecycle.js';
import { authorErrorSummary } from '../presentation/author-error-message.js';
import type { RendererRouteId } from '../state/ui-state-boundary.js';

export interface FailureView {
  readonly title: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly diagnosticId: string | null;
}

export function isWritingRoute(route: RendererRouteId): boolean {
  return route === 'writing' || route === 'versions' || route === 'candidates';
}

export function authorReturnFocusKey(element: Element | null): string | null {
  return element instanceof HTMLElement ? (element.dataset.authorReturnKey ?? null) : null;
}

export function authorReturnViewportTop(
  container: HTMLElement | null,
  element: Element | null,
): number | null {
  if (!container || !(element instanceof HTMLElement) || !container.contains(element)) return null;
  return Math.round(element.getBoundingClientRect().top - container.getBoundingClientRect().top);
}

export function authorReturnScrollTop(
  currentScrollTop: number,
  currentViewportTop: number,
  savedViewportTop: number,
): number {
  return Math.max(0, Math.round(currentScrollTop + currentViewportTop - savedViewportTop));
}

export function focusAuthorReturnTarget(
  focusKey: string | null,
  container?: HTMLElement | null,
  savedViewportTop?: number | null,
): boolean {
  if (!focusKey) return true;
  const target = Array.from(
    document.querySelectorAll<HTMLElement>('[data-author-return-key]'),
  ).find((element) => element.dataset.authorReturnKey === focusKey);
  if (!target) return false;
  target.focus({ preventScroll: true });
  if (document.activeElement !== target) return false;
  if (container && savedViewportTop !== undefined && savedViewportTop !== null) {
    const currentViewportTop = authorReturnViewportTop(container, target);
    if (currentViewportTop !== null) {
      // A status banner or other content above the target may have changed height.
      // Preserve the author's visual position, allowing the browser to clamp at page bounds.
      container.scrollTop = authorReturnScrollTop(
        container.scrollTop,
        currentViewportTop,
        savedViewportTop,
      );
    }
  }
  return true;
}

export function continuationRoute(
  continuation: ProjectContinuationSnapshot | null,
): 'writing' | 'versions' | 'candidates' {
  if (continuation?.status !== 'ready') return 'writing';
  return continuation.panel === 'editor' ? 'writing' : continuation.panel;
}

export function isCancelledOutcome(outcome: BridgeRequestOutcome<unknown>): boolean {
  return (
    outcome.state === 'cancelled' ||
    (outcome.state === 'failure' && outcome.error.code === 'COMMON_CANCELLED_004')
  );
}

export function failureFromOutcome(
  title: string,
  outcome: BridgeRequestOutcome<unknown>,
): FailureView {
  if (outcome.state === 'failure') {
    return {
      title,
      message: authorErrorSummary(outcome.error),
      retryable: outcome.error.retryable,
      diagnosticId: outcome.error.diagnosticId ?? null,
    };
  }
  return {
    title,
    message: outcome.state === 'cancelled' ? '操作已取消。' : '响应已被更新请求替代。',
    retryable: outcome.state !== 'cancelled',
    diagnosticId: null,
  };
}

// Settings, responsive layout and the application controller share one width policy.
export { contentWidthPixels } from '../layout-model.js';
