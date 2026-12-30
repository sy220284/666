import { finalizeConstraints } from '../../packages/core-service/src/constraint-package-authority.js';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CoreGenerationOperationSchema,
  memoryIntentKey,
  type GenerationRequest,
} from '@worldforge/contracts';
import * as adapters from '../../packages/core-service/src/provider-adapter-runtime.js';
import { executeGenerationOperation } from '../../packages/core-service/src/utility-generation-router.js';
import { createUtilityGenerationServiceContainer } from '../../packages/core-service/src/utility-generation-service-container.js';
import { TaskProtocol } from '../../packages/core-service/src/task-protocol.js';
import { StoryKnowledgeProjectionService } from '../../packages/core-service/src/story-knowledge-service.js';
import {
  createContinuityHarness,
  closeContinuityHarness,
  cleanupContinuityHarnesses,
} from './continuity-hardening-harness.js';
import { strictTestDouble } from '../testkit/strict-test-doubles.js';

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupContinuityHarnesses();
});
const sample = '少年将半枚铜铃留在她掌中，约好钟楼醒来时再见。';
const planted = '离开以前，她把带有旧家纹的钥匙藏进花盆。';

describe('memory recall production workflow with injected provider, not live semantic quality', () => {
  it('previews locally, runs only an approved bounded request, stores grounded results and reuses the selected evidence', async () => {
    const h = await createContinuityHarness();
    const tasks = new TaskProtocol();
    try {
      const { projectId } = await h.workspace.create(
        randomUUID(),
        { name: '前文检索', channel: '长篇' },
        h.parent,
      );
      const first = h.structure.list(projectId).volumes[0]!;
      const past = first.chapters[0]!;
      const draft = await h.drafts.open(randomUUID(), { projectId, chapterId: past.id });
      const saved = await h.drafts.saveSnapshot(randomUUID(), {
        projectId,
        chapterId: past.id,
        draftId: draft.draftId,
        blocks: [
          {
            clientBlockId: randomUUID(),
            logicalBlockId: null,
            blockType: 'paragraph',
            text: sample,
            attributes: {},
          },
          {
            clientBlockId: randomUUID(),
            logicalBlockId: null,
            blockType: 'paragraph',
            text: planted,
            attributes: {},
          },
        ],
      });
      const version = await h.versions.create(randomUUID(), {
        projectId,
        chapterId: past.id,
        draftId: saved.draftId,
        baseRevision: saved.revision,
        title: '前文定稿',
        versionType: 'manual',
      });
      await h.versions.setFinal(randomUUID(), {
        projectId,
        chapterId: past.id,
        versionId: version.versionId,
      });
      const structure = await h.structure.createChapter(randomUUID(), {
        projectId,
        volumeId: first.id,
        title: '重逢',
      });
      const chapterId = structure.volumes[0]!.chapters.at(-1)!.id;
      const link = { chapterId: past.id, role: 'plant' as const };
      const createForeshadowing = {
        projectId,
        authority: 'author' as const,
        foreshadowingId: null,
        title: '旧钥匙',
        description: '',
        revealFromChapterId: chapterId,
        revealByChapterId: null,
        chapterLinks: [link],
        relations: [],
      };
      const catalog = await h.narrative.saveForeshadowing(randomUUID(), createForeshadowing);
      const plantedBlock = h.versions.get({
        projectId,
        chapterId: past.id,
        versionId: version.versionId,
      }).blocks[1]!;
      await h.narrative.saveForeshadowing(randomUUID(), {
        ...createForeshadowing,
        foreshadowingId: catalog.foreshadowings.find((item) => item.title === '旧钥匙')!.id,
        evidenceChange: {
          ...link,
          expected: null,
          next: {
            versionId: version.versionId,
            blockId: plantedBlock.logicalBlockId,
            contentHash: plantedBlock.contentHash,
          },
        },
      });
      const container = createUtilityGenerationServiceContainer(h.workspace, tasks);
      const projection = new StoryKnowledgeProjectionService(h.workspace);
      const intent = {
        runType: 'chapter' as const,
        source: { sourceType: 'direct_chapter_goal' as const, chapterGoal: '多年以后再见' },
        targetLanguage: 'zh-CN',
        targetCharacters: 1500,
        styleInstructions: [],
      };
      const key = memoryIntentKey(intent);
      const scope = {
        query: '随身小物承载着两人的重逢誓言',
        intentKey: key,
        rangeStart: 1,
        rangeEnd: 1,
        offset: 0,
        maxCharacters: 2000,
      };
      let outbound: GenerationRequest | undefined;
      let rejectResult = false;
      let invalidId = false;
      const responseHook: { current?: () => Promise<void> } = {};
      const adapter = vi.spyOn(adapters, 'createProviderAdapter').mockReturnValue(
        strictTestDouble<ReturnType<typeof adapters.createProviderAdapter>>('memory-model', {
          async *generate(request: GenerationRequest) {
            outbound = request;
            await responseHook.current?.();
            const { passages } = JSON.parse(String(request.messages[0]!.content));
            yield {
              type: 'delta',
              text: JSON.stringify({
                matches: rejectResult
                  ? []
                  : [{ passageId: invalidId ? '0'.repeat(64) : passages[0].id, quote: sample }],
              }),
            };
            yield { type: 'usage', inputTokens: 321, outputTokens: 123 };
            yield { type: 'completed', finishReason: 'stop' };
          },
        }),
      );
      const p = projection.project({ view: 'memory_recall_preview', projectId, chapterId, scope });
      expect(p.view).toBe('memory_recall_preview');
      if (p.view !== 'memory_recall_preview') throw Error('preview');
      expect(adapter).not.toHaveBeenCalled();
      const providerId = randomUUID();
      const operation = CoreGenerationOperationSchema.parse({
        operation: 'ai.startGeneration',
        credential: null,
        provider: {
          id: providerId,
          name: '显式测试连接',
          protocol: 'openai_compatible',
          baseUrl: 'https://example.invalid/v1',
          model: 'injected-only',
          credentialRef: null,
          timeoutMs: 1000,
          options: { contextWindowTokens: 32768 },
          createdAt: '2026-12-30T00:00:00.000Z',
          updatedAt: '2026-12-30T00:00:00.000Z',
        },
        input: {
          projectId,
          chapterId,
          baseDraftId: null,
          baseDraftRevision: null,
          providerId,
          intent: {
            runType: 'validate',
            memoryRecall: {
              ...scope,
              expectedSnapshotHash: p.preview.snapshotHash,
              authorApproved: true,
            },
          },
        },
      });
      const staleOperation = CoreGenerationOperationSchema.parse({
        ...operation,
        input: {
          ...operation.input,
          intent: {
            runType: 'validate',
            memoryRecall: { ...scope, expectedSnapshotHash: '0'.repeat(64), authorApproved: true },
          },
        },
      });
      const stale = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        staleOperation,
      );
      expect(stale.ok).toBe(false);
      expect(adapter).not.toHaveBeenCalled();
      const result = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        operation,
      );
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok || result.operation !== 'ai.startGeneration') throw Error('start');
      await container.generationRuntime.waitFor(result.data.run.runId);
      const run = container.generationRuns.get({ projectId, runId: result.data.run.runId });
      expect(run.status, run.errorCode ?? '').toBe('succeeded');
      expect(run.inputTokens).toBe(321);
      expect(run.outputTokens).toBe(123);
      expect(outbound?.messages).toHaveLength(1);
      expect(JSON.stringify(outbound?.messages)).not.toContain('多年以后再见');
      const read = projection.project({
        view: 'memory_recall_result',
        projectId,
        chapterId,
        runId: run.runId,
      });
      if (read.view !== 'memory_recall_result' || !read.result) throw Error('receipt');
      expect(read.result.evidence[0]?.quote).toBe(sample);
      const constraints = container.generationServices.constraints.build({
        projectId,
        chapterId,
        taskType: 'chapter',
        memoryIntentKey: key,
        memoryRecallSelection: {
          runId: run.runId,
          evidenceIds: read.result.evidence.map((e) => e.id),
        },
      });
      expect(constraints.sections.P3.some((s) => s.content.includes(sample) && s.required)).toBe(
        true,
      );
      expect(constraints.sections.P3).toContainEqual(
        expect.objectContaining({
          content: planted,
          label: expect.stringContaining('作者绑定的伏笔原文'),
          required: false,
        }),
      );
      const chosen = constraints.sections.P3.find((s) => s.content === sample && s.required)!;
      expect(chosen.label).toContain('作者选定前文');
      const secondCitation = {
        ...chosen,
        id: chosen.id + ':other',
        sourceId: chosen.sourceId + ':other',
        semanticKey: chosen.semanticKey + ':other',
      };
      const twoCitations = finalizeConstraints({
        ...constraints,
        sections: { ...constraints.sections, P3: [...constraints.sections.P3, secondCitation] },
      });
      expect(
        twoCitations.sections.P3.filter((s) => s.content === sample && s.required),
      ).toHaveLength(2);

      expect(() =>
        container.generationServices.constraints.build({
          projectId,
          chapterId,
          taskType: 'chapter',
          memoryIntentKey: 'wrong',
          memoryRecallSelection: {
            runId: run.runId,
            evidenceIds: read.result!.evidence.map((e) => e.id),
          },
        }),
      ).toThrow();
      expect(h.versions.list({ projectId, chapterId: past.id }).finalVersionId).toBe(
        version.versionId,
      );
      rejectResult = true;
      const empty = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        operation,
      );
      if (!empty.ok || empty.operation !== 'ai.startGeneration') throw Error('empty start');
      await container.generationRuntime.waitFor(empty.data.run.runId);
      const noMatch = projection.project({
        view: 'memory_recall_result',
        projectId,
        chapterId,
        runId: empty.data.run.runId,
      });
      expect(noMatch.view === 'memory_recall_result' && noMatch.result?.evidence).toEqual([]);
      rejectResult = false;
      invalidId = true;
      const invalid = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        operation,
      );
      if (!invalid.ok || invalid.operation !== 'ai.startGeneration')
        throw Error('invalid response start');
      await container.generationRuntime.waitFor(invalid.data.run.runId);
      expect(
        container.generationRuns.get({ projectId, runId: invalid.data.run.runId }).status,
      ).toBe('failed');
      expect(
        projection.project({
          view: 'memory_recall_result',
          projectId,
          chapterId,
          runId: invalid.data.run.runId,
        }),
      ).toMatchObject({ result: null });
      invalidId = false;
      responseHook.current = async () => {
        const replacement = await h.versions.create(randomUUID(), {
          projectId,
          chapterId: past.id,
          draftId: saved.draftId,
          baseRevision: saved.revision,
          title: '新定稿',
          versionType: 'manual',
        });
        await h.versions.setFinal(randomUUID(), {
          projectId,
          chapterId: past.id,
          versionId: replacement.versionId,
        });
      };
      const changed = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        operation,
      );
      if (!changed.ok || changed.operation !== 'ai.startGeneration')
        throw Error('changed response start');
      await container.generationRuntime.waitFor(changed.data.run.runId);
      expect(
        container.generationRuns.get({ projectId, runId: changed.data.run.runId }).status,
      ).toBe('failed');
      expect(
        projection.project({
          view: 'memory_recall_result',
          projectId,
          chapterId,
          runId: changed.data.run.runId,
        }),
      ).toMatchObject({ result: null });
      expect(
        projection.project({
          view: 'memory_recall_result',
          projectId,
          chapterId,
          runId: run.runId,
        }),
      ).toMatchObject({ result: { status: 'stale' } });
      const afterFinal = container.generationServices.constraints.build({
        projectId,
        chapterId,
        taskType: 'chapter',
      });
      expect(
        afterFinal.sections.P3.some(
          (source) =>
            source.label.includes('作者绑定的伏笔原文') ||
            source.sourceVersionId === version.versionId,
        ),
      ).toBe(false);
    } finally {
      tasks.close();
      await closeContinuityHarness(h);
    }
  });
});
