import type { GenerationRun } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { authorGenerationStageLabel } from '../../presentation/author-status-labels.js';
import type { AppDisclosureMode } from '../../shell/app-shell-model.js';
import { loadCandidateList, type CandidateReviewLoader } from './candidate-review-loader.js';

interface GenerationEpoch {
  readonly current: number;
}

export interface CandidateGenerationRefreshInput {
  readonly activeRun: GenerationRun | null;
  readonly bridge: RendererBridgeAdapter;
  readonly disclosureMode?: AppDisclosureMode;
  readonly projectId: string;
  readonly loader: CandidateReviewLoader;
  readonly generationEpoch: GenerationEpoch;
  readonly loadCandidate: (candidateId: string) => Promise<unknown>;
  readonly setActiveRun: (run: GenerationRun) => void;
  readonly setGenerationStatus: (status: string) => void;
  readonly setCandidateId: (candidateId: string) => void;
  readonly setActiveTaskId: (taskId: string | null) => void;
  readonly semanticReviewSource?: { readonly runId: string; readonly candidateId: string } | null;
  readonly isSelectedCandidate?: (candidateId: string) => boolean;
}

export async function refreshCandidateGenerationRun(
  input: CandidateGenerationRefreshInput,
): Promise<void> {
  const run = input.activeRun;
  if (!run) return;

  const epoch = input.generationEpoch.current;
  const isCurrent = (): boolean => input.generationEpoch.current === epoch;
  const outcome = await input.bridge.generation.getRun(input.projectId, run.runId);
  if (!isCurrent()) return;
  if (outcome.state !== 'success') {
    // Keep the task subscribed: a temporary read failure does not prove the run ended.
    input.setGenerationStatus(
      outcome.state === 'failure'
        ? `任务状态暂时读取失败 · ${authorErrorSummary(outcome.error)}，将重新读取。`
        : '任务状态读取已中断，将重新读取。',
    );
    return;
  }

  input.setActiveRun(outcome.data);
  const stage = authorGenerationStageLabel(outcome.data.stage, outcome.data.status);
  input.setGenerationStatus(
    outcome.data.status === 'failed' && outcome.data.errorCode
      ? `${stage} · ${authorErrorSummary({ code: outcome.data.errorCode, message: 'Generation run failed.' })}`
      : input.disclosureMode === 'professional' && outcome.data.outputTokens !== null
        ? `${stage} · 输出用量 ${outcome.data.outputTokens}`
        : stage,
  );
  if (
    outcome.data.status !== 'succeeded' &&
    outcome.data.status !== 'failed' &&
    outcome.data.status !== 'cancelled'
  ) {
    return;
  }

  const items = await loadCandidateList(input.loader, isCurrent);
  if (!isCurrent()) return;
  const semanticReview = input.semanticReviewSource;
  if (
    outcome.data.status === 'succeeded' &&
    semanticReview?.runId === outcome.data.runId &&
    outcome.data.resultRefs.some(
      (result) =>
        result.resultType === 'candidate_semantic_review' && result.resultId === outcome.data.runId,
    )
  ) {
    input.setGenerationStatus('语义复审已完成，意见已保存到原建议稿。');
    // Reviewing an earlier selection must not switch away from the author's new selection.
    if (input.isSelectedCandidate?.(semanticReview.candidateId) !== false) {
      await input.loadCandidate(semanticReview.candidateId);
      if (!isCurrent()) return;
    }
    input.setActiveTaskId(null);
    return;
  }
  const firstResult = outcome.data.resultRefs.find((result) => result.resultType === 'candidate');
  const candidate = firstResult
    ? items.find((item) => item.candidateId === firstResult.resultId)
    : undefined;
  if (candidate) {
    input.setCandidateId(candidate.candidateId);
    await input.loadCandidate(candidate.candidateId);
    if (!isCurrent()) return;
  }
  input.setActiveTaskId(null);
}
