import { randomUUID } from 'node:crypto';

import { ConstraintPackageSchema, type SkeletonCandidateOutput } from '@worldforge/contracts';
import { chapterPrompt, getPromptDefinition } from '../../packages/prompts/src/registry.js';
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

const authorPlan: SkeletonCandidateOutput = {
  titleSuggestion: '决战前的诱饵',
  tendency: '克制悬疑',
  beats: [
    {
      beatId: 'match-2',
      order: 2,
      event: '假装失手输掉比赛',
      cause: '使敌人误判真实实力',
      consequence: '敌人派出联络者',
      informationReleased: ['观众看到失手，不能揭露真实实力'],
      characterIntentions: [{ characterId: 'hero', intention: '诱敌而非争胜' }],
      transitionToNext: '从赛场切至隐蔽看台',
    },
    {
      beatId: 'match-1',
      order: 1,
      event: '赛前察觉有人监视',
      cause: '发现熟悉的徽记',
      consequence: '临时改变比赛计划',
      informationReleased: ['只展示徽记'],
      characterIntentions: [{ characterId: 'hero', intention: '辨别监视者身份' }],
    },
  ],
  endingHook: '幕后观察者在暗处收起望远镜',
  risks: ['不得让敌人在本章知道主角真实实力'],
};

describe('完整骨架到正文生成的权威输入', () => {
  it('以作者最新编辑的完整骨架为输入，保留历史版本并绑定实际来源', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const runs = new GenerationRunService(harness.workspace);
      const resolver = new GenerationSourceResolver(harness.workspace, harness.candidates);
      const base = {
        projectId: project.projectId,
        chapterId: chapter.id,
        baseDraftId: draft.draftId,
        baseDraftRevision: draft.revision,
        providerId: 'stub',
        actualModel: 'deterministic-v1',
        supportStatus: 'unverified' as const,
      };
      const run = await runs.create(randomUUID(), {
        ...base,
        runType: 'skeleton',
        promptId: 'worldforge.skeleton',
        promptVersion: 1,
        outputMode: 'structured',
        constraintPackage: constraints(project.projectId, chapter.id, 'skeleton'),
      });
      await runs.markRunning(randomUUID(), { projectId: project.projectId, runId: run.runId });
      const initial = (
        await runs.completeSkeletonCandidates(randomUUID(), {
          projectId: project.projectId,
          runId: run.runId,
          candidates: [
            {
              title: '初稿',
              structuredPayload: { ...authorPlan, endingHook: '旧钩子' },
            },
          ],
        })
      ).candidates[0]!;
      const edited = await harness.candidates.editSkeleton(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        candidateId: initial.candidateId,
        expectedSkeletonRevisionId: initial.skeletonRevisionId,
        structuredPayload: authorPlan,
      });
      const input = {
        sourceType: 'skeleton_candidate' as const,
        selectedSkeletonCandidateId: edited.candidateId,
        acknowledgeStaleSource: false,
      };
      const resolved = resolver.resolveChapter(project.projectId, chapter.id, input);
      expect(resolved.source).toEqual({
        sourceType: 'skeleton_candidate',
        selectedSkeletonCandidateId: edited.candidateId,
        structuredPayload: authorPlan,
      });
      expect(resolved.inputSources).toEqual([
        {
          sourceType: 'skeleton_candidate',
          sourceId: edited.candidateId,
          sourceOrder: 0,
          contentHash: edited.contentHash,
          metadata: {
            acknowledgedStaleSource: false,
            skeletonRevisionId: edited.skeletonRevisionId,
          },
        },
      ]);
      const promptInput = {
        constraintHash: 'b'.repeat(64),
        constraintContext: 'P0：已确认人物设定与历史事实',
        targetLanguage: 'zh-CN',
        source: resolved.source,
        targetCharacters: 3_000,
        styleInstructions: [],
      };
      for (const outputMode of ['text', 'structured'] as const) {
        const bundle = chapterPrompt.build({ ...promptInput, outputMode });
        expect(JSON.parse(bundle.messages[0]!.content)).toEqual({
          source: resolved.source,
          targetLanguage: 'zh-CN',
          targetCharacters: 3_000,
          styleInstructions: [],
          constraints: promptInput.constraintContext,
        });
        expect(bundle.metadata.promptVersion).toBe(2);
      }
      expect(
        chapterPrompt.inputSchema.safeParse({
          ...promptInput,
          outputMode: 'text',
          source: {
            sourceType: 'skeleton_candidate',
            selectedSkeletonCandidateId: edited.candidateId,
            beats: authorPlan.beats.map(({ beatId, event }) => ({ beatId, event })),
          },
        }).success,
      ).toBe(false);
      const historical = getPromptDefinition('worldforge.chapter', 1);
      expect(historical.inputSchema.safeParse({ ...promptInput, outputMode: 'text' }).success).toBe(
        false,
      );
      expect(
        historical.inputSchema.safeParse({
          ...promptInput,
          outputMode: 'text',
          source: {
            sourceType: 'skeleton_candidate',
            selectedSkeletonCandidateId: edited.candidateId,
            beats: authorPlan.beats.map(({ beatId, event }) => ({ beatId, event })),
          },
        }).success,
      ).toBe(true);

      // An author edit during the read-to-write handoff invalidates the already resolved source.
      const latest = await harness.candidates.editSkeleton(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        candidateId: edited.candidateId,
        expectedSkeletonRevisionId: edited.skeletonRevisionId,
        structuredPayload: { ...authorPlan, endingHook: '再次修订的钩子' },
      });
      const chapterRun = {
        ...base,
        runType: 'chapter' as const,
        promptId: chapterPrompt.promptId,
        promptVersion: chapterPrompt.version,
        outputMode: 'text' as const,
        constraintPackage: constraints(project.projectId, chapter.id, 'chapter'),
      };
      await expect(
        runs.create(randomUUID(), { ...chapterRun, inputSources: resolved.inputSources }),
      ).rejects.toMatchObject({ code: 'GENERATION_BASE_CONFLICT' });
      expect(() =>
        resolver.resolveChapter(project.projectId, chapter.id, {
          ...input,
          expectedSkeletonRevisionId: edited.skeletonRevisionId,
        }),
      ).toThrowError(expect.objectContaining({ code: 'GENERATION_SOURCE_STALE' }));
      const current = resolver.resolveChapter(project.projectId, chapter.id, {
        ...input,
        expectedSkeletonRevisionId: latest.skeletonRevisionId,
      });
      const started = await runs.create(randomUUID(), {
        ...chapterRun,
        inputSources: current.inputSources,
      });
      expect(started.promptVersion).toBe(2);
      const persisted = harness.workspace.readProject(project.projectId, (database) =>
        database
          .prepare(
            'SELECT content_hash AS hash, metadata_json AS metadata FROM generation_input_sources WHERE run_id = ?',
          )
          .get(started.runId),
      );
      expect(persisted?.hash).toBe(latest.contentHash);
      expect(JSON.parse(String(persisted?.metadata))).toMatchObject({
        skeletonRevisionId: latest.skeletonRevisionId,
      });
      await runs.markRunning(randomUUID(), {
        projectId: project.projectId,
        runId: started.runId,
      });
      await runs.cancel(
        randomUUID(),
        { projectId: project.projectId, runId: started.runId },
        '赛前，他看到了熟悉的徽记。',
      );
      expect(
        resolver.resolveContinuationChapter(project.projectId, chapter.id, started.runId, {
          sourceType: 'direct_chapter_goal',
          chapterGoal: '继续生成',
        }),
      ).toEqual(current);

      await harness.candidates.discard(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        candidateId: latest.candidateId,
      });
      expect(() =>
        resolver.resolveContinuationChapter(project.projectId, chapter.id, started.runId, {
          sourceType: 'direct_chapter_goal',
          chapterGoal: '继续生成',
        }),
      ).toThrowError(expect.objectContaining({ code: 'GENERATION_SOURCE_INVALID' }));

      expect(
        await harness.drafts.open(randomUUID(), {
          projectId: project.projectId,
          chapterId: chapter.id,
        }),
      ).toMatchObject({
        revision: draft.revision,
        blocks: draft.blocks,
      });
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });
});
