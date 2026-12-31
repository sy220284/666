import { createHash, randomUUID } from 'node:crypto';

import {
  ConstraintPackageSchema,
  CoreGenerationOperationSchema,
  GenerationStartInputSchema,
  type GenerationRequest,
  type GenerationIntent,
  type ProseCandidateDocument,
  type ProviderConfig,
  type ProviderEvent,
} from '@worldforge/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TaskProtocol } from '../../packages/core-service/src/task-protocol.js';
import { createUtilityGenerationServiceContainer } from '../../packages/core-service/src/utility-generation-service-container.js';
import { executeGenerationOperation } from '../../packages/core-service/src/utility-generation-router.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

const scripted = vi.hoisted(() => ({
  requests: [] as GenerationRequest[],
  respond: (_request: GenerationRequest): unknown => {
    throw new Error('No deterministic response prepared');
  },
}));

// Only transport is substituted. The real production router, task protocol,
// generation lifecycle, persistence, constraints, repair and Candidate reader run.
vi.mock('../../packages/core-service/src/provider-adapter-runtime.js', () => ({
  createProviderAdapter: () => ({
    async *generate(request: GenerationRequest): AsyncIterable<ProviderEvent> {
      scripted.requests.push(request);
      yield { type: 'connected' };
      yield { type: 'delta', text: JSON.stringify(scripted.respond(request)) };
      yield { type: 'completed' };
    },
  }),
}));

afterEach(cleanupCandidateApplyDirectories);

const provider: ProviderConfig = {
  id: 'local-writer',
  name: '确定性本地模型',
  protocol: 'openai_compatible',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'writer',
  credentialRef: null,
  timeoutMs: 30_000,
  options: {},
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};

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

function sha(value: string) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

