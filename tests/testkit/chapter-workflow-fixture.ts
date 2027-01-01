import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type {
  GenerationRun,
  GenerationStartInput,
  ProseCandidateDocument,
  ProviderSummary,
} from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { ChapterWorkflowSession } from '../../apps/desktop/renderer/src/features/writing/chapter-workflow-controller.js';
import { contractInput } from './strict-test-doubles.js';
const success = <T,>(data: T) => ({ state: 'success' as const, data });
export function workflowHarness(
  options: {
    malformed?: boolean;
    opinionOnly?: boolean;
    ungrounded?: boolean;
    alwaysIssue?: boolean;
    failReview?: boolean;
  } = {},
) {
  const provider = contractInput<ProviderSummary>({
    id: 'writer',
    name: '写作模型',
    protocol: 'openai_compatible',
    baseUrl: 'http://127.0.0.1/v1',
    model: 'writer',
    options: {},
    credentialConfigured: true,
    updatedAt: '2026-12-30T00:00:00.000Z',
  });
  const draft = { draftId: randomUUID(), revision: 3 };
  const runs: GenerationRun[] = [];
  const documents = new Map<string, ProseCandidateDocument>();
  const requests: GenerationStartInput[] = [];
  let callback: () => void = () => {};
  const get = vi.fn(async ({ candidateId }: { candidateId: string }) =>
    success(documents.get(candidateId)!),
  );
  const start = vi.fn(async (input: GenerationStartInput) => {
    requests.push(input);
    const run = contractInput<GenerationRun>({
      runId: randomUUID(),
      taskId: randomUUID(),
      createdAt: new Date().toISOString(),
      projectId: 'p',
      chapterId: 'c',
      baseDraftId: draft.draftId,
      baseDraftRevision: 3,
      providerId: provider.id,
      actualModel: provider.model,
      runType: input.intent.runType,
      chapterWorkflow: input.chapterWorkflow,
      status: 'succeeded',
      inputTokens: 10,
      outputTokens: null,
      resultRefs: [],
    });
    runs.push(run);
    if (input.intent.runType === 'chapter' || input.intent.runType === 'rewrite') {
      const id = randomUUID();
      const doc = contractInput<ProseCandidateDocument>({
        candidateId: id,
        projectId: 'p',
        chapterId: 'c',
        candidateType: 'full',
        baseDraftId: draft.draftId,
        baseDraftRevision: 3,
        contentHash: 'a'.repeat(64),
        status: 'pending',
        completeness: 'complete',
        generationRunId: run.runId,
        blocks: [
          {
            candidateBlockId: randomUUID(),
            contentHash: 'b'.repeat(64),
            text: input.intent.runType === 'rewrite' ? '他故意认输。' : '他实力不济。',
          },
        ],
      });
      documents.set(id, doc);
      run.resultRefs.push({ resultType: 'candidate', resultId: id, candidateKind: 'prose' });
    } else if (input.intent.runType === 'validate') {
      const doc = documents.get(input.intent.sourceCandidateId!)!;
      if (options.failReview) {
        run.status = 'failed';
        run.errorCode = 'AI_OUTPUT_INVALID_008';
        return success({ run, taskId: run.taskId });
      }
      doc.semanticReview = {
        runId: run.runId,
        candidateId: doc.candidateId,
        candidateHash: doc.contentHash,
        reviewedAt: new Date().toISOString(),
        freshness: options.malformed ? 'stale' : 'current',
        evidence: [{ evidenceId: 'plan:1', label: '已确认计划', excerpt: '故意认输' }],
        issues:
          doc.blocks[0]!.text === '他实力不济。' || options.alwaysIssue
            ? [
                {
                  type: options.opinionOnly ? 'semantic.voice' : 'semantic.character_motivation',
                  severity: options.opinionOnly ? 'medium' : 'high',
                  candidateBlockId: doc.blocks[0]!.candidateBlockId,
                  quote: doc.blocks[0]!.text,
                  rangeHint: options.ungrounded
                    ? null
                    : { start: 0, end: doc.blocks[0]!.text.length },
                  rationale: '作者计划是故意认输',
                  suggestion: '保留作者安排，改为故意认输。',
                  confidence: 0.9,
                  evidenceIds: ['plan:1'],
                  currentEvidenceIds: options.opinionOnly ? ['plan:1'] : [],
                  conflictEvidenceIds: options.opinionOnly ? [] : ['plan:1'],
                },
              ]
            : [],
      };
    }
    callback();
    return success({ run, taskId: run.taskId });
  });
  const cancel = vi.fn(async ({ runId }: { runId: string }) => {
    const run = runs.find((r) => r.runId === runId)!;
    run.status = 'cancelled';
    return success(run);
  });
  const bridge = contractInput<RendererBridgeAdapter>({
    draft: { open: async () => success(draft) },
    providers: { list: async () => success({ providers: [provider] }) },
    candidate: { get },
    generation: {
      start,
      cancel,
      getRun: async (_project: string, id: string) => success(runs.find((r) => r.runId === id)!),
      listRuns: async () => success({ runs }),
    },
    task: {
      subscribe: (fn: () => void) => {
        callback = fn;
        return () => {
          callback = () => {};
        };
      },
    },
  });
  const changes: string[] = [];
  const seen: string[] = [];
  const session = new ChapterWorkflowSession({
    bridge,
    projectId: 'p',
    chapterId: 'c',
    provider,
    flush: async () => true,
    onChange: (s) => changes.push(s.message),
    onCandidate: (id) => seen.push(id),
  });
  return { session, requests, runs, start, cancel, bridge, provider, draft, changes, seen, get };
}
export const chapterWorkflowIntent = {
  runType: 'chapter' as const,
  source: { sourceType: 'direct_chapter_goal' as const, chapterGoal: '故意认输，引敌出手。' },
  targetCharacters: 2000,
  targetLanguage: 'zh-CN',
  styleInstructions: [],
};
