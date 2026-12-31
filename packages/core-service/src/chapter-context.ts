import { memoryIntentKey } from '@worldforge/contracts';
import type { GenerationIntent } from '@worldforge/contracts';
import { constraintBudgetForCapacity, retrievalHint } from './generation-limits.js';
import {
  chapterSourceRetrievalHint,
  type ResolvedChapterSource,
} from './generation-source-resolver.js';
import type { HardenedConstraintPackageService } from './constraint-package-hardening.js';

export function buildChapterContext(
  service: HardenedConstraintPackageService,
  projectId: string,
  chapterId: string,
  intent: Extract<GenerationIntent, { runType: 'chapter' }>,
  resolved: ResolvedChapterSource,
  capacity: number | undefined,
  continuation?: string,
  outputTokens?: number,
  previousCandidateExcerpt?: string,
) {
  return service.build({
    projectId,
    chapterId,
    taskType: 'chapter',
    ...(intent.memoryRecallSelection
      ? {
          memoryRecallSelection: intent.memoryRecallSelection,
          memoryIntentKey: memoryIntentKey(intent),
        }
      : {}),
    ...constraintBudgetForCapacity(capacity, outputTokens ?? intent.targetCharacters * 1.5, {
      source: resolved.source,
      style: intent.styleInstructions,
      continuation,
      previousCandidateExcerpt,
    }),
    query: retrievalHint(chapterSourceRetrievalHint(resolved.source)),
  });
}
