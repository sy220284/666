import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ConstraintPackageSchema, type ChapterWorkflowRecord } from '@worldforge/contracts';
import { GenerationRunService } from '../../packages/core-service/src/generation-run.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

afterEach(cleanupCandidateApplyDirectories);

describe('有限创作流程的权威持久化边界', () => {
  it('保存真实调用关联，重复点击、追加预算、换连接与跨步骤均在模型调用前拒绝', async () => {
    const h = await createCandidateApplyHarness();
    const runs = new GenerationRunService(h.workspace);
    try {
      const { project, chapter, draft } = await createTwoBlockDraft(h);
      const projectId = project.projectId,
        chapterId = chapter.id;
      const record: ChapterWorkflowRecord = {
        workflowId: randomUUID(),
        maxRepairRounds: 1,
        requestIndex: 1,
        phase: 'chapter',
        sourceCandidateId: null,
        reviewRunId: null,
        providerBinding: {
          protocol: 'openai_compatible',
          baseUrl: 'http://127.0.0.1/v1',
          model: 'local-writer',
          chatgptPlan: false,
          updatedAt: '2026-12-30T00:00:00.000Z',
        },
      };
      const input = {
        projectId,
        chapterId,
        baseDraftId: draft.draftId,
        baseDraftRevision: draft.revision,
        runType: 'chapter' as const,
        promptId: 'worldforge.chapter',
        promptVersion: 2,
        outputMode: 'text' as const,
        providerId: 'local-writer',
        actualModel: 'local-writer',
        supportStatus: 'unverified' as const,
        chapterWorkflow: record,
        constraintPackage: ConstraintPackageSchema.parse({
          projectId,
          chapterId,
          taskType: 'chapter',
          snapshotSource: 'fallback_live_query',
          sections: { P0: [], P1: [], P2: [], P3: [], P4: [] },
          sourceVersionIds: [],
          estimatedTokens: 0,
          budget: { maxInputTokens: 32768, safetyMarginTokens: 2048, usableTokens: 30720 },
          contentHash: 'a'.repeat(64),
          constraintHash: 'b'.repeat(64),
          trimLog: [],
          conflicts: [],
        }),
      };
      const run = await runs.create(randomUUID(), input);
      expect(run.chapterWorkflow).toEqual(record);
      expect(runs.get({ projectId, runId: run.runId }).chapterWorkflow).toEqual(record);
      await expect(runs.create(randomUUID(), input)).rejects.toMatchObject({
        code: 'GENERATION_BASE_CONFLICT',
      });
      await expect(
        runs.create(randomUUID(), { ...input, chapterWorkflow: { ...record, requestIndex: 2 } }),
      ).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });
      await runs.markRunning(randomUUID(), { projectId, runId: run.runId });
      const result = await runs.completeProseCandidate(randomUUID(), {
        projectId,
        runId: run.runId,
        title: '本章',
        candidateType: 'full',
        completeness: 'complete',
        blocks: [{ blockType: 'paragraph', text: '候选段落' }],
      });
      const candidateId = result.candidate.candidateId;
      const review = {
        ...input,
        runType: 'validate' as const,
        promptId: 'worldforge.candidate-review',
        promptVersion: 1,
        inputSources: [
          {
            sourceType: 'candidate' as const,
            sourceId: candidateId,
            sourceOrder: 0,
            contentHash: result.candidate.contentHash,
          },
        ],
        chapterWorkflow: {
          ...record,
          phase: 'review' as const,
          requestIndex: 2,
          sourceCandidateId: candidateId,
        },
      };
      await expect(
        runs.create(randomUUID(), {
          ...review,
          chapterWorkflow: { ...review.chapterWorkflow, maxRepairRounds: 2 },
        }),
      ).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });
      await expect(
        runs.create(randomUUID(), { ...review, providerId: 'other-paid-api' }),
      ).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });
      await expect(
        runs.create(randomUUID(), {
          ...review,
          chapterWorkflow: { ...review.chapterWorkflow, sourceCandidateId: randomUUID() },
        }),
      ).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });
      await expect(
        runs.create(randomUUID(), {
          ...review,
          runType: 'rewrite',
          chapterWorkflow: {
            ...review.chapterWorkflow,
            phase: 'repair',
            reviewRunId: randomUUID(),
          },
        }),
      ).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });
      expect(runs.list({ projectId, chapterId }).runs).toHaveLength(1);
    } finally {
      await closeCandidateApplyHarness(h);
    }
  });
});
