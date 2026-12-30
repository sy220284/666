import { randomUUID } from 'node:crypto';

import {
  CoreGenerationOperationSchema,
  type GenerationRequest,
  type ProviderConfig,
  type ProviderEvent,
} from '@worldforge/contracts';
import { getPromptDefinition } from '../../packages/prompts/src/registry.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TaskProtocol } from '../../packages/core-service/src/task-protocol.js';
import { createUtilityGenerationServiceContainer } from '../../packages/core-service/src/utility-generation-service-container.js';
import { executeGenerationOperation } from '../../packages/core-service/src/utility-generation-router.js';
import {
  cleanupContinuityHarnesses,
  closeContinuityHarness,
  createContinuityHarness,
  seedContinuity,
} from './continuity-hardening-harness.js';

const scripted = vi.hoisted(() => ({
  mode: 'valid' as 'valid' | 'forged' | 'duplicate' | 'planned' | 'legacy',
  requests: [] as GenerationRequest[],
}));

vi.mock('../../packages/core-service/src/provider-adapter-runtime.js', () => ({
  createProviderAdapter: () => ({
    async *generate(request: GenerationRequest): AsyncIterable<ProviderEvent> {
      scripted.requests.push(request);
      const input = JSON.parse(request.messages[0]!.content);
      const constraint = String(input.constraints);
      const evidenceId = constraint.match(/evidenceId: (entity:[^\n]+)/u)?.[1];
      const plannedId = constraint.match(/evidenceId: (chapter:[^\n]+)/u)?.[1];
      if (!evidenceId || !plannedId) throw new Error('No real constraint references available.');
      const routes = ['夜间等待通行证', '争取城门卫士帮助'];
      const candidates = routes.map((route, index) => {
        const choice = scripted.mode === 'duplicate' ? routes[0]! : route;
        const beatId = `route-${index}`;
        const legacy = {
          titleSuggestion: choice,
          tendency: '悬疑',
          beats: [
            {
              beatId,
              order: 1,
              event: choice,
              cause: '夜间城门关闭',
              consequence: index === 0 ? '等天亮后进入' : '卫士要求交换条件',
              informationReleased: ['只告诉读者城门关闭'],
              characterIntentions: [{ characterId: 'hero', intention: '安全入城' }],
            },
          ],
          endingHook: '城中传来号角声',
          risks: [],
        };
        if (scripted.mode === 'legacy') return legacy;
        return {
          ...legacy,
          branchAnalysis: {
            distinctChoice: choice,
            prerequisites: [
              {
                condition: '通行受城门规则限制',
                state: 'evidence_available',
                evidenceIds: [
                  scripted.mode === 'forged'
                    ? 'invented-evidence'
                    : scripted.mode === 'planned'
                      ? plannedId
                      : evidenceId,
                ],
                setupBeatIds: [],
              },
              {
                condition: '安排下一步行动',
                state: 'requires_setup',
                evidenceIds: [],
                setupBeatIds: [beatId],
              },
            ],
            foreshadowing: [
              {
                subject: '城门内的秘密',
                decision: 'preserve_secret',
                timing: '本章不揭晓',
                evidenceIds: [],
                beatIds: [beatId],
              },
            ],
            contradictions: [
              {
                concern: '夜间不得随意入城',
                mitigation: '不违反城门规则，只写符合条件的过程',
                evidenceIds: [evidenceId],
                beatIds: [beatId],
              },
            ],
            projectedConsequences: ['入城后才能调查城内号角'],
            nextGoal: '确定号角来源',
            readerExpectation: '是谁发出号角信号',
            tradeoff: index === 0 ? '安全但失去时间' : '速度快但欠下人情',
          },
        };
      });
      yield { type: 'connected' };
      yield { type: 'delta', text: JSON.stringify({ candidates }) };
      yield { type: 'completed' };
    },
  }),
}));

afterEach(cleanupContinuityHarnesses);

const provider: ProviderConfig = {
  id: 'local-branches',
  name: '本地确定性试验',
  protocol: 'openai_compatible',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'writer',
  credentialRef: null,
  timeoutMs: 30_000,
  options: {},
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};

