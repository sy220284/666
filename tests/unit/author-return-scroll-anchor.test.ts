import { expect, it } from 'vitest';
import { authorReturnScrollTop } from '../../apps/desktop/renderer/src/app/app-shell-helpers.js';
import {
  assertTemporaryUiState,
  createInitialRendererUiState,
} from '../../apps/desktop/renderer/src/state/ui-state-boundary.js';

it('restores the focused source offset across a 97px banner disappearance', () => {
  // Initial physical viewport offset 160, old document top 1131; restored
  // target's document top is now 1034 after the stale index banner disappears.
  expect(authorReturnScrollTop(800, 234, 160)).toBe(874);
  expect(authorReturnScrollTop(971, 160, 160)).toBe(971);
  expect(authorReturnScrollTop(0, 80, 160)).toBe(0);
});

it('retains a valid finite temporary focus offset without accepting arbitrary fields', () => {
  const state = createInitialRendererUiState();
  const returnLocation = {
    route: 'writing' as const,
    selection: state.selection,
    filters: {},
    scrollTop: 971,
    focusKey: 'scene',
    focusViewportTop: 160,
  };
  expect(() => assertTemporaryUiState({ ...state, returnLocation })).not.toThrow();
  expect(() =>
    assertTemporaryUiState({
      ...state,
      returnLocation: { ...returnLocation, focusViewportTop: Infinity },
    }),
  ).toThrow(/Renderer return location/);
});
