import type { SemanticValidationOutput } from '@worldforge/contracts';

import {
  ValidationServiceError,
  type VersionBlockRow,
  type VersionRow,
} from './validation-model.js';

type SemanticIssue = SemanticValidationOutput['issues'][number];

interface AuditSource {
  readonly id?: unknown;
  readonly sourceId?: unknown;
  readonly sourceType?: unknown;
  readonly temporalStatus?: unknown;
  readonly chapterId?: unknown;
  readonly entityId?: unknown;
  readonly sourceVersionId?: unknown;
  readonly requiredReviewScene?: unknown;
}

interface SemanticEvidence {
  readonly rangeHint: { readonly start: number; readonly end: number } | null;
  readonly currentEvidenceIds: readonly string[];
  readonly conflictEvidenceIds: readonly string[];
  readonly entityIds: readonly string[];
}

const hardConflictTypes = new Set([
  'semantic.canon',
  'semantic.knowledge',
  'semantic.continuity',
  'semantic.foreshadow_leak',
]);

const craftTypes = new Set([
  'semantic.payoff',
  'semantic.hook',
  'semantic.pacing',
  'semantic.repetition',
  'semantic.voice',
  'semantic.opening',
]);

const planCoherenceTypes = new Set([
  'semantic.character_motivation',
  'semantic.causal_gap',
  'semantic.arc',
]);

const allTypes = new Set([
  ...hardConflictTypes,
  ...craftTypes,
  'semantic.character_motivation',
  'semantic.causal_gap',
  'semantic.arc',
  'semantic.intent_omission',
]);

function invalid(message: string): never {
  throw new ValidationServiceError('VALIDATION_INVALID', message);
}

function auditSourceList(value: unknown): readonly AuditSource[] {
  if (!Array.isArray(value)) invalid('Semantic validation evidence is not a source list.');
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return invalid('Semantic validation contains invalid persisted evidence.');
    }
    return {
      id: 'id' in entry ? entry.id : undefined,
      sourceId: 'sourceId' in entry ? entry.sourceId : undefined,
      sourceType: 'sourceType' in entry ? entry.sourceType : undefined,
      temporalStatus: 'temporalStatus' in entry ? entry.temporalStatus : undefined,
      chapterId: 'chapterId' in entry ? entry.chapterId : undefined,
      entityId: 'entityId' in entry ? entry.entityId : undefined,
      sourceVersionId: 'sourceVersionId' in entry ? entry.sourceVersionId : undefined,
      requiredReviewScene: 'requiredReviewScene' in entry ? entry.requiredReviewScene : undefined,
    };
  });
}

function matchesSource(id: string, sources: readonly AuditSource[]): AuditSource | undefined {
  const exact = sources.find((source) => source.id === id);
  if (exact) return exact;
  const matches = sources.filter((source) => source.sourceId === id);
  if (matches.length > 1) invalid('Use the exact evidence identity for ambiguous sources.');
  return matches[0];
}

function currentPlan(source: AuditSource, chapterId: string): boolean {
  return (
    source.temporalStatus === 'current' &&
    source.chapterId === chapterId &&
    (source.sourceType === 'scene_beat' || source.sourceType === 'selected_plan') &&
    source.requiredReviewScene === true
  );
}

function evidenceCanSupportConflict(source: AuditSource, issueType: string): boolean {
  const current = source.temporalStatus === 'current';
  const snapshot = source.temporalStatus === 'snapshot';
  const nowOrFromPriorSnapshot = current || snapshot;
  switch (issueType) {
    case 'semantic.canon':
      return (
        (current && (source.sourceType === 'entity' || source.sourceType === 'canon_fact')) ||
        (nowOrFromPriorSnapshot && source.sourceType === 'entity_state') ||
        (current &&
          source.sourceType === 'project_brief' &&
          typeof source.sourceId === 'string' &&
          /^(?:required|forbidden):/u.test(source.sourceId))
      );
    case 'semantic.knowledge':
      return nowOrFromPriorSnapshot && source.sourceType === 'knowledge_state';
    case 'semantic.continuity':
      return (
        (nowOrFromPriorSnapshot &&
          (source.sourceType === 'entity_state' ||
            source.sourceType === 'character_relationship')) ||
        (source.temporalStatus === 'historical' &&
          source.sourceType === 'supplemental_search' &&
          typeof source.sourceVersionId === 'string')
      );
    case 'semantic.foreshadow_leak':
      // The reveal schedule establishes an author intention, not a world fact.
      return (
        source.sourceType === 'foreshadowing' && (current || source.temporalStatus === 'upcoming')
      );
    default:
      return false;
  }
}