describe('M13 创作建议稿复审和精准返修全链路', () => {
  it('checks the captured author plan, repairs exactly one quoted span, rechecks and leaves the authoritative draft intact', async () => {
    const harness = await createCandidateApplyHarness();
    const tasks = new TaskProtocol();
    const container = createUtilityGenerationServiceContainer(harness.workspace, tasks);
    const { runs } = container.generationServices;
    try {
      scripted.requests.length = 0;
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const projectId = project.projectId;
      const chapterId = chapter.id;
      await container.generationServices.longform.updateSettings(randomUUID(), {
        projectId,
        authority: 'author',
        expectedUpdatedAt: null,
        settings: {
          schemaVersion: 1,
          activeStyleProfileId: null,
          styleProfiles: [],
          taskRoutes: (
            [
              { taskType: 'chapter', temperature: 0.8, maxOutputTokens: 8192 },
              { taskType: 'validate', temperature: 0.1, maxOutputTokens: 4096 },
              { taskType: 'rewrite', temperature: 0.5, maxOutputTokens: 2048 },
            ] as const
          ).map(({ taskType, temperature, maxOutputTokens }) => ({
            taskType,
            primaryProviderId: provider.id,
            fallbackProviderIds: [],
            minimumSupport: 'unverified',
            parameters: { temperature, maxOutputTokens },
          })),
        },
      });
      const identity = {
        projectId,
        chapterId,
        baseDraftId: draft.draftId,
        baseDraftRevision: draft.revision,
      };
      const runBase = {
        ...identity,
        outputMode: 'structured' as const,
        providerId: provider.id,
        actualModel: provider.model,
        supportStatus: 'unverified' as const,
      };
      const beatId = randomUUID();
      const skeletonRun = await runs.create(randomUUID(), {
        ...runBase,
        runType: 'skeleton',
        promptId: 'worldforge.skeleton',
        promptVersion: 1,
        constraintPackage: constraints(projectId, chapterId, 'skeleton'),
      });
      await runs.markRunning(randomUUID(), { projectId, runId: skeletonRun.runId });
      const skeleton = (
        await runs.completeSkeletonCandidates(randomUUID(), {
          projectId,
          runId: skeletonRun.runId,
          candidates: [
            {
              title: '试探敌人',
              structuredPayload: {
                tendency: '克制悬疑',
                endingHook: '看台的观察者收起望远镜',
                risks: ['不得让对手知晓主角真正实力'],
                beats: [
                  {
                    beatId,
                    order: 1,
                    event: '主角故意输掉比赛',
                    cause: '诱使敌人暴露身份',
                    consequence: '观察者现身',
                    informationReleased: ['只能表现主动示弱'],
                    characterIntentions: [{ characterId: 'hero', intention: '引蛇出洞而非争胜' }],
                  },
                ],
              },
            },
          ],
        })
      ).candidates[0]!;
      const badQuote = '他实力不济，只能认输。';
      const fixedQuote = '他故意露出破绽，佯装不敌认输。';
      const opening = '铜锣响起。';
      const ending = '看台的观察者收起望远镜。';
      const start = async (intent: GenerationIntent) => {
        const input = GenerationStartInputSchema.parse({
          ...identity,
          providerId: provider.id,
          intent,
        });
        const operation = CoreGenerationOperationSchema.parse({
          operation: 'ai.startGeneration',
          input,
          provider,
          credential: null,
        });
        const result = await executeGenerationOperation(
          container.generationServices,
          randomUUID(),
          operation,
        );
        if (!result.ok || result.operation !== 'ai.startGeneration') {
          throw new Error(JSON.stringify(result));
        }
        await container.generationRuntime.waitFor(result.data.run.runId);
        return runs.get({ projectId, runId: result.data.run.runId });
      };

      // Seed a verified profile for this deterministic fixture only so the
      // actual router executes its structured chapter completion path.
      await runs.upsertModelSupport(randomUUID(), projectId, {
        providerId: provider.id,
        model: provider.model,
        taskType: 'chapter',
        promptId: 'worldforge.chapter',
        promptVersion: 2,
        status: 'verified',
        evaluatedAt: '2026-12-30T00:00:00.000Z',
        fixtureSetVersion: 'm13-closed-loop-fixture',
        metrics: { structuredSchemaRate: 1 },
        limitations: ['Synthetic deterministic fixture only'],
      });
      scripted.respond = (request) => {
        expect(request.metadata.promptId).toBe('worldforge.chapter');
        expect(request.structuredOutput).toBeDefined();
        expect(JSON.stringify(request.messages)).toContain('诱使敌人暴露身份');
        return {
          blocks: [
            { temporaryId: 'one', type: 'paragraph', content: opening + badQuote + ending, beatId },
            { temporaryId: 'two', type: 'paragraph', content: '尚未写入正文的第二段。' },
          ],
        };
      };
      const chapterRun = await start({
        runType: 'chapter',
        source: {
          sourceType: 'skeleton_candidate',
          selectedSkeletonCandidateId: skeleton.candidateId,
          expectedSkeletonRevisionId: skeleton.skeletonRevisionId,
          acknowledgeStaleSource: false,
        },
        targetLanguage: 'zh-CN',
        targetCharacters: 200,
        styleInstructions: [],
      });
      expect(chapterRun.status, JSON.stringify(chapterRun)).toBe('succeeded');
      const original = chapterRun.resultRefs.find((item) => item.resultType === 'candidate');
      expect(original).toBeDefined();
      const getCandidate = (candidateId: string): ProseCandidateDocument => {
        const result = container.candidates.get({ projectId, chapterId, candidateId });
        if (result.candidateType === 'skeleton') throw new Error('Expected prose Candidate');
        return result;
      };

      const bad = getCandidate(original!.resultId);
      // Exact values in the model reply come from the actual serialized prompt,
      // rather than a hard-coded id. A source not present in the input fails.
      scripted.respond = (request) => {
        expect(request.metadata.promptId).toBe('worldforge.candidate-review');
        const payload = JSON.parse(request.messages[0]!.content);
        expect(JSON.stringify(payload)).toContain('诱使敌人暴露身份');
        const plan = payload.selectedPlans[0];
        expect(plan.evidenceId).toBeTruthy();
        return {
          issues: [
            {
              type: 'semantic.character_motivation',
              severity: 'high',
              candidateBlockId: bad.blocks[0]!.candidateBlockId,
              quote: badQuote,
              rationale: '作者计划为主动示弱，建议稿写成实力不足。',
              suggestion: '保持主角主动诱敌。',
              confidence: 0.95,
              evidenceIds: [bad.blocks[0]!.candidateBlockId, plan.evidenceId],
            },
          ],
        };
      };
      const reviewRun = await start({
        runType: 'validate',
        sourceCandidateId: bad.candidateId,
        expectedCandidateHash: bad.contentHash,
      });
      expect(reviewRun.status, JSON.stringify(reviewRun)).toBe('succeeded');
      const reviewed = getCandidate(bad.candidateId);
      expect(reviewed.semanticReview).toMatchObject({
        candidateId: bad.candidateId,
        candidateHash: bad.contentHash,
        freshness: 'current',
        issues: [
          {
            quote: badQuote,
            rangeHint: { start: opening.length, end: opening.length + badQuote.length },
          },
        ],
      });
      const issue = reviewed.semanticReview!.issues[0]!;
      const first = reviewed.blocks[0]!;
      scripted.respond = (request) => {
        expect(request.metadata.taskType).toBe('rewrite');
        expect(JSON.stringify(request.messages)).toContain(badQuote);
        return { replacement: fixedQuote };
      };
      const repairRun = await start({
        runType: 'rewrite',
        scope: {
          scopeType: 'candidate_selection',
          anchor: {
            candidateId: reviewed.candidateId,
            expectedCandidateHash: reviewed.contentHash,
            candidateBlockId: first.candidateBlockId,
            expectedBlockHash: first.contentHash,
            selectionStart: issue.rangeHint!.start,
            selectionEnd: issue.rangeHint!.end,
            selectedTextHash: sha(badQuote),
          },
        },
        instruction: issue.suggestion,
        targetLanguage: 'zh-CN',
      });
      expect(repairRun.status, JSON.stringify(repairRun)).toBe('succeeded');
      const ref = repairRun.resultRefs.find((item) => item.resultType === 'candidate');
      expect(ref).toBeDefined();
      const repaired = getCandidate(ref!.resultId);
      expect(repaired.candidateId).not.toBe(reviewed.candidateId);
      expect(repaired.candidateType).toBe('full');
      expect(repaired.blocks.map((block) => block.text)).toEqual([
        opening + fixedQuote + ending,
        bad.blocks[1]!.text,
      ]);
      expect(getCandidate(bad.candidateId).blocks).toEqual(bad.blocks);
      expect(repaired.semanticReview).toBeUndefined();

      scripted.respond = (request) => {
        expect(request.metadata.promptId).toBe('worldforge.candidate-review');
        const serialized = JSON.stringify(request.messages);
        expect(serialized).toContain('诱使敌人暴露身份');
        expect(serialized).toContain(fixedQuote);
        return { issues: [] };
      };
      const secondReview = await start({
        runType: 'validate',
        sourceCandidateId: repaired.candidateId,
        expectedCandidateHash: repaired.contentHash,
      });
      expect(secondReview.status, JSON.stringify(secondReview)).toBe('succeeded');
      expect(getCandidate(repaired.candidateId).semanticReview).toMatchObject({
        candidateId: repaired.candidateId,
        candidateHash: repaired.contentHash,
        freshness: 'current',
        issues: [],
      });
      expect((await harness.drafts.open(randomUUID(), { projectId, chapterId })).blocks).toEqual(
        draft.blocks,
      );
      expect(scripted.requests).toHaveLength(4);
      expect(
        scripted.requests.map(({ metadata, temperature, maxOutputTokens }) => ({
          taskType: metadata.taskType,
          temperature,
          maxOutputTokens,
        })),
      ).toEqual([
        { taskType: 'chapter', temperature: 0.8, maxOutputTokens: 8192 },
        { taskType: 'validate', temperature: 0.1, maxOutputTokens: 4096 },
        { taskType: 'rewrite', temperature: 0.5, maxOutputTokens: 2048 },
        { taskType: 'validate', temperature: 0.1, maxOutputTokens: 4096 },
      ]);
    } finally {
      tasks.close();
      await closeCandidateApplyHarness(harness);
    }
  });
});
