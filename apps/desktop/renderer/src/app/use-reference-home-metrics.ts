import { useEffect, useState } from 'react';
import type { RhythmDashboard, ValidationCatalog } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../bridge/renderer-bridge-adapter.js';
import type { WorkspaceAttention } from '../runtime/workspace-attention.js';
import { calculateReferenceHomeMetrics } from './reference-home-metrics.js';

interface MetricSnapshot {
  readonly projectId: string;
  readonly rhythm: RhythmDashboard | null;
  readonly validation: ValidationCatalog | null;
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
    void Promise.all([fetchRhythm(), fetchValidation()]).then(([rhythm, validation]) => {
      if (active) setSnapshot({ projectId, rhythm, validation });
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
  });
}
