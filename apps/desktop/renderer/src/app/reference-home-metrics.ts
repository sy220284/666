import type { RhythmDashboard, ValidationCatalog } from '@worldforge/contracts';
import type { WorkspaceAttention } from '../runtime/workspace-attention.js';

export interface ReferenceHomeMetrics {
  readonly pending: number | null;
  readonly weeklyOutputs: number | null;
  readonly qualityLabel: string;
}

interface ReferenceMetricSource {
  readonly now: Date;
  readonly attention: Pick<
    WorkspaceAttention,
    'pendingCandidateCount' | 'pendingProposalCount' | 'openValidationCount' | 'unavailableSources'
  > | null;
  readonly rhythm: {
    readonly profile: Pick<RhythmDashboard['profile'], 'timeZone'>;
    readonly days: readonly Pick<RhythmDashboard['days'][number], 'day' | 'manualNetCharacters'>[];
  } | null;
  readonly validation: {
    readonly batches: readonly Pick<
      ValidationCatalog['batches'][number],
      'anchorFreshness' | 'semanticFreshness'
    >[];
    readonly issues: readonly Pick<ValidationCatalog['issues'][number], 'status'>[];
  } | null;
}

function dateInZone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function weekStartInZone(now: Date, timeZone: string): string {
  const date = new Date(`${dateInZone(now, timeZone)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/** Authoritative counts and inspection state, never a synthetic quality percentage. */
export function calculateReferenceHomeMetrics(source: ReferenceMetricSource): ReferenceHomeMetrics {
  const { attention, rhythm, validation } = source;
  const pending =
    attention &&
    !attention.unavailableSources.some(
      (item) => item === 'candidate' || item === 'proposal' || item === 'validation',
    )
      ? attention.pendingCandidateCount +
        attention.pendingProposalCount +
        attention.openValidationCount
      : null;
  let weeklyOutputs: number | null = null;
  if (rhythm) {
    try {
      const today = dateInZone(source.now, rhythm.profile.timeZone);
      const start = weekStartInZone(source.now, rhythm.profile.timeZone);
      weeklyOutputs = rhythm.days
        .filter((day) => day.day >= start && day.day <= today)
        .reduce((total, day) => total + day.manualNetCharacters, 0);
    } catch {
      // An invalid or unavailable project timezone must not masquerade as zero activity.
    }
  }
  const qualityLabel = !validation?.batches.length
    ? '待评估'
    : validation.issues.some((issue) => issue.status === 'open')
      ? '待修正'
      : validation.batches.some(
            (batch) => batch.anchorFreshness !== 'current' || batch.semanticFreshness !== 'current',
          )
        ? '待复查'
        : '已检查';
  return { pending, weeklyOutputs, qualityLabel };
}
