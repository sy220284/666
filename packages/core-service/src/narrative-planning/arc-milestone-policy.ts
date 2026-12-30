import type { DatabaseSync } from 'node:sqlite';

import { chapterPosition } from '../continuity-validation.js';
import {
  unresolvedMilestoneDependencies,
  unresolvedMilestoneTimelineDependencies,
} from './narrative-planning-catalog.js';

export function unresolvedArcMilestoneHitDependencies(
  connection: DatabaseSync,
  projectId: string,
  milestoneId: string,
  actualChapterId: string,
): string[] {
  const reference = chapterPosition(connection, projectId, actualChapterId);
  return [
    ...unresolvedMilestoneDependencies(connection, projectId, milestoneId, reference),
    ...unresolvedMilestoneTimelineDependencies(connection, projectId, milestoneId, reference),
  ];
}
