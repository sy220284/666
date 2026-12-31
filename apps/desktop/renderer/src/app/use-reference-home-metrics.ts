import { useEffect, useState } from 'react';
import {
  journalCurrentWeekWindow,
  type JournalDeterministicSummary,
  type RhythmDashboard,
  type ValidationCatalog,
} from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../bridge/renderer-bridge-adapter.js';
import type { WorkspaceAttention } from '../runtime/workspace-attention.js';
import { calculateReferenceHomeMetrics } from './reference-home-metrics.js';

interface MetricSnapshot {
  readonly projectId: string;
  readonly rhythm: RhythmDashboard | null;
  readonly validation: ValidationCatalog | null;
  readonly weeklyJournal: JournalDeterministicSummary | null;
}

export function useReferenceHomeMetrics(
  bridge: RendererBridgeAdapter,
  projectId: string | null,
  enabled: boolean,
  attention: WorkspaceAttention | null,
) {
  const [snapshot, setSnapshot] = useState<MetricSnapshot | null>(null);
  useEffect(() => {
    if (!projectId || !enabled) return;
    let active = true;
    const fetchRhythm = async (): Promise<RhythmDashboard | null> => {
      try {
        const result = await bridge.rhythm.get({ projectId }, { mode: 'share' });
        return result.state === 'success' ? result.data : null;
      } catch {
        return null;
      }
    };
    const fetchValidation = async (): Promise<ValidationCatalog | null> => {
      try {
        const result = await bridge.validation.list(
          { projectId, chapterId: null, includeClosed: false },
          { mode: 'share' },
        );
        return result.state === 'success' ? result.data : null;
      } catch {
        return null;
      }
    };
    const fetchWeeklyJournal = async (
      rhythm: RhythmDashboard | null,
    ): Promise<JournalDeterministicSummary | null> => {
      if (!active || !rhythm) return null;
      try {
        // Use the same project timezone and read-only aggregate as the journal workbench.
        new Intl.DateTimeFormat('en-CA', { timeZone: rhythm.profile.timeZone });
        const windowRange = journalCurrentWeekWindow(new Date(), rhythm.profile.timeZone);
        if (windowRange.start === windowRange.end) return null;
        const result = await window.worldforgeJournal?.preview({
          projectId,
          periodType: 'weekly',
          periodStart: windowRange.start,
          periodEnd: windowRange.end,
        });
        if (!result?.ok || result.data.projectId !== projectId) return null;
        const summary = result.data.deterministicSummary;
        return summary.periodStart === windowRange.start && summary.periodEnd === windowRange.end
          ? summary
          : null;
      } catch {
        return null;
      }
    };
    void Promise.all([fetchRhythm(), fetchValidation()]).then(async ([rhythm, validation]) => {
      if (!active) return;
      setSnapshot({ projectId, rhythm, validation, weeklyJournal: null });
      const weeklyJournal = await fetchWeeklyJournal(rhythm);
      if (active) setSnapshot({ projectId, rhythm, validation, weeklyJournal });
    });
    return () => {
      active = false;
    };
  }, [bridge, projectId, enabled]);

  const current = snapshot?.projectId === projectId && enabled ? snapshot : null;
  return calculateReferenceHomeMetrics({
    now: new Date(),
    attention: projectId && enabled ? attention : null,
    rhythm: current?.rhythm ?? null,
    validation: current?.validation ?? null,
    weeklyJournal: current?.weeklyJournal ?? null,
  });
}
