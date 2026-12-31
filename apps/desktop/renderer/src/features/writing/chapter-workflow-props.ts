import type { GenerationIntent, GenerationRun, ProviderSummary } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';

export interface ChapterWorkflowPanelProps {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly intent: Extract<GenerationIntent, { runType: 'chapter' }>;
  readonly providers: readonly ProviderSummary[];
  readonly currentProviderId: string;
  readonly disabled: boolean;
  readonly flush: () => Promise<boolean>;
  readonly onBusy: (value: boolean) => void;
  readonly onCandidate: (id: string) => void;
  readonly onRun: (run: GenerationRun) => void;
  readonly onRefresh: () => Promise<unknown>;
}
