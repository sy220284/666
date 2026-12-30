import { createHash, randomUUID } from 'node:crypto';
import { ConstraintPackageSchema, type CandidateRewriteAnchor } from '@worldforge/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { GenerationRunService } from '../../packages/core-service/src/generation-run.js';
import { GenerationSourceResolver } from '../../packages/core-service/src/generation-source-resolver.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

afterEach(cleanupCandidateApplyDirectories);
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('Candidate point repair', () => {
  it('preserves exact surrounding text, block identity and beat links while creating a separate pending Candidate', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const identity = { projectId: project.projectId, chapterId: chapter.id };
      const resolver = new GenerationSourceResolver(harness.workspace, harness.candidates);
      const runs = new GenerationRunService(harness.workspace);
      const initial = await harness.candidates.createFixture(randomUUID(), {
        ...identity,
        draftId: draft.draftId,
        baseDraftRevision: draft.revision,
        candidateType: 'full',
        completeness: 'complete',
        title: '第一稿',
        blocks: [
          {
            logicalBlockId: draft.blocks[0]!.logicalBlockId,
            blockType: 'paragraph',
            text: '雪夜🌨，他毫无理由地离开。窗外依旧风雪。',
            attributes: {},
            beatId: randomUUID(),
          },
          {
            logicalBlockId: draft.blocks[1]!.logicalBlockId,
            blockType: 'paragraph',
            text: '原样保留的下一段。',
            attributes: {},
            beatId: randomUUID(),
          },
        ],
      });
      if (initial.candidateType === 'skeleton') throw new Error('Expected a prose Candidate.');
      const selected = initial.blocks[0]!;
      const fragment = '毫无理由地离开';
      const anchor: CandidateRewriteAnchor = {
        candidateId: initial.candidateId,
        expectedCandidateHash: initial.contentHash,
        candidateBlockId: selected.candidateBlockId,
        expectedBlockHash: selected.contentHash,
        selectionStart: selected.text.indexOf(fragment),
        selectionEnd: selected.text.indexOf(fragment) + fragment.length,
        selectedTextHash: hash(fragment),
      };
      const resolve = (repairAnchor: CandidateRewriteAnchor) =>
        resolver.resolveRewrite(
          identity.projectId,
          identity.chapterId,
          draft.draftId,
          draft.revision,
          { scopeType: 'candidate_selection', anchor: repairAnchor },
        );
      expect(() => resolve({ ...anchor, expectedCandidateHash: 'a'.repeat(64) })).toThrowError(
        expect.objectContaining({ code: 'GENERATION_SOURCE_STALE' }),
      );
      expect(() => resolve({ ...anchor, expectedBlockHash: 'a'.repeat(64) })).toThrowError(
        expect.objectContaining({ code: 'GENERATION_SOURCE_STALE' }),
      );
      expect(() => resolve({ ...anchor, selectedTextHash: 'a'.repeat(64) })).toThrowError(
        expect.objectContaining({ code: 'GENERATION_SOURCE_STALE' }),
      );
      expect(() =>
        resolve({ ...anchor, selectionStart: selected.text.indexOf('🌨') + 1 }),
      ).toThrowError(expect.objectContaining({ code: 'GENERATION_SOURCE_INVALID' }));
      const repair = resolve(anchor);
      expect(repair.sourceText).toBe(fragment);
      expect(repair.inputSources[0]).toMatchObject({
        sourceType: 'candidate',
        sourceId: initial.candidateId,
        contentHash: initial.contentHash,
        metadata: { repairRange: anchor },
      });
      const blocks = repair.buildBlocks('为了掩护同伴而离开');
      const createRun = () =>
        runs.create(randomUUID(), {
          ...identity,
          baseDraftId: draft.draftId,
          baseDraftRevision: draft.revision,
          providerId: 'stub',
          actualModel: 'deterministic-v1',
          supportStatus: 'unverified',
          runType: 'rewrite',
          promptId: 'worldforge.rewrite',
          promptVersion: 2,
          outputMode: 'structured',
          constraintPackage: ConstraintPackageSchema.parse({
            ...identity,
            taskType: 'rewrite',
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
          inputSources: repair.inputSources,
        });
      const run = await createRun();
      await runs.markRunning(randomUUID(), { projectId: identity.projectId, runId: run.runId });
      const complete = (candidateBlocks: typeof blocks) =>
        runs.completeProseCandidate(randomUUID(), {
          projectId: identity.projectId,
          runId: run.runId,
          candidateType: repair.candidateType!,
          completeness: 'complete',
          title: '返修稿',
          blocks: candidateBlocks,
          sourceMappings: repair.sourceMappings,
        });
      await expect(
        complete([blocks[0]!, { ...blocks[1]!, text: '未授权改动' }]),
      ).rejects.toMatchObject({
        code: 'GENERATION_BASE_CONFLICT',
      });
      await expect(
        complete([{ ...blocks[0]!, text: '未经授权改动句首。' }, blocks[1]!]),
      ).rejects.toMatchObject({
        code: 'GENERATION_BASE_CONFLICT',
      });
      await expect(complete([{ ...blocks[0]!, beatId: null }, blocks[1]!])).rejects.toMatchObject({
        code: 'GENERATION_BASE_CONFLICT',
      });
      const repaired = (await complete(blocks)).candidate;
      if (repaired.candidateType === 'skeleton') throw new Error('Expected prose Candidate.');
      expect(repaired.candidateId).not.toBe(initial.candidateId);
      expect(repaired.status).toBe('pending');
      expect(repaired.candidateType).toBe('full');
      expect(repaired.blocks[0]).toMatchObject({
        logicalBlockId: selected.logicalBlockId,
        beatId: selected.beatId,
        text: '雪夜🌨，他为了掩护同伴而离开。窗外依旧风雪。',
      });
      const unaffected = initial.blocks[1]!;
      expect(repaired.blocks[1]).toEqual({
        ...unaffected,
        candidateBlockId: repaired.blocks[1]!.candidateBlockId,
      });
      expect(harness.candidates.get({ ...identity, candidateId: initial.candidateId })).toEqual(
        initial,
      );
      expect(await harness.drafts.open(randomUUID(), identity)).toMatchObject({
        revision: draft.revision,
        blocks: draft.blocks,
      });

      const pending = await createRun();
      await runs.markRunning(randomUUID(), { projectId: identity.projectId, runId: pending.runId });
      await harness.candidates.discard(randomUUID(), {
        ...identity,
        candidateId: initial.candidateId,
      });
      await expect(createRun()).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });
      await expect(
        runs.completeProseCandidate(randomUUID(), {
          projectId: identity.projectId,
          runId: pending.runId,
          candidateType: repair.candidateType!,
          completeness: 'complete',
          title: '逾期返修',
          blocks,
          sourceMappings: repair.sourceMappings,
        }),
      ).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });
  it('rejects a locked Draft block and a Candidate from an earlier Draft revision', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const identity = { projectId: project.projectId, chapterId: chapter.id };
      const resolver = new GenerationSourceResolver(harness.workspace, harness.candidates);
      const first = draft.blocks[0]!;
      const lockedDraft = await harness.drafts.applyPatch(randomUUID(), {
        ...identity,
        draftId: draft.draftId,
        baseRevision: draft.revision,
        operations: [
          {
            type: 'set-lock',
            logicalBlockId: first.logicalBlockId,
            expectedHash: first.contentHash!,
            locked: true,
          },
        ],
      });
      const candidate = await harness.candidates.createFixture(randomUUID(), {
        ...identity,
        draftId: draft.draftId,
        baseDraftRevision: lockedDraft.revision,
        candidateType: 'full',
        completeness: 'complete',
        title: '锁定稿',
        blocks: [
          {
            logicalBlockId: first.logicalBlockId,
            blockType: first.blockType,
            text: first.text,
            attributes: first.attributes,
          },
        ],
      });
      if (candidate.candidateType === 'skeleton') throw new Error('Expected prose Candidate.');
      const selected = candidate.blocks[0]!;
      const anchor = {
        candidateId: candidate.candidateId,
        expectedCandidateHash: candidate.contentHash,
        candidateBlockId: selected.candidateBlockId,
        expectedBlockHash: selected.contentHash,
        selectionStart: 0,
        selectionEnd: selected.text.length,
        selectedTextHash: hash(selected.text),
      };
      const resolve = (baseRevision: number) =>
        resolver.resolveRewrite(
          identity.projectId,
          identity.chapterId,
          draft.draftId,
          baseRevision,
          { scopeType: 'candidate_selection', anchor },
        );
      expect(() => resolve(lockedDraft.revision)).toThrowError(
        expect.objectContaining({ code: 'GENERATION_SOURCE_LOCKED' }),
      );
      const unlocked = await harness.drafts.applyPatch(randomUUID(), {
        ...identity,
        draftId: draft.draftId,
        baseRevision: lockedDraft.revision,
        operations: [
          {
            type: 'set-lock',
            logicalBlockId: first.logicalBlockId,
            expectedHash: first.contentHash!,
            locked: false,
          },
        ],
      });
      expect(() => resolve(unlocked.revision)).toThrowError(
        expect.objectContaining({ code: 'GENERATION_SOURCE_STALE' }),
      );
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });
});