describe('实际多方案骨架生成、验证和作者裁决', () => {
  it('persists distinct grounded plans, rejects invalid batches, and never changes author Draft', async () => {
    const harness = await createContinuityHarness();
    const tasks = new TaskProtocol();
    const container = createUtilityGenerationServiceContainer(harness.workspace, tasks);
    try {
      const seeded = await seedContinuity(harness);
      const projectId = seeded.project.projectId;
      const chapterId = seeded.chapter1.id;
      await harness.canon.create(randomUUID(), {
        projectId,
        authority: 'author',
        entityType: 'rule',
        name: '城门规则',
        aliases: [],
        summary: '夜间城门关闭，有通行证方可进城。',
      });
      const operation = CoreGenerationOperationSchema.parse({
        operation: 'ai.startGeneration',
        input: {
          projectId,
          chapterId,
          baseDraftId: seeded.draft.draftId,
          baseDraftRevision: seeded.draft.revision,
          providerId: provider.id,
          intent: {
            runType: 'skeleton',
            chapterGoal: '主角进入城中',
            tendency: '悬疑',
            candidateCount: 2,
          },
        },
        provider,
        credential: null,
      });
      const start = async () => {
        const result = await executeGenerationOperation(
          container.generationServices,
          randomUUID(),
          operation,
        );
        if (!result.ok || result.operation !== 'ai.startGeneration') {
          throw new Error(JSON.stringify(result));
        }
        await container.generationRuntime.waitFor(result.data.run.runId);
        return container.generationRuns.get({ projectId, runId: result.data.run.runId });
      };

      scripted.mode = 'valid';
      scripted.requests.length = 0;
      const completed = await start();
      expect(completed.status, JSON.stringify(completed)).toBe('succeeded');
      expect(completed.promptVersion).toBe(2);
      expect(scripted.requests[0]?.structuredOutput?.name).toBe('skeleton_candidate_batch_v2');
      expect(scripted.requests[0]?.systemPrompt).toContain('不得提前泄密');
      expect(completed.resultRefs).toHaveLength(2);
      const candidates = completed.resultRefs.map((reference) =>
        container.candidates.get({ projectId, chapterId, candidateId: reference.resultId }),
      );
      if (candidates.some((candidate) => candidate.candidateType !== 'skeleton')) {
        throw new Error('Expected Skeleton candidates.');
      }
      expect(
        candidates.map((candidate) =>
          candidate.candidateType === 'skeleton'
            ? candidate.structuredPayload.branchAnalysis?.distinctChoice
            : null,
        ),
      ).toEqual(expect.arrayContaining(['夜间等待通行证', '争取城门卫士帮助']));
      const selected = candidates.find((candidate) => candidate.title === '争取城门卫士帮助')!;
      if (selected.candidateType !== 'skeleton') throw new Error('Expected Skeleton');
      expect(selected.payloadSchemaVersion).toBe(2);
      const resolved = container.generationServices.sources.resolveChapter(projectId, chapterId, {
        sourceType: 'skeleton_candidate',
        selectedSkeletonCandidateId: selected.candidateId,
        expectedSkeletonRevisionId: selected.skeletonRevisionId,
        acknowledgeStaleSource: false,
      });
      expect(resolved.source).toMatchObject({
        structuredPayload: { branchAnalysis: { tradeoff: '速度快但欠下人情' } },
      });
      const revised = await container.candidates.editSkeleton(randomUUID(), {
        projectId,
        chapterId,
        candidateId: selected.candidateId,
        expectedSkeletonRevisionId: selected.skeletonRevisionId,
        structuredPayload: {
          ...selected.structuredPayload,
          endingHook: '新的作者悬念',
        },
      });
      expect(revised.structuredPayload.endingHook).toBe('新的作者悬念');
      expect(revised.structuredPayload.branchAnalysis).toBeUndefined();

      for (const mode of ['forged', 'duplicate', 'planned', 'legacy'] as const) {
        scripted.mode = mode;
        const failed = await start();
        expect(failed.status, mode).toBe('failed');
        expect(failed.errorCode).toBe('AI_OUTPUT_INVALID_008');
        expect(failed.resultRefs).toEqual([]);
      }
      expect(container.candidates.list({ projectId, chapterId }).candidates).toHaveLength(2);
      const draft = await harness.drafts.open(randomUUID(), { projectId, chapterId });
      expect(draft.revision).toBe(seeded.draft.revision);
      expect(draft.blocks).toEqual(seeded.draft.blocks);
      expect(getPromptDefinition('worldforge.skeleton', 1).version).toBe(1);
      expect(getPromptDefinition('worldforge.skeleton', 2).version).toBe(2);
    } finally {
      tasks.close();
      await closeContinuityHarness(harness);
    }
  });
});
