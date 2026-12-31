import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CoreGenerationOperationSchema,
  type GenerationRequest,
  type ProviderConfig,
  type ProviderEvent,
} from '@worldforge/contracts';
import { createUtilityGenerationServiceContainer } from '../../packages/core-service/src/utility-generation-service-container.js';
import { executeGenerationOperation } from '../../packages/core-service/src/utility-generation-router.js';
import { TaskProtocol } from '../../packages/core-service/src/task-protocol.js';
import { LongformAiService } from '../../packages/core-service/src/longform-ai-service.js';
import { GenerationRunService } from '../../packages/core-service/src/generation-run.js';
import { ModelEvaluationService } from '../../packages/core-service/src/model-evaluation-service.js';
import { selectChapterOutputMode } from '../../packages/prompts/src/mode-policy.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

const transport = vi.hoisted(() => ({
  requests: [] as GenerationRequest[],
  invalidAt: -1,
  wait: false,
  failAt: -1,
  incompleteAt: -1,
}));
vi.mock('../../packages/core-service/src/provider-adapter-runtime.js', () => ({
  createProviderAdapter: () => ({
    async *generate(request: GenerationRequest, signal: AbortSignal): AsyncIterable<ProviderEvent> {
      transport.requests.push(request);
      if (transport.wait) {
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        throw signal.reason;
      }
      if (transport.requests.length === transport.failAt)
        throw Object.assign(new Error('transport'), { code: 'AI_CONNECTION_FAILED_003' });
      yield { type: 'connected' };
      const text =
        '林澈与顾遥在旧渡口核对潮汐日期，铜铃轻轻响起。桌上的信封没有打开，他们只能依据眼前的线索慢慢推断。风从河上吹来，灯影摇晃。'.repeat(
          3,
        );
      yield {
        type: 'delta',
        text:
          transport.requests.length === transport.invalidAt
            ? '不是JSON'
            : JSON.stringify({
                blocks: [
                  { temporaryId: 'one', type: 'paragraph', content: text },
                  {
                    temporaryId: 'two',
                    type: 'dialogue',
                    content: '“先别下结论。”他说，指尖停在纸边。',
                  },
                ],
              }),
      };
      if (transport.requests.length !== transport.incompleteAt)
        yield { type: 'completed', finishReason: 'stop' };
    },
  }),
}));
const provider: ProviderConfig = {
  id: 'test-writer',
  name: '本地测试',
  protocol: 'openai_compatible',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'writer',
  credentialRef: null,
  timeoutMs: 30_000,
  options: {},
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};
afterEach(async () => {
  transport.requests.length = 0;
  transport.invalidAt = -1;
  transport.wait = false;
  transport.failAt = -1;
  transport.incompleteAt = -1;
  await cleanupCandidateApplyDirectories();
});
const start = (projectId: string) => ({
  action: 'start' as const,
  projectId,
  providerId: provider.id,
  expectedModel: provider.model,
  expectedProviderUpdatedAt: provider.updatedAt,
  consent: 'six-synthetic-writing-requests' as const,
});

async function fixture() {
  const harness = await createCandidateApplyHarness();
  const { project, chapter, draft } = await createTwoBlockDraft(harness);
  const runs = new GenerationRunService(harness.workspace);
  const tasks = new TaskProtocol();
  const service = new ModelEvaluationService(harness.workspace, runs, tasks);
  return { harness, project, chapter, draft, runs, service, tasks };
}