/**
 * The V3 prompt's semantic claims stay advisory. This checks their provenance,
 * not the truth of model interpretations, before the existing atomic commit.
 */
export function groundSemanticIssue(
  issue: SemanticIssue,
  sourceVersion: VersionRow,
  blocks: ReadonlyMap<string, VersionBlockRow>,
  persistedSources: unknown,
): SemanticEvidence {
  return groundReviewIssue(
    issue,
    { sourceId: sourceVersion.versionId, chapterId: sourceVersion.chapterId },
    blocks,
    persistedSources,
  );
}

export function groundReviewIssue(
  issue: SemanticIssue,
  source: { readonly sourceId: string; readonly chapterId: string },
  blocks: ReadonlyMap<string, Pick<VersionBlockRow, 'logicalBlockId' | 'text'>>,
  persistedSources: unknown,
): SemanticEvidence {
  if (!allTypes.has(issue.type)) invalid('Unsupported semantic review category.');
  if (!issue.suggestion?.trim())
    invalid('Semantic review requires a concrete revision suggestion.');
  if (new Set(issue.evidenceIds).size !== issue.evidenceIds.length) {
    invalid('Semantic review evidence must be unique.');
  }
  if (craftTypes.has(issue.type) && issue.severity === 'high') {
    invalid('Creative craft observations cannot be classified as high-severity facts.');
  }
  const sources = auditSourceList(persistedSources);
  const currentEvidenceIds: string[] = [];
  const conflictEvidenceIds: string[] = [];
  const entityIds = new Set<string>();
  for (const evidenceId of issue.evidenceIds) {
    if (blocks.has(evidenceId) || evidenceId === source.sourceId) {
      currentEvidenceIds.push(evidenceId);
      continue;
    }
    const evidenceSource = matchesSource(evidenceId, sources);
    if (!evidenceSource)
      invalid('Semantic review references evidence outside its persisted context.');
    if (typeof evidenceSource.entityId === 'string') entityIds.add(evidenceSource.entityId);
    if (evidenceSource.sourceType === 'current_draft') {
      invalid('An unconfirmed Draft cannot be evidence for reviewing the Final Version.');
    }
    if (
      evidenceSource.temporalStatus === 'upcoming' &&
      !(issue.type === 'semantic.foreshadow_leak' && evidenceSource.sourceType === 'foreshadowing')
    ) {
      invalid('A future plan is not a confirmed fact in the current chapter.');
    }
    if (
      (hardConflictTypes.has(issue.type) &&
        evidenceCanSupportConflict(evidenceSource, issue.type)) ||
      ((issue.type === 'semantic.intent_omission' || planCoherenceTypes.has(issue.type)) &&
        currentPlan(evidenceSource, source.chapterId))
    ) {
      conflictEvidenceIds.push(evidenceId);
    } else {
      currentEvidenceIds.push(evidenceId);
    }
  }
  if (
    (hardConflictTypes.has(issue.type) || issue.type === 'semantic.intent_omission') &&
    conflictEvidenceIds.length === 0
  ) {
    invalid('A factual conflict or omitted scene needs an applicable authority reference.');
  }

  if (!issue.logicalBlockId && !issue.quote) {
    if (
      issue.type !== 'semantic.intent_omission' ||
      !currentEvidenceIds.includes(source.sourceId)
    ) {
      invalid('Semantic review requires a source block and verbatim quote.');
    }
    return { rangeHint: null, currentEvidenceIds, conflictEvidenceIds, entityIds: [...entityIds] };
  }

  const block = issue.logicalBlockId ? blocks.get(issue.logicalBlockId) : undefined;
  const quote = issue.quote;
  if (!block || !quote?.trim() || !currentEvidenceIds.includes(block.logicalBlockId)) {
    invalid('A quoted issue requires its own source block and evidence reference.');
  }
  const start = block.text.indexOf(quote);
  if (start < 0 || block.text.indexOf(quote, start + 1) >= 0) {
    invalid('Semantic quote must match one unique span in its source block.');
  }
  if (
    issue.severity === 'high' &&
    conflictEvidenceIds.length === 0 &&
    currentEvidenceIds.filter((id) => blocks.has(id)).length < 2
  ) {
    invalid('High-severity local semantic issues require corroborating evidence.');
  }
  return {
    rangeHint: { start, end: start + quote.length },
    currentEvidenceIds,
    conflictEvidenceIds,
    entityIds: [...entityIds],
  };
}
