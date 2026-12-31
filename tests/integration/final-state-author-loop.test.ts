import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CoreGenerationOperationSchema,
  GenerationStartInputSchema,
  type GenerationRequest,
  type ProviderConfig,
  type ProviderEvent,
} from '@worldforge/contracts';
import { TaskProtocol } from '../../packages/core-service/src/task-protocol.js';
import { createUtilityGenerationServiceContainer } from '../../packages/core-service/src/utility-generation-service-container.js';
import { executeGenerationOperation } from '../../packages/core-service/src/utility-generation-router.js';
import { LongformAiService } from '../../packages/core-service/src/longform-ai-service.js';
import { VersionService } from '../../packages/core-service/src/version.js';
import { EntityCanonService } from '../../packages/core-service/src/entity-canon.js';
import { ContinuityService } from '../../packages/core-service/src/continuity.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

const model = vi.hoisted(() => ({
  requests: [] as GenerationRequest[],
  respond: (_request: GenerationRequest): unknown => ({ proposals: [] }),
  wait: null as null | (() => Promise<void>),
}));
// Substitute transport only; source resolution, constraints, task runtime, SQLite,
// proposal validation, author resolution and derived memory remain production code.
vi.mock('../../packages/core-service/src/provider-adapter-runtime.js', () => ({
  createProviderAdapter: () => ({
    async *generate(request: GenerationRequest): AsyncIterable<ProviderEvent> {
      model.requests.push(request);
      yield { type: 'connected' };
      if (model.wait) await model.wait();
      yield { type: 'delta', text: JSON.stringify(model.respond(request)) };
      yield { type: 'completed' };
    },
  }),
}));
const provider: ProviderConfig = {
  id: 'chosen-local',
  name: '测试模型',
  protocol: 'openai_compatible',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'synthetic',
  credentialRef: null,
  timeoutMs: 30000,
  options: {},
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};
afterEach(async () => {
  model.wait = null;
  await cleanupCandidateApplyDirectories();
});
async function setup() {
  const harness = await createCandidateApplyHarness();
  const { project, chapter, draft } = await createTwoBlockDraft(harness);
  let failMemory = false;
  const memory = new LongformAiService(harness.workspace, {
    beforeRebuild: () => {
      if (failMemory) throw new Error('disk interrupted');
    },
  });
  const versions = new VersionService(harness.workspace, { digests: memory });
  const version = await versions.create(randomUUID(), {
    projectId: project.projectId,
    chapterId: chapter.id,
    draftId: draft.draftId,
    baseRevision: draft.revision,
    versionType: 'manual',
    title: '实际定稿',
  });
  const canon = new EntityCanonService(harness.workspace);
  const character = (
    await canon.create(randomUUID(), {
      projectId: project.projectId,
      authority: 'author',
      entityType: 'character',
      name: '沈砚',
      aliases: [],
      summary: '谨慎的旅人',
    })
  ).entities[0]!;
  const container = createUtilityGenerationServiceContainer(harness.workspace, new TaskProtocol());
  const projectId = project.projectId;
  const chapterId = chapter.id;
  const start = async () => {
    const result = await executeGenerationOperation(
      container.generationServices,
      randomUUID(),
      CoreGenerationOperationSchema.parse({
        operation: 'ai.startGeneration',
        provider,
        credential: null,
        input: GenerationStartInputSchema.parse({
          projectId,
          chapterId,
          providerId: provider.id,
          intent: { runType: 'state_extract', sourceVersionId: version.versionId },
        }),
      }),
    );
    if (!result.ok || result.operation !== 'ai.startGeneration')
      throw new Error(JSON.stringify(result));
    return result.data.run;
  };
  const proposals = () =>
    container.stateProposals.list({ projectId, chapterId, includeResolved: true });
  const continuity = () =>
    new ContinuityService(harness.workspace).list({
      projectId,
      query: '',
      includeHistory: false,
      includeArchivedEvents: false,
      effectiveAtChapterId: chapterId,
    });
  model.requests.length = 0;
  model.respond = (request) => {
    expect(request.metadata.promptId).toBe('worldforge.state-extract');
    expect(request.model).toBe(provider.model);
    expect(JSON.stringify(request.messages)).toContain(version.versionId);
    expect(JSON.stringify(request.messages)).toContain('当前第一段');
    return {
      proposals: [
        {
          proposalType: 'entity_state',
          entityId: character.id,
          stateKey: 'health',
          semanticKind: 'health',
          proposedValue: '轻伤',
          validUntilChapterId: null,
          evidence: [
            {
              kind: 'logicalBlock',
              targetId: version.blocks[0]!.logicalBlockId,
              note: '本章第一段',
            },
          ],
          confidence: 0.8,
        },
      ],
    };
  };
  return {
    harness,
    projectId,
    chapterId,
    version,
    versions,
    memory,
    container,
    proposals,
    continuity,
    start,
    character,
    setFailMemory: (value: boolean) => {
      failMemory = value;
    },
  };
}
describe('定稿、提案与作者裁决的真实服务闭环', () => {
  it('先定稿再提取，审阅前不更改权威状态，作者确认后刷新状态快照', async () => {
    const h = await setup();
    try {
      await expect(h.start()).rejects.toThrow();
      expect(model.requests).toHaveLength(0);
      await h.versions.setFinal(randomUUID(), {
        projectId: h.projectId,
        chapterId: h.chapterId,
        versionId: h.version.versionId,
      });
      expect(
        h.memory.listDigests({
          projectId: h.projectId,
          scopeType: 'chapter',
          scopeId: h.chapterId,
          freshness: null,
          limit: 1,
        }).digests[0]?.sourceVersionIds,
      ).toEqual([h.version.versionId]);
      const run = await h.start();
      await h.container.generationRuntime.waitFor(run.runId);
      expect(
        h.container.generationRuns.get({ projectId: h.projectId, runId: run.runId }).status,
      ).toBe('succeeded');
      expect(h.proposals().proposals).toHaveLength(1);
      expect(h.continuity().entityStates).toEqual([]);
      const proposal = h.proposals().proposals[0]!;
      expect(proposal).toMatchObject({
        sourceVersionId: h.version.versionId,
        status: 'pending',
        generationRunId: run.runId,
      });
      await h.container.stateProposals.resolve(randomUUID(), {
        projectId: h.projectId,
        authority: 'author',
        resolutions: [{ proposalId: proposal.id, decision: 'accept' }],
      });
      expect(h.continuity().entityStates[0]).toMatchObject({
        entityId: h.character.id,
        value: '轻伤',
        sourceVersionId: h.version.versionId,
      });
      expect(
        h.container.stateProposals.readSnapshot({ projectId: h.projectId, chapterId: h.chapterId })
          .content.entityStates,
      ).toHaveLength(1);
      expect(
        h.versions.get({
          projectId: h.projectId,
          chapterId: h.chapterId,
          versionId: h.version.versionId,
        }).contentHash,
      ).toBe(h.version.contentHash);
      expect(model.requests).toHaveLength(1);
    } finally {
      await closeCandidateApplyHarness(h.harness);
    }
  });
  it('记忆重建与模型限额失败均不撤销定稿，手动恢复可继续提案', async () => {
    const h = await setup();
    try {
      h.setFailMemory(true);
      const final = await h.versions.setFinal(randomUUID(), {
        projectId: h.projectId,
        chapterId: h.chapterId,
        versionId: h.version.versionId,
      });
      expect(final.digestUpdateFailed).toBe(true);
      const validResponse = model.respond;
      model.respond = () => {
        throw Object.assign(new Error('quota'), { code: 'AI_RATE_LIMITED_005', retryable: true });
      };
      const run = await h.start();
      await h.container.generationRuntime.waitFor(run.runId);
      expect(
        h.container.generationRuns.get({ projectId: h.projectId, runId: run.runId }),
      ).toMatchObject({ status: 'failed', errorCode: 'AI_RATE_LIMITED_005' });
      expect(
        h.versions.list({ projectId: h.projectId, chapterId: h.chapterId }).finalVersionId,
      ).toBe(h.version.versionId);
      expect(h.proposals().proposals).toEqual([]);
      expect(h.proposals().batches).toEqual([]);
      h.setFailMemory(false);
      await h.memory.rebuildForChapter(randomUUID(), h.projectId, h.chapterId);
      model.respond = validResponse;
      const retried = await h.start();
      await h.container.generationRuntime.waitFor(retried.runId);
      expect(h.proposals().proposals).toHaveLength(1);
      expect(h.continuity().entityStates).toEqual([]);
      expect(model.requests.map((item) => item.model)).toEqual([provider.model, provider.model]);
    } finally {
      await closeCandidateApplyHarness(h.harness);
    }
  });
  it('撤回分析拒绝迟到结果；定稿变更后的旧提案不能接受', async () => {
    const h = await setup();
    try {
      await h.versions.setFinal(randomUUID(), {
        projectId: h.projectId,
        chapterId: h.chapterId,
        versionId: h.version.versionId,
      });
      let release!: () => void;
      let arrived!: () => void;
      const entered = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      model.wait = async () => {
        arrived();
        await held;
      };
      const run = await h.start();
      await entered;
      await h.container.generationRuntime.cancel(randomUUID(), {
        projectId: h.projectId,
        runId: run.runId,
      });
      release();
      await h.container.generationRuntime.waitFor(run.runId);
      expect(h.proposals().proposals).toEqual([]);
      expect(h.continuity().entityStates).toEqual([]);
      expect(
        h.versions.list({ projectId: h.projectId, chapterId: h.chapterId }).finalVersionId,
      ).toBe(h.version.versionId);
      model.wait = null;
      const nextRun = await h.start();
      await h.container.generationRuntime.waitFor(nextRun.runId);
      const proposalId = h.proposals().proposals[0]!.id;
      const draft = await h.harness.drafts.open(randomUUID(), {
        projectId: h.projectId,
        chapterId: h.chapterId,
      });
      const replacement = await h.versions.create(randomUUID(), {
        projectId: h.projectId,
        chapterId: h.chapterId,
        draftId: draft.draftId,
        baseRevision: draft.revision,
        versionType: 'manual',
        title: '更新定稿',
      });
      await h.versions.setFinal(randomUUID(), {
        projectId: h.projectId,
        chapterId: h.chapterId,
        versionId: replacement.versionId,
      });
      await expect(
        h.container.stateProposals.resolve(randomUUID(), {
          projectId: h.projectId,
          authority: 'author',
          resolutions: [{ proposalId, decision: 'accept' }],
        }),
      ).rejects.toMatchObject({ code: 'STATE_PROPOSAL_CONFLICT' });
      expect(h.continuity().entityStates).toEqual([]);
    } finally {
      await closeCandidateApplyHarness(h.harness);
    }
  });
  it('一批提案含无效目标时全部回滚，不留下半批建议或事实变化', async () => {
    const h = await setup();
    try {
      await h.versions.setFinal(randomUUID(), {
        projectId: h.projectId,
        chapterId: h.chapterId,
        versionId: h.version.versionId,
      });
      model.respond = () => ({
        proposals: [h.character.id, randomUUID()].map((entityId) => ({
          proposalType: 'entity_state',
          entityId,
          stateKey: 'health',
          proposedValue: '轻伤',
          evidence: [
            {
              kind: 'logicalBlock',
              targetId: h.version.blocks[0]!.logicalBlockId,
              note: '本章原文',
            },
          ],
          confidence: 0.8,
        })),
      });
      const run = await h.start();
      await h.container.generationRuntime.waitFor(run.runId);
      expect(
        h.container.generationRuns.get({ projectId: h.projectId, runId: run.runId }).status,
      ).toBe('failed');
      expect(h.proposals().batches).toEqual([]);
      expect(h.proposals().proposals).toEqual([]);
      expect(h.continuity().entityStates).toEqual([]);
      expect(
        h.versions.list({ projectId: h.projectId, chapterId: h.chapterId }).finalVersionId,
      ).toBe(h.version.versionId);
    } finally {
      await closeCandidateApplyHarness(h.harness);
    }
  });
});
