import { randomUUID } from 'node:crypto';

import { ConstraintPackageSchema, type SkeletonCandidateOutput } from '@worldforge/contracts';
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

function constraints(projectId: string, chapterId: string, taskType: 'skeleton' | 'chapter') {
  return ConstraintPackageSchema.parse({
    projectId,
    chapterId,
    taskType,
    snapshotSource: 'fallback_live_query',
    sections: { P0: [], P1: [], P2: [], P3: [], P4: [] },
    sourceVersionIds: [],
    estimatedTokens: 0,
    budget: { maxInputTokens: 32_768, safetyMarginTokens: 2_048, usableTokens: 30_720 },
    contentHash: 'a'.repeat(64),
    constraintHash: 'b'.repeat(64),
    trimLog: [],
    conflicts: [],
  });
}

describe('采用前核对生成稿与原计划的结构关联', () => {
  it('uses the exact selected revision, distinguishes missing links from text-only uncertainty and never modifies the draft', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const projectId = project.projectId;
      const chapterId = chapter.id;
      const runs = new GenerationRunService(harness.workspace);
      const resolver = new GenerationSourceResolver(harness.workspace, harness.candidates);
      const firstBeat = randomUUID();
      const secondBeat = randomUUID();
      const plan: SkeletonCandidateOutput = {
        tendency: '悬疑',
        endingHook: '幕后观察者收起望远镜。',
        risks: [],
        beats: [
          {
            beatId: firstBeat,
            order: 1,
            event: '发现徽记',
            cause: '观察看台',
            consequence: '改变计划',
            informationReleased: [],
            characterIntentions: [],
          },
          {
            beatId: secondBeat,
            order: 2,
            event: '故意输掉比赛',
            cause: '诱敌',
            consequence: '观察者现身',
            informationReleased: [],
            characterIntentions: [],
          },
          {
            beatId: 'free-form-legacy',
            order: 3,
            event: '不揭露实力',
            cause: '保守秘密',
            consequence: '等待下一步',
            informationReleased: [],
            characterIntentions: [],
          },
        ],
      };
      const base = {
        projectId,
        chapterId,
        baseDraftId: draft.draftId,
        baseDraftRevision: draft.revision,
        providerId: 'stub',
        actualModel: 'deterministic-v1',
        supportStatus: 'unverified' as const,
      };
      const skeletonRun = await runs.create(randomUUID(), {
        ...base,
        runType: 'skeleton',
        promptId: 'worldforge.skeleton',
        promptVersion: 1,
        outputMode: 'structured',
        constraintPackage: constraints(projectId, chapterId, 'skeleton'),
      });
      await runs.markRunning(randomUUID(), { projectId, runId: skeletonRun.runId });
      const skeleton = (
        await runs.completeSkeletonCandidates(randomUUID(), {
          projectId,
          runId: skeletonRun.runId,
          candidates: [{ title: '原计划', structuredPayload: plan }],
        })
      ).candidates[0]!;
      const source = resolver.resolveChapter(projectId, chapterId, {
        sourceType: 'skeleton_candidate',
        selectedSkeletonCandidateId: skeleton.candidateId,
        acknowledgeStaleSource: false,
      });
      const generate = async (outputMode: 'text' | 'structured') => {
        const run = await runs.create(randomUUID(), {
          ...base,
          runType: 'chapter',
          promptId: 'worldforge.chapter',
          promptVersion: 2,
          outputMode,
          constraintPackage: constraints(projectId, chapterId, 'chapter'),
          inputSources: source.inputSources,
        });
        await runs.markRunning(randomUUID(), { projectId, runId: run.runId });
        return (
          await runs.completeProseCandidate(randomUUID(), {
            projectId,
            runId: run.runId,
            title: '章节建议稿',
            candidateType: 'full',
            completeness: 'complete',
            blocks: [
              {
                blockType: 'paragraph',
                text: '他在看台上发现了那个徽记。',
                ...(outputMode === 'structured' ? { beatId: firstBeat } : {}),
              },
            ],
          })
        ).candidate.candidateId;
      };
      const structuredId = await generate('structured');
      const textId = await generate('text');
      await harness.candidates.editSkeleton(randomUUID(), {
        projectId,
        chapterId,
        candidateId: skeleton.candidateId,
        expectedSkeletonRevisionId: skeleton.skeletonRevisionId,
        structuredPayload: { ...plan, beats: [plan.beats[0]!] },
      });
      const structured = harness.candidates.get({
        projectId,
        chapterId,
        candidateId: structuredId,
      });
      expect(structured).toMatchObject({
        structureReview: {
          planSource: 'selected_skeleton',
          outputMode: 'structured',
          beats: [
            { beatId: firstBeat, state: 'linked' },
            { beatId: secondBeat, state: 'missing_link' },
            { beatId: 'free-form-legacy', state: 'unknown' },
          ],
        },
      });
      const preview = await harness.candidateApply.previewProgressively(randomUUID(), {
        projectId,
        chapterId,
        candidateId: structuredId,
      });
      expect(preview.candidate).toEqual(structured);
      const text = harness.candidates.get({ projectId, chapterId, candidateId: textId });
      expect(text).toMatchObject({
        structureReview: {
          planSource: 'selected_skeleton',
          outputMode: 'text',
          beats: [
            { beatId: firstBeat, state: 'unknown' },
            { beatId: secondBeat, state: 'unknown' },
            { beatId: 'free-form-legacy', state: 'unknown' },
          ],
        },
      });
      const current = await harness.drafts.open(randomUUID(), { projectId, chapterId });
      expect(current.revision).toBe(draft.revision);
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });
});
