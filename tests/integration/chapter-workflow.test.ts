import { SceneBeatService } from '../../packages/core-service/src/scene-beat.js';
import {
  prepareQueue,
  runQueue,
} from '../../apps/desktop/renderer/src/features/writing/chapter-queue.js';
import { randomUUID } from 'node:crypto';

import {
  ConstraintPackageSchema,
  CoreGenerationOperationSchema,
  GenerationStartInputSchema,
  type GenerationRequest,
  type GenerationStartInput,
  type ProviderSummary,
  type ProseCandidateDocument,
  type ProviderConfig,
  type ProviderEvent,
} from '@worldforge/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChapterWorkflowSession } from '../../apps/desktop/renderer/src/features/writing/chapter-workflow-controller.js';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { contractInput } from '../testkit/strict-test-doubles.js';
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

describe('作者触发的有限创作编排真实服务闭环', () => {
  it('executes the controller through migrated SQLite, runtime, grounded repair and rereview without adopting text', async () => {
    const harness = await createCandidateApplyHarness();
    const tasks = new TaskProtocol();
    const container = createUtilityGenerationServiceContainer(harness.workspace, tasks);
    const { runs } = container.generationServices;
    try {
      scripted.requests.length = 0;
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const projectId = project.projectId;
      const chapterId = chapter.id;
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
      await runs.upsertModelSupport(randomUUID(), projectId, {
        providerId: provider.id,
        model: provider.model,
        taskType: 'chapter',
        promptId: 'worldforge.chapter',
        promptVersion: 2,
        status: 'verified',
        evaluatedAt: '2026-12-30T00:00:00.000Z',
        fixtureSetVersion: 'bounded-workflow-fixture',
        metrics: { structuredSchemaRate: 1 },
        limitations: ['Synthetic local transport only'],
      });
      const getCandidate = (candidateId: string): ProseCandidateDocument => {
        const result = container.candidates.get({ projectId, chapterId, candidateId });
        if (result.candidateType === 'skeleton') throw new Error('Expected prose Candidate');
        return result;
      };
      const published: string[] = [];
      const inputs: GenerationStartInput[] = [];
      const failures: unknown[] = [];
      const success = <T>(data: T) => ({ state: 'success' as const, data });
      const summary: ProviderSummary = { ...provider, credentialConfigured: true };
      const beats = new SceneBeatService(harness.workspace);
      const bridge = contractInput<RendererBridgeAdapter>({
        planning: {
          listStructure: async () => success(harness.structure.list(projectId)),
          listSceneBeats: async (input: { projectId: string; chapterId: string }) =>
            success(beats.list(input)),
        },
        providers: { list: async () => success({ providers: [summary] }) },
        draft: {
          open: async (input: { chapterId: string }) =>
            success(
              await harness.drafts.open(randomUUID(), { projectId, chapterId: input.chapterId }),
            ),
        },
        candidate: {
          get: async (input: { projectId: string; chapterId: string; candidateId: string }) =>
            success(container.candidates.get(input)),
        },
        generation: {
          listRuns: async (input: { projectId: string; chapterId: string }) =>
            success(runs.list(input)),
          getRun: async (_projectId: string, runId: string) =>
            success(runs.get({ projectId, runId })),
          start: async (raw: GenerationStartInput) => {
            const input = GenerationStartInputSchema.parse(raw);
            inputs.push(input);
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
              failures.push(result);
              throw new Error(JSON.stringify(result));
            }
            await container.generationRuntime.waitFor(result.data.run.runId);
            return success({
              ...result.data,
              run: runs.get({ projectId, runId: result.data.run.runId }),
            });
          },
        },
        task: { subscribe: () => () => {} },
      });
      scripted.respond = (request) => {
        if (request.metadata.taskType === 'rewrite') {
          expect(JSON.stringify(request.messages)).toContain(badQuote);
          return { replacement: fixedQuote };
        }
        expect(JSON.stringify(request.messages)).toContain('诱使敌人暴露身份');
        if (request.metadata.promptId === 'worldforge.chapter')
          return {
            blocks: [
              {
                temporaryId: 'one',
                type: 'paragraph',
                content: opening + badQuote + ending,
                beatId,
              },
              { temporaryId: 'two', type: 'paragraph', content: '尚未写入正文的第二段。' },
            ],
          };
        expect(request.metadata.promptId).toBe('worldforge.candidate-review');
        const payload = JSON.parse(request.messages[0]!.content);
        const candidate = getCandidate(published.at(-1)!);
        if (candidate.blocks[0]!.text.includes(fixedQuote)) return { issues: [] };
        return {
          issues: [
            {
              type: 'semantic.character_motivation',
              severity: 'high',
              candidateBlockId: candidate.blocks[0]!.candidateBlockId,
              quote: badQuote,
              rationale: '作者安排主动示弱，文本却写成实力不足。',
              suggestion: '保持主动诱敌，修改这句原因。',
              confidence: 0.95,
              evidenceIds: [
                candidate.blocks[0]!.candidateBlockId,
                payload.selectedPlans[0].evidenceId,
              ],
            },
          ],
        };
      };
      const session = new ChapterWorkflowSession({
        bridge,
        projectId,
        chapterId,
        provider: summary,
        flush: async () => true,
        onChange: () => {},
        onCandidate: (id) => published.push(id),
      });
      await session.start(
        {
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
        },
        1,
      );
      expect(failures).toEqual([]);
      expect(session.snapshot.status, JSON.stringify(session.snapshot)).toBe('review');
      expect(inputs.map((input) => input.intent.runType)).toEqual([
        'chapter',
        'validate',
        'rewrite',
        'validate',
      ]);
      const recorded = runs
        .list({ projectId, chapterId })
        .runs.filter((run) => run.chapterWorkflow);
      expect(recorded).toHaveLength(4);
      expect(new Set(recorded.map((run) => run.chapterWorkflow!.workflowId)).size).toBe(1);
      expect(recorded.map((run) => run.chapterWorkflow!.requestIndex).sort()).toEqual([1, 2, 3, 4]);
      const original = getCandidate(published[0]!);
      const result = getCandidate(published.at(-1)!);
      expect(result.candidateId).not.toBe(original.candidateId);
      expect(original.blocks[0]!.text).toBe(opening + badQuote + ending);
      expect(result.blocks.map((block) => block.text)).toEqual([
        opening + fixedQuote + ending,
        original.blocks[1]!.text,
      ]);
      expect(result.semanticReview).toMatchObject({ freshness: 'current', issues: [] });
      expect((await harness.drafts.open(randomUUID(), { projectId, chapterId })).blocks).toEqual(
        draft.blocks,
      );
      expect(scripted.requests).toHaveLength(4);

      // A failed review still consumes its own phase budget. A forged client
      // cannot borrow unused repair calls for another review.
      scripted.requests.length = 0;
      scripted.respond = (request) =>
        request.metadata.promptId === 'worldforge.chapter'
          ? { blocks: [{ temporaryId: 'only', type: 'paragraph', content: '他故意慢了半拍。' }] }
          : { invalidReview: true };
      const retry = new ChapterWorkflowSession({
        bridge,
        projectId,
        chapterId,
        provider: summary,
        flush: async () => true,
        onChange: () => {},
        onCandidate: (id) => published.push(id),
      });
      await retry.start(
        {
          runType: 'chapter',
          source: { sourceType: 'direct_chapter_goal', chapterGoal: '故意示弱' },
          targetCharacters: 200,
          targetLanguage: 'zh-CN',
          styleInstructions: [],
        },
        1,
      );
      await retry.resume(retry.snapshot.runs);
      expect(retry.snapshot.runs.map((run) => run.status)).toEqual([
        'succeeded',
        'failed',
        'failed',
      ]);
      const attempted = inputs.at(-1)!;
      const overBudget = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        CoreGenerationOperationSchema.parse({
          operation: 'ai.startGeneration',
          provider,
          credential: null,
          input: {
            ...attempted,
            chapterWorkflow: { ...attempted.chapterWorkflow!, requestIndex: 4 },
          },
        }),
      );
      expect(overBudget.ok).toBe(false);
      expect(scripted.requests).toHaveLength(3);
      const failedWorkflow = runs
        .list({ projectId, chapterId })
        .runs.filter(
          (run) => run.chapterWorkflow?.workflowId === attempted.chapterWorkflow!.workflowId,
        );
      expect(failedWorkflow).toHaveLength(3);
      expect(getCandidate(retry.snapshot.candidateId!).blocks[0]!.text).toBe('他故意慢了半拍。');
      // Exercise the same queue as the renderer, with only the provider transport stubbed.
      const structure = await harness.structure.createChapter(randomUUID(), {
        projectId,
        volumeId: chapter.volumeId,
        title: '再试',
      });
      const other = structure.volumes[0]!.chapters[1]!;
      for (const c of [chapter, other]) {
        await beats.create(randomUUID(), {
          projectId,
          chapterId: c.id,
          title: c.title,
          goal: '试探',
          coreConflict: '隐瞒身份',
          expectedResult: '取得信任',
          beatType: 'turn',
          wordTargetPercent: 100,
          required: true,
          characterIds: [],
          locationIds: [],
          plotNodeId: null,
          viewpoint: 'observer',
        });
      }
      const queueInput = {
        bridge,
        projectId,
        chapterId,
        providers: [summary],
        currentProviderId: provider.id,
        disabled: false,
        flush: async () => true,
        onBusy: vi.fn(),
        onRefresh: async () => undefined,
        onCandidate: vi.fn(),
        onRun: vi.fn(),
        intent: {
          runType: 'chapter' as const,
          source: { sourceType: 'direct_chapter_goal' as const, chapterGoal: '只按各章场景' },
          targetCharacters: 200,
          targetLanguage: 'zh-CN',
          styleInstructions: [],
        },
      };
      const plan = await prepareQueue(queueInput, 2, summary);
      plan.queue.carryPrevious = true;
      const remaining = [...plan.queue.entries];
      scripted.requests.length = 0;
      scripted.respond = (request) =>
        request.metadata.promptId === 'worldforge.chapter'
          ? {
              blocks: [
                {
                  temporaryId: 'one',
                  type: 'paragraph',
                  content: '他悄悄藏好了信物。',
                  beatId: remaining.shift()!.scenes[0]!.id,
                },
              ],
            }
          : { issues: [] };
      const messages: string[] = [];
      await runQueue(queueInput, plan, new AbortController().signal, (m) => messages.push(m));
      expect(messages.at(-1), JSON.stringify({ messages, failures })).toContain('队列复审完成');
      expect(scripted.requests).toHaveLength(4);
      expect(scripted.requests[0]!.messages[0]!.content).not.toContain('previousCandidateExcerpt');
      expect(JSON.parse(scripted.requests[2]!.messages[0]!.content)).toMatchObject({
        previousCandidateExcerpt: '他悄悄藏好了信物。',
      });
      const queued = plan.queue.entries.map((entry) => {
        const review = runs
          .list({ projectId, chapterId: entry.chapterId })
          .runs.find(
            (r) =>
              r.chapterWorkflow?.workflowId === entry.workflowId &&
              r.chapterWorkflow.phase === 'review',
          )!;
        return {
          projectId,
          chapterId: entry.chapterId,
          candidateId: review.chapterWorkflow!.sourceCandidateId!,
        };
      });
      const freshness = () => {
        const candidate = container.candidates.get(queued[1]!);
        return candidate.candidateType === 'skeleton'
          ? undefined
          : candidate.semanticReview?.freshness;
      };
      expect(freshness()).toBe('current');
      await runQueue(queueInput, plan, new AbortController().signal, (m) => messages.push(m));
      expect(scripted.requests).toHaveLength(4);
      await container.candidates.discard(randomUUID(), queued[0]!);
      expect(freshness()).toBe('stale');
      await container.candidates.discard(randomUUID(), queued[1]!);
      const interrupted = await prepareQueue(queueInput, 2, summary);
      const successResponse = scripted.respond;
      scripted.respond = () => ({ invalid: true });
      await runQueue(queueInput, interrupted, new AbortController().signal, () => {});
      const failed = runs
        .list({ projectId, chapterId })
        .runs.find(
          (r) => r.chapterWorkflow?.workflowId === interrupted.queue.entries[0]!.workflowId,
        )!;
      expect(failed.status).toBe('failed');
      const standalone = await prepareQueue(queueInput, 1, summary, undefined, failed.runId);
      remaining.push(standalone.queue.entries[0]!);
      scripted.respond = successResponse;
      scripted.requests.length = 0;
      await runQueue(queueInput, standalone, new AbortController().signal, (m) => messages.push(m));
      expect(messages.at(-1), JSON.stringify({ messages, failures })).toContain('队列复审完成');
      expect(scripted.requests).toHaveLength(2);
      const duplicate = await prepareQueue(queueInput, 1, summary, undefined, failed.runId);
      await runQueue(queueInput, duplicate, new AbortController().signal, () => {});
      expect(scripted.requests).toHaveLength(2);
      expect((await harness.drafts.open(randomUUID(), { projectId, chapterId })).blocks).toEqual(
        draft.blocks,
      );
    } finally {
      tasks.close();
      await closeCandidateApplyHarness(harness);
    }
  });
});
