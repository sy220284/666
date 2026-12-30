import { describe, expect, it } from 'vitest';
import type { ContinuityCatalog, NarrativePlanningCatalog } from '@worldforge/contracts';
import {
  focusContinuity,
  focusNarrative,
} from '../../apps/desktop/renderer/src/features/canon/canon-link-target.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

describe('precise linked record selection', () => {
  const continuity = contractInput<ContinuityCatalog>({
    relationships: [{ id: 'r-old' }, { id: 'r-target' }],
    timelineEvents: [{ id: 't-old' }, { id: 't-target' }],
    entityStates: [{ id: 'state' }],
    knowledgeStates: [{ id: 'knowledge' }],
  });
  const narrative = contractInput<NarrativePlanningCatalog>({
    characterArcs: [
      { id: 'arc-old', milestones: [{ id: 'm-old' }] },
      { id: 'arc-target', milestones: [{ id: 'm-first' }, { id: 'm-target' }] },
    ],
    foreshadowings: [{ id: 'other' }],
  });
  it('selects just the chosen relationship or timeline record', () => {
    expect(focusContinuity(continuity, { type: 'relationship', id: 'r-target' })).toMatchObject({
      relationships: [{ id: 'r-target' }],
      timelineEvents: [],
      entityStates: [],
      knowledgeStates: [],
    });
    expect(focusContinuity(continuity, { type: 'timeline', id: 't-target' })).toMatchObject({
      relationships: [],
      timelineEvents: [{ id: 't-target' }],
    });
    expect(focusContinuity(continuity, { type: 'timeline', id: 'deleted' })).toBeNull();
  });
  it('keeps the selected milestone with its parent arc and no unrelated milestones', () => {
    expect(focusNarrative(narrative, { type: 'arc', id: 'arc-target' })?.characterArcs).toEqual([
      { id: 'arc-target', milestones: [{ id: 'm-first' }, { id: 'm-target' }] },
    ]);
    expect(focusNarrative(narrative, { type: 'milestone', id: 'm-target' })?.characterArcs).toEqual(
      [{ id: 'arc-target', milestones: [{ id: 'm-target' }] }],
    );
    expect(focusNarrative(narrative, { type: 'milestone', id: 'deleted' })).toBeNull();
  });
});
