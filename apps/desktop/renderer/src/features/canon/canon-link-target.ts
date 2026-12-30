import type { ContinuityCatalog, NarrativePlanningCatalog } from '@worldforge/contracts';

export interface CanonLinkedTarget {
  readonly type: 'relationship' | 'timeline' | 'arc' | 'milestone';
  readonly id: string;
}

export function canonLinkedTarget(
  filters: Readonly<Record<string, string | null | undefined>>,
): CanonLinkedTarget | null {
  const keys = [
    ['relationship', 'relationshipId'],
    ['timeline', 'timelineEventId'],
    ['arc', 'characterArcId'],
    ['milestone', 'arcMilestoneId'],
  ] as const;
  for (const [type, key] of keys) {
    const id = filters['navigation.' + key];
    if (id) return { type, id };
  }
  return null;
}

export function focusContinuity(
  catalog: ContinuityCatalog,
  target: CanonLinkedTarget,
): ContinuityCatalog | null {
  const relationships =
    target.type === 'relationship'
      ? catalog.relationships.filter((item) => item.id === target.id)
      : [];
  const timelineEvents =
    target.type === 'timeline'
      ? catalog.timelineEvents.filter((item) => item.id === target.id)
      : [];
  if (!relationships.length && !timelineEvents.length) return null;
  return { ...catalog, relationships, timelineEvents, entityStates: [], knowledgeStates: [] };
}

export function focusNarrative(
  catalog: NarrativePlanningCatalog,
  target: CanonLinkedTarget,
): NarrativePlanningCatalog | null {
  const characterArcs =
    target.type === 'arc'
      ? catalog.characterArcs.filter((item) => item.id === target.id)
      : target.type === 'milestone'
        ? catalog.characterArcs
            .filter((arc) => arc.milestones.some((item) => item.id === target.id))
            .map((arc) => ({
              ...arc,
              milestones: arc.milestones.filter((item) => item.id === target.id),
            }))
        : [];
  if (!characterArcs.length) return null;
  return { ...catalog, characterArcs, foreshadowings: [] };
}
