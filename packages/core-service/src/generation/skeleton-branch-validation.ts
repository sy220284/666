import type {
  ConstraintPackage,
  ConstraintSource,
  SkeletonCandidateBatchOutput,
} from '@worldforge/contracts';

function invalid(message: string): never {
  throw Object.assign(new Error(message), {
    code: 'AI_OUTPUT_INVALID_008',
    retryable: false,
  });
}

function isHistoricalOrCurrentEvidence(source: ConstraintSource): boolean {
  if (source.temporalStatus === 'upcoming') return false;
  // Author plans inform proposed scenes but do not establish a completed prerequisite.
  return (
    ['entity', 'canon_fact', 'entity_state', 'knowledge_state', 'character_relationship'].includes(
      source.sourceType,
    ) ||
    (source.sourceType === 'supplemental_search' &&
      source.temporalStatus === 'historical' &&
      source.sourceVersionId !== null)
  );
}

/**
 * This checks structural identity and actual available reference IDs, not whether a
 * model interpretation is semantically true. Candidate content remains a proposal.
 */
export function validateSkeletonBranchBatch(
  output: SkeletonCandidateBatchOutput,
  constraints: ConstraintPackage,
): void {
  const available = new Map(
    Object.values(constraints.sections)
      .flat()
      .map((source) => [source.id, source] as const),
  );
  const choices = new Set<string>();
  const eventSequences = new Set<string>();
  for (const candidate of output.candidates) {
    const analysis = candidate.branchAnalysis;
    if (!analysis) invalid('The current Skeleton prompt requires branch analysis.');
    const choice = analysis.distinctChoice.replace(/\s+/gu, '').toLowerCase();
    const sequence = JSON.stringify(
      candidate.beats
        .toSorted((left, right) => left.order - right.order)
        .map((beat) =>
          [beat.event, beat.cause, beat.consequence].map((value) => value.replace(/\s+/gu, '')),
        ),
    );
    if (choices.has(choice) || eventSequences.has(sequence)) {
      invalid('The Skeleton batch repeats an identical route instead of proposing alternatives.');
    }
    choices.add(choice);
    eventSequences.add(sequence);
    for (const entry of [
      ...analysis.prerequisites,
      ...analysis.foreshadowing,
      ...analysis.contradictions,
    ]) {
      if (entry.evidenceIds.some((id) => !available.has(id))) {
        invalid('The Skeleton branch cites an unavailable constraint source.');
      }
    }
    for (const prerequisite of analysis.prerequisites) {
      if (
        prerequisite.state === 'evidence_available' &&
        !prerequisite.evidenceIds.some((id) => {
          const source = available.get(id);
          return source !== undefined && isHistoricalOrCurrentEvidence(source);
        })
      ) {
        invalid('A Skeleton prerequisite treats an unfulfilled plan as established evidence.');
      }
      if (prerequisite.state === 'requires_setup' && prerequisite.setupBeatIds.length === 0) {
        invalid('A Skeleton prerequisite requires setup but does not identify a planned beat.');
      }
    }
  }
}