describe('author-triggered model adaptation', () => {
  it('keeps the exact completed report after closing and reopening the project without another model call', async () => {
    const f = await fixture();
    try {
      const report = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
      const input = {
        action: 'read' as const,
        projectId: f.project.projectId,
        evaluationId: report.evaluationId,
      };
      await vi.waitFor(() =>
        expect(f.service.execute(randomUUID(), input, null, null).state).toBe('completed'),
      );
      const completed = f.service.execute(randomUUID(), input, null, null);
      await f.harness.workspace.shutdown();
      await f.harness.workspace.open(randomUUID(), { workspacePath: f.project.workspacePath });
      const fresh = new ModelEvaluationService(f.harness.workspace, f.runs, new TaskProtocol());
      expect(fresh.execute(randomUUID(), input, null, null)).toEqual(completed);
      expect(
        fresh.execute(report.evaluationId, start(f.project.projectId), provider, null),
      ).toEqual(completed);
      const container = createUtilityGenerationServiceContainer(
        f.harness.workspace,
        new TaskProtocol(),
      );
      const history = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        CoreGenerationOperationSchema.parse({
          operation: 'ai.listRuns',
          input: { projectId: f.project.projectId },
        }),
      );
      expect(history).toMatchObject({
        ok: true,
        operation: 'ai.listRuns',
        data: { modelEvaluations: [completed] },
      });
      expect(transport.requests).toHaveLength(6);
      expect(() =>
        fresh.execute(randomUUID(), { ...input, projectId: randomUUID() }, null, null),
      ).toThrow();
    } finally {
      await closeCandidateApplyHarness(f.harness);
    }
  });

  it('publishes the non-cancellable save stage until the profile transaction completes', async () => {
    const f = await fixture();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = f.runs.upsertModelSupport.bind(f.runs);
    const saving = vi.spyOn(f.runs, 'upsertModelSupport').mockImplementation(async (...args) => {
      await blocked;
      return save(...args);
    });
    let completed = false;
    try {
      const report = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
      const read = () =>
        f.service.execute(
          randomUUID(),
          {
            action: 'read',
            projectId: f.project.projectId,
            evaluationId: report.evaluationId,
          },
          null,
          null,
        );
      await vi.waitFor(() => expect(read().state).toBe('saving'));
      const task = f.tasks.listActive(f.project.projectId)[0]!;
      expect(task).toMatchObject({
        taskType: 'model_evaluation',
        stage: 'persisting',
        cancellable: false,
      });
      expect(() => f.tasks.cancel(task.taskId, f.project.projectId)).toThrow(
        expect.objectContaining({ code: 'TASK_NOT_CANCELLABLE_001' }),
      );
      release();
      await vi.waitFor(() => expect(read().state).toBe('completed'));
      completed = true;
      expect(f.tasks.getSnapshot(task.taskId, f.project.projectId)).toMatchObject({
        status: 'succeeded',
        cancellable: false,
      });
    } finally {
      release();
      if (!completed)
        await vi
          .waitFor(() => expect(f.tasks.listActive(f.project.projectId)).toHaveLength(0))
          .catch(() => undefined);
      saving.mockRestore();
      await closeCandidateApplyHarness(f.harness);
    }
  });

  it('runs six production chapter prompts, persists only bounded protocol evidence and leaves the author draft unchanged', async () => {
    const f = await fixture();
    try {
      const requestId = randomUUID();
      const report = f.service.execute(requestId, start(f.project.projectId), provider, null);
      expect(report.state).toBe('running');
      const read = () =>
        f.service.execute(
          randomUUID(),
          { action: 'read', projectId: f.project.projectId, evaluationId: report.evaluationId },
          null,
          null,
        );
      await vi.waitFor(() => expect(read().state).toBe('completed'));
      expect(read().samples).toHaveLength(6);
      expect(transport.requests).toHaveLength(6);
      expect(new Set(transport.requests.map((r) => r.messages[0]?.content)).size).toBe(6);
      expect(
        transport.requests.every(
          (r) => r.metadata.promptId === 'worldforge.chapter' && r.metadata.promptVersion === 2,
        ),
      ).toBe(true);
      const profile = f.runs.getModelSupport({
        projectId: f.project.projectId,
        providerId: provider.id,
        model: provider.model,
        taskType: 'chapter',
        promptId: 'worldforge.chapter',
        promptVersion: 2,
        providerUpdatedAt: provider.updatedAt,
      });
      expect(profile).toMatchObject({
        status: 'limited',
        metrics: {
          protocolSampleCount: 6,
          structuredSchemaRate: 1,
          independentQualityEvaluated: 0,
        },
      });
      expect(
        selectChapterOutputMode({
          preferStructured: true,
          promptId: 'worldforge.chapter',
          promptVersion: 2,
          profile,
        }).mode,
      ).toBe('structured');
      const routing = new LongformAiService(f.harness.workspace);
      const candidate = {
        providerId: provider.id,
        model: provider.model,
        credentialConfigured: true,
        providerUpdatedAt: provider.updatedAt,
      };
      expect(
        routing.resolveTaskRoute({
          projectId: f.project.projectId,
          taskType: 'chapter',
          candidates: [candidate],
        }).support,
      ).toBe('limited');
      expect(
        routing.resolveTaskRoute({
          projectId: f.project.projectId,
          taskType: 'chapter',
          candidates: [{ ...candidate, providerUpdatedAt: '2026-12-31T00:00:00.000Z' }],
        }).support,
      ).toBe('unverified');
      const stale = f.runs.getModelSupport({
        projectId: f.project.projectId,
        providerId: provider.id,
        model: provider.model,
        taskType: 'chapter',
        promptId: 'worldforge.chapter',
        promptVersion: 2,
        providerUpdatedAt: '2026-12-31T00:00:00.000Z',
      });
      expect(stale.status).toBe('unverified');
      const reopen = new GenerationRunService(f.harness.workspace).getModelSupport({
        projectId: f.project.projectId,
        providerId: provider.id,
        model: provider.model,
        taskType: 'chapter',
        promptId: 'worldforge.chapter',
        promptVersion: 2,
        providerUpdatedAt: provider.updatedAt,
      });
      expect(reopen.metrics?.protocolSampleCount).toBe(6);
      expect(
        f.service.execute(requestId, start(f.project.projectId), provider, null).evaluationId,
      ).toBe(report.evaluationId);
      expect(transport.requests).toHaveLength(6);
      const unchanged = await f.harness.drafts.open(randomUUID(), {
        projectId: f.project.projectId,
        chapterId: f.chapter.id,
      });
      expect(unchanged.blocks.map((b) => b.text)).toEqual(f.draft.blocks.map((b) => b.text));
    } finally {
      await f.tasks.beginDrain();
      f.tasks.close();
      await closeCandidateApplyHarness(f.harness);
    }
  });
  it('adopts completed trial evidence in the actual chapter router and persists a structured suggestion, not the draft', async () => {
    const f = await fixture();
    const container = createUtilityGenerationServiceContainer(f.harness.workspace, f.tasks);
    try {
      const evaluation = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        CoreGenerationOperationSchema.parse({
          operation: 'ai.evaluateModel',
          input: start(f.project.projectId),
          provider,
          credential: null,
        }),
      );
      if (!evaluation.ok || evaluation.operation !== 'ai.evaluateModel')
        throw new Error(JSON.stringify(evaluation));
      await vi.waitFor(() =>
        expect(
          container.generationServices.modelEvaluation!.execute(
            randomUUID(),
            {
              action: 'read',
              projectId: f.project.projectId,
              evaluationId: evaluation.data.evaluationId,
            },
            null,
            null,
          ).state,
        ).toBe('completed'),
      );
      const chapter = await executeGenerationOperation(
        container.generationServices,
        randomUUID(),
        CoreGenerationOperationSchema.parse({
          operation: 'ai.startGeneration',
          provider,
          credential: null,
          input: {
            projectId: f.project.projectId,
            chapterId: f.chapter.id,
            baseDraftId: f.draft.draftId,
            baseDraftRevision: f.draft.revision,
            providerId: provider.id,
            intent: {
              runType: 'chapter',
              source: {
                sourceType: 'direct_chapter_goal',
                chapterGoal: '林澈核对潮汐日期，再到旧渡口询问铜铃的来历',
              },
              targetCharacters: 280,
              targetLanguage: 'zh-CN',
              styleInstructions: [],
            },
          },
        }),
      );
      if (!chapter.ok || chapter.operation !== 'ai.startGeneration')
        throw new Error(JSON.stringify(chapter));
      expect(chapter.data.run.outputMode).toBe('structured');
      expect(chapter.data.run.supportStatus).toBe('limited');
      await container.generationRuntime.waitFor(chapter.data.run.runId);
      const run = container.generationRuns.get({
        projectId: f.project.projectId,
        runId: chapter.data.run.runId,
      });
      expect(run.status).toBe('succeeded');
      expect(transport.requests).toHaveLength(7);
      expect(transport.requests[6]?.structuredOutput).toBeDefined();
      const ref = run.resultRefs.find((result) => result.resultType === 'candidate');
      expect(ref).toBeDefined();
      const suggestion = container.candidates.get({
        projectId: f.project.projectId,
        chapterId: f.chapter.id,
        candidateId: ref!.resultId,
      });
      expect(suggestion.candidateType).toBe('full');
      const unchanged = await f.harness.drafts.open(randomUUID(), {
        projectId: f.project.projectId,
        chapterId: f.chapter.id,
      });
      expect(unchanged.blocks.map((block) => block.text)).toEqual(
        f.draft.blocks.map((block) => block.text),
      );
    } finally {
      await f.tasks.beginDrain();
      f.tasks.close();
      await closeCandidateApplyHarness(f.harness);
    }
  });

  it('rolls back profile changes if the completed receipt cannot be saved', async () => {
    const f = await fixture();
    const read = (evaluationId: string) =>
      f.service.execute(
        randomUUID(),
        { action: 'read', projectId: f.project.projectId, evaluationId },
        null,
        null,
      );
    try {
      const initial = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
      await vi.waitFor(() => expect(read(initial.evaluationId).state).toBe('completed'));
      const profile = read(initial.evaluationId).profile;
      await f.harness.workspace.writeProject(
        randomUUID(),
        f.project.projectId,
        (db) =>
          db.exec(`
        CREATE TRIGGER reject_completed_trial BEFORE UPDATE OF report_json ON model_evaluation_runs
        WHEN json_extract(NEW.report_json, '$.state') = 'completed'
        BEGIN SELECT RAISE(ABORT, 'RECEIPT_WRITE_DENIED'); END;
      `),
        { operation: 'test.fail-completed-trial' },
      );
      const retry = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
      await vi.waitFor(() => expect(read(retry.evaluationId).state).toBe('failed'));
      expect(
        f.runs.getModelSupport({
          projectId: f.project.projectId,
          providerId: provider.id,
          model: provider.model,
          taskType: 'chapter',
          promptId: 'worldforge.chapter',
          promptVersion: 2,
          providerUpdatedAt: provider.updatedAt,
        }),
      ).toEqual(profile);
      expect(
        new ModelEvaluationService(f.harness.workspace, f.runs, new TaskProtocol()).execute(
          randomUUID(),
          { action: 'read', projectId: f.project.projectId, evaluationId: retry.evaluationId },
          null,
          null,
        ),
      ).toMatchObject({ state: 'failed', samples: read(retry.evaluationId).samples });
      expect(read(retry.evaluationId).profile).toBeUndefined();
    } finally {
      await f.tasks.beginDrain();
      f.tasks.close();
      await closeCandidateApplyHarness(f.harness);
    }
  });
  it('records an invalid sample without enabling structured prose', async () => {
    const f = await fixture();
    transport.invalidAt = 3;
    try {
      const report = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
      const read = () =>
        f.service.execute(
          randomUUID(),
          { action: 'read', projectId: f.project.projectId, evaluationId: report.evaluationId },
          null,
          null,
        );
      await vi.waitFor(() => expect(read().state).toBe('completed'));
      expect(read().profile?.metrics?.structuredSchemaRate).toBe(5 / 6);
      expect(
        selectChapterOutputMode({
          preferStructured: true,
          promptId: 'worldforge.chapter',
          promptVersion: 2,
          profile: read().profile!,
        }).mode,
      ).toBe('text');
    } finally {
      await f.tasks.beginDrain();
      f.tasks.close();
      await closeCandidateApplyHarness(f.harness);
    }
  });
  it('checks explicit consent and the saved selection before model access; cancellation saves no partial profile', async () => {
    const f = await fixture();
    transport.wait = true;
    try {
      expect(() =>
        f.service.execute(
          randomUUID(),
          { ...start(f.project.projectId), expectedModel: 'other' },
          provider,
          null,
        ),
      ).toThrow();
      expect(transport.requests).toHaveLength(0);
      const report = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
      await vi.waitFor(() => expect(transport.requests).toHaveLength(1));
      expect(() =>
        f.service.execute(randomUUID(), start(f.project.projectId), provider, null),
      ).toThrow();
      const cancelled = f.service.execute(
        randomUUID(),
        { action: 'cancel', projectId: f.project.projectId, evaluationId: report.evaluationId },
        null,
        null,
      );
      expect(cancelled.state).toBe('cancelled');
      await f.harness.workspace.shutdown();
      await f.harness.workspace.open(randomUUID(), { workspacePath: f.project.workspacePath });
      const fresh = new ModelEvaluationService(f.harness.workspace, f.runs, new TaskProtocol());
      expect(
        fresh.execute(
          randomUUID(),
          { action: 'read', projectId: f.project.projectId, evaluationId: report.evaluationId },
          null,
          null,
        ).state,
      ).toBe('cancelled');
      expect(
        f.runs.getModelSupport({
          projectId: f.project.projectId,
          providerId: provider.id,
          model: provider.model,
          taskType: 'chapter',
          promptId: 'worldforge.chapter',
          promptVersion: 2,
        }).status,
      ).toBe('unverified');
      expect(transport.requests).toHaveLength(1);
    } finally {
      await f.tasks.beginDrain();
      f.tasks.close();
      await closeCandidateApplyHarness(f.harness);
    }
  });
  it('joins project and application task cancellation without publishing a partial evaluation', async () => {
    const f = await fixture();
    transport.wait = true;
    try {
      const report = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
      const read = () =>
        f.service.execute(
          randomUUID(),
          { action: 'read', projectId: f.project.projectId, evaluationId: report.evaluationId },
          null,
          null,
        );
      await vi.waitFor(() => expect(transport.requests).toHaveLength(1));
      expect(f.tasks.listActive(f.project.projectId)[0]?.taskType).toBe('model_evaluation');
      await f.tasks.beginDrain();
      await vi.waitFor(() => expect(read().state).toBe('cancelled'));
      expect(f.tasks.activeTaskCount).toBe(0);
      expect(read().profile).toBeUndefined();
      expect(transport.requests).toHaveLength(1);
    } finally {
      f.tasks.close();
      await closeCandidateApplyHarness(f.harness);
    }
  });
  it.each(['transport', 'incomplete'] as const)(
    'preserves the last completed profile when a %s failure interrupts a retry',
    async (failure) => {
      const f = await fixture();
      const read = (evaluationId: string) =>
        f.service.execute(
          randomUUID(),
          { action: 'read', projectId: f.project.projectId, evaluationId },
          null,
          null,
        );
      try {
        const first = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
        await vi.waitFor(() => expect(read(first.evaluationId).state).toBe('completed'));
        const saved = read(first.evaluationId).profile;
        if (failure === 'transport') transport.failAt = 8;
        else transport.incompleteAt = 8;
        const retry = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
        await vi.waitFor(() => expect(read(retry.evaluationId).state).toBe('failed'));
        expect(read(retry.evaluationId).samples).toHaveLength(1);
        const fresh = new ModelEvaluationService(f.harness.workspace, f.runs, new TaskProtocol());
        expect(
          fresh.execute(
            randomUUID(),
            { action: 'read', projectId: f.project.projectId, evaluationId: retry.evaluationId },
            null,
            null,
          ),
        ).toEqual(read(retry.evaluationId));
        expect(
          f.runs.getModelSupport({
            projectId: f.project.projectId,
            providerId: provider.id,
            model: provider.model,
            taskType: 'chapter',
            promptId: 'worldforge.chapter',
            promptVersion: 2,
            providerUpdatedAt: provider.updatedAt,
          }),
        ).toEqual(saved);
        expect(f.tasks.activeTaskCount).toBe(0);
      } finally {
        await f.tasks.beginDrain();
        f.tasks.close();
        await closeCandidateApplyHarness(f.harness);
      }
    },
  );
  it('times out a hanging request and publishes no partial profile', async () => {
    const f = await fixture();
    transport.wait = true;
    vi.useFakeTimers();
    try {
      const report = f.service.execute(randomUUID(), start(f.project.projectId), provider, null);
      await vi.waitFor(() => expect(transport.requests).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(180001);
      const result = f.service.execute(
        randomUUID(),
        { action: 'read', projectId: f.project.projectId, evaluationId: report.evaluationId },
        null,
        null,
      );
      expect(result).toMatchObject({ state: 'failed', errorCode: 'AI_REQUEST_TIMEOUT_006' });
      expect(result.profile).toBeUndefined();
      expect(f.tasks.activeTaskCount).toBe(0);
    } finally {
      vi.useRealTimers();
      await f.tasks.beginDrain();
      f.tasks.close();
      await closeCandidateApplyHarness(f.harness);
    }
  });
});
