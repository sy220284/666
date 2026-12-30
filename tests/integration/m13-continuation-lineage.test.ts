import { createHash, randomUUID } from 'node:crypto';

import { ConstraintPackageSchema } from '@worldforge/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { GenerationRunService } from '../../packages/core-service/src/generation-run.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

afterEach(cleanupCandidateApplyDirectories);

describe('连续多次中断的正文保全', () => {
  it('在继续生成的写入事务中绑定前次正文，多次中断不丢失前缀', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const runs = new GenerationRunService(harness.workspace);
      const base = {
        projectId: project.projectId,
        chapterId: chapter.id,
        baseDraftId: draft.draftId,
        baseDraftRevision: draft.revision,
        providerId: 'stub',
        actualModel: 'deterministic-v1',
        supportStatus: 'unverified' as const,
        runType: 'chapter' as const,
        promptId: 'worldforge.chapter',
        promptVersion: 2,
        outputMode: 'text' as const,
        constraintPackage: ConstraintPackageSchema.parse({
          projectId: project.projectId,
          chapterId: chapter.id,
          taskType: 'chapter',
          snapshotSource: 'fallback_live_query',
          sections: { P0: [], P1: [], P2: [], P3: [], P4: [] },
          sourceVersionIds: [],
          estimatedTokens: 0,
          budget: { maxInputTokens: 32_768, safetyMarginTokens: 2_048, usableTokens: 30_720 },
          contentHash: 'a'.repeat(64),
          constraintHash: 'b'.repeat(64),
          trimLog: [],
          conflicts: [],
        }),
      };
      const identity = (runId: string) => ({ projectId: project.projectId, runId });
      const first = await runs.create(randomUUID(), base);
      await runs.markRunning(randomUUID(), identity(first.runId));
      await runs.cancel(randomUUID(), identity(first.runId), '第一段。');
      const continuationSource = (runId: string) => {
        const ctx = runs.getContinuationContext(identity(runId));
        return {
          sourceType: 'generation_run' as const,
          sourceId: runId,
          sourceOrder: 1,
          contentHash: ctx.originalConstraintHash,
          metadata: {
            originalPromptId: ctx.originalPromptId,
            originalPromptVersion: ctx.originalPromptVersion,
            receivedCharacters: ctx.receivedText.length,
            receivedTextHash: createHash('sha256').update(ctx.receivedText, 'utf8').digest('hex'),
          },
        };
      };
      const previous = continuationSource(first.runId);
      const second = await runs.create(randomUUID(), {
        ...base,
        inputSources: [previous],
      });
      await runs.markRunning(randomUUID(), identity(second.runId));
      await runs.recordPartial(randomUUID(), {
        ...identity(second.runId),
        text: '第二段草稿。',
      });
      await runs.fail(randomUUID(), {
        ...identity(second.runId),
        errorCode: 'AI_STREAM_INTERRUPTED_009',
        retryable: true,
        partialText: '第二段。',
      });
      expect(runs.getContinuationContext(identity(second.runId)).receivedText).toBe(
        '第一段。\n\n第二段。',
      );

      const third = await runs.create(randomUUID(), {
        ...base,
        inputSources: [continuationSource(second.runId)],
      });
      // The process can stop before the provider has returned any new chunk.
      expect(await runs.recoverInterrupted(randomUUID(), project.projectId)).toBe(1);
      expect(runs.getContinuationContext(identity(third.runId)).receivedText).toBe(
        '第一段。\n\n第二段。',
      );
      const fourth = await runs.create(randomUUID(), {
        ...base,
        inputSources: [continuationSource(third.runId)],
      });
      await runs.markRunning(randomUUID(), identity(fourth.runId));
      await runs.cancel(randomUUID(), identity(fourth.runId), '第三段。');
      const saved = await runs.savePartial(randomUUID(), identity(fourth.runId));
      expect(saved.candidate).toMatchObject({
        completeness: 'partial',
        blocks: [{ text: '第一段。' }, { text: '第二段。' }, { text: '第三段。' }],
      });

      await expect(
        runs.create(randomUUID(), {
          ...base,
          inputSources: [
            { ...previous, metadata: { ...previous.metadata, receivedTextHash: '0'.repeat(64) } },
          ],
        }),
      ).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });

      const rewrite = await runs.create(randomUUID(), {
        ...base,
        runType: 'rewrite',
        promptId: 'worldforge.rewrite',
        constraintPackage: ConstraintPackageSchema.parse({
          ...base.constraintPackage,
          taskType: 'rewrite',
        }),
      });
      await runs.markRunning(randomUUID(), identity(rewrite.runId));
      await runs.cancel(randomUUID(), identity(rewrite.runId), '局部改写。');
      expect(() => runs.getContinuationContext(identity(rewrite.runId))).toThrowError(
        expect.objectContaining({ code: 'GENERATION_PARTIAL_UNAVAILABLE' }),
      );
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });
});
