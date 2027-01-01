import type { ModelEvaluationService } from './model-evaluation-service.js';
import { memoryRecallWorkflow } from './memory-recall-workflow.js';
import { buildChapterContext } from './chapter-context.js';
import { assertChapterWorkflowProvider } from './generation/chapter-workflow-record.js';
import { generationConstraintBudget, retrievalHint } from './generation-limits.js';
import { createHash, randomUUID } from 'node:crypto';

import {
  CandidateReviewOutputSchema,
  ChapterCandidateOutputSchema,
  CoreGenerationResultSchema,
  DraftEntityIdSchema,
  GENERATION_COMMANDS,
  GenerationRequestSchema,
  IdeaExploreOutputSchema,
  JournalAiSummaryOutputSchema,
  RewriteOutputSchema,
  SemanticValidationOutputSchema,
  StateExtractionOutputSchema,
  type CandidateBlockInput,
  type CoreGenerationOperation,
  type CoreGenerationResult,
  type GenerationRunType,
  type ModelSupportProfile,
  type PromptOutputMode,
  type ProviderConfig,
} from '@worldforge/contracts';
import {
  candidateReviewPrompt,
  chapterPrompt,
  ideaExplorePrompt,
  journalSummaryPrompt,
  mergePrompt,
  parseChapterTextCandidate,
  rewritePrompt,
  selectChapterOutputMode,
  serializeConstraintPackage,
  skeletonPrompt,
  stateExtractPrompt,
  validatePrompt,
} from '@worldforge/prompts';

import type { HardenedConstraintPackageService } from './constraint-package-hardening.js';
import { generationOperationError } from './generation-operation-error.js';
import { validateSkeletonBranchBatch } from './generation/skeleton-branch-validation.js';
import { type GenerationRunService } from './generation-run.js';
import type { GenerationRuntime } from './generation-runtime.js';
import {
  GenerationSourceResolverError,
  type GenerationSourceResolver,
} from './generation-source-resolver.js';
import type { LongformAiService } from './longform-ai-service.js';
import {
  resolveTaskGenerationParameters,
  type TaskGenerationParameters,
} from './task-generation-parameters.js';
import type { JournalService } from './journal-service.js';
import { createProviderAdapter } from './provider-adapter-runtime.js';
import type { StateProposalService } from './state-proposal.js';
import type { ValidationService } from './validation.js';

export interface UtilityGenerationServices {
  readonly modelEvaluation?: ModelEvaluationService;
  readonly constraints: HardenedConstraintPackageService;
  readonly runs: GenerationRunService;
  readonly runtime: GenerationRuntime;
  readonly sources: GenerationSourceResolver;
  readonly stateProposals: StateProposalService;
  readonly validation: ValidationService;
  readonly journal: JournalService;
  readonly longform: LongformAiService;
}

type StartOperation = Extract<
  CoreGenerationOperation,
  { readonly operation: 'ai.startGeneration' }
>;

interface Parser<Output> {
  parse(input: unknown): Output;
}

interface GenerationWorkflowContext {
  readonly services: UtilityGenerationServices;
  readonly requestId: string;
  readonly operation: StartOperation;
  readonly parameters: TaskGenerationParameters | undefined;
}

type GenerationWorkflowHandler = (context: GenerationWorkflowContext) => Promise<unknown>;

function parseStructured<Output>(parser: Parser<Output>, raw: string): Output {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  const repaired = fenced?.[1] ?? trimmed;
  try {
    return parser.parse(JSON.parse(repaired));
  } catch (error) {
    throw Object.assign(
      new Error('The Provider returned invalid structured output.', { cause: error }),
      {
        code: 'AI_OUTPUT_INVALID_008',
        retryable: false,
      },
    );
  }
}

function workflowMismatch(expected: GenerationRunType, actual: GenerationRunType): never {
  throw new TypeError(
    `Generation workflow handler mismatch: expected ${expected}, received ${actual}.`,
  );
}

function requireDraft(
  baseDraftId: string | null,
  baseDraftRevision: number | null,
): { readonly baseDraftId: string; readonly baseDraftRevision: number } {
  if (baseDraftId === null || baseDraftRevision === null) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_NOT_FOUND',
      'Generation requires an active Draft baseline.',
    );
  }
  return { baseDraftId, baseDraftRevision };
}

function requireChapter(chapterId: string | null): string {
  if (chapterId === null) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_NOT_FOUND',
      'This Generation workflow requires a chapter scope.',
    );
  }
  return chapterId;
}

function requireScopeId(scopeId: string | null): string {
  if (scopeId === null) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_NOT_FOUND',
      'Generation requires a resolved scope identifier.',
    );
  }
  return scopeId;
}

function modelSupport(
  services: UtilityGenerationServices,
  input: {
    readonly projectId: string;
    readonly providerId: string;
    readonly providerUpdatedAt: string;
    readonly model: string;
    readonly taskType: GenerationRunType;
    readonly promptId: string;
    readonly promptVersion: number;
  },
): ModelSupportProfile {
  return services.runs.getModelSupport(input);
}

function request(
  runId: string,
  provider: ProviderConfig,
  bundle: {
    readonly system: string;
    readonly messages: readonly { readonly role: 'user' | 'assistant'; readonly content: string }[];
    readonly structuredOutput?: {
      readonly name: string;
      readonly schema: Readonly<Record<string, unknown>>;
    };
    readonly metadata: {
      readonly promptId: string;
      readonly promptVersion: number;
      readonly taskType: GenerationRunType;
      readonly constraintHash: string;
    };
  },
  maxOutputTokens: number,
  parameters: TaskGenerationParameters | undefined,
) {
  return GenerationRequestSchema.parse({
    runId,
    model: provider.model,
    systemPrompt: bundle.system,
    messages: bundle.messages,
    ...resolveTaskGenerationParameters(provider, parameters, maxOutputTokens),
    ...(bundle.structuredOutput ? { structuredOutput: bundle.structuredOutput } : {}),
    metadata: bundle.metadata,
  });
}

function proseBlocks(
  output: ReturnType<typeof ChapterCandidateOutputSchema.parse>,
): readonly CandidateBlockInput[] {
  return output.blocks.map((block) => ({
    blockType: block.type,
    text: block.content,
    attributes: {},
    ...(block.beatId && DraftEntityIdSchema.safeParse(block.beatId).success
      ? { beatId: block.beatId }
      : {}),
  }));
}

function runSettings(
  input: StartOperation['input'],
  runType: GenerationRunType,
  prompt: { readonly promptId: string; readonly version: number },
  outputMode: PromptOutputMode,
  operation: StartOperation,
  support: ModelSupportProfile,
  constraints: ReturnType<HardenedConstraintPackageService['build']>,
  inputSources: NonNullable<Parameters<GenerationRunService['create']>[1]['inputSources']>,
) {
  assertChapterWorkflowProvider(input.chapterWorkflow, operation.provider);
  return {
    ...(input.chapterWorkflow ? { chapterWorkflow: input.chapterWorkflow } : {}),
    projectId: input.projectId,
    scopeType: input.scopeType,
    scopeId: requireScopeId(input.scopeId),
    chapterId: input.chapterId,
    baseDraftId: input.baseDraftId,
    baseDraftRevision: input.baseDraftRevision,
    runType,
    promptId: prompt.promptId,
    promptVersion: prompt.version,
    outputMode,
    providerId: operation.provider.id,
    actualModel: operation.provider.model,
    supportStatus: support.status,
    constraintPackage: constraints,
    inputSources,
    researchReferences: input.researchReferences,
  };
}

async function skeletonWorkflow({
  services,
  requestId,
  operation,
  parameters,
}: GenerationWorkflowContext) {
  const input = operation.input;
  if (input.intent.runType !== 'skeleton') {
    return workflowMismatch('skeleton', input.intent.runType);
  }
  const intent = input.intent;
  const chapterId = requireChapter(input.chapterId);
  requireDraft(input.baseDraftId, input.baseDraftRevision);
  const provider = createProviderAdapter(operation.provider, operation.credential);
  const resolved = services.sources.resolveSkeleton(
    input.projectId,
    chapterId,
    intent.requiredSceneBeatIds,
    intent.chapterGoal,
  );
  const constraints = services.constraints.build({
    projectId: input.projectId,
    chapterId,
    taskType: 'skeleton',
    ...generationConstraintBudget(
      operation.provider,
      intent.candidateCount * 4_096,
      {
        intent,
        requiredBeats: resolved.requiredBeats,
      },
      parameters,
    ),
    query: retrievalHint(intent.chapterGoal),
  });
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'skeleton',
    promptId: skeletonPrompt.promptId,
    promptVersion: skeletonPrompt.version,
  });
  const bundle = skeletonPrompt.build({
    constraintHash: constraints.constraintHash,
    constraintContext: serializeConstraintPackage(constraints, true),
    targetLanguage: intent.targetLanguage,
    chapterGoal: intent.chapterGoal,
    requiredBeats: [...resolved.requiredBeats],
    tendency: intent.tendency,
    candidateCount: intent.candidateCount,
  });
  return services.runtime.startStructured({
    requestId,
    run: runSettings(
      input,
      'skeleton',
      skeletonPrompt,
      'structured',
      operation,
      profile,
      constraints,
      resolved.inputSources,
    ),
    provider,
    requestFor: (runId) =>
      request(runId, operation.provider, bundle, intent.candidateCount * 4_096, parameters),
    partialOnFailure: false,
    complete: async (runId, raw, usage) => {
      const output = parseStructured(skeletonPrompt.outputSchema, raw);
      if (output.candidates.length !== intent.candidateCount) {
        throw Object.assign(new Error('The Skeleton Candidate count does not match the request.'), {
          code: 'AI_OUTPUT_INVALID_008',
          retryable: false,
        });
      }
      validateSkeletonBranchBatch(output, constraints);
      const requiredIds = new Set(resolved.requiredBeats.map((beat) => beat.beatId));
      for (const candidate of output.candidates) {
        const covered = new Set(candidate.beats.map((beat) => beat.beatId));
        if ([...requiredIds].some((beatId) => !covered.has(beatId))) {
          throw Object.assign(new Error('A Skeleton omitted a required SceneBeat.'), {
            code: 'AI_OUTPUT_INVALID_008',
            retryable: false,
          });
        }
      }
      const completed = await services.runs.completeSkeletonCandidates(randomUUID(), {
        projectId: input.projectId,
        runId,
        candidates: output.candidates.map((candidate, index) => ({
          title: candidate.titleSuggestion?.trim() || `骨架候选 ${index + 1}`,
          structuredPayload: candidate,
        })),
        usage,
      });
      return {
        run: completed.run,
        candidateIds: completed.candidates.map((candidate) => candidate.candidateId),
        resultRefs: completed.run.resultRefs,
      };
    },
  });
}

async function chapterWorkflow({
  services,
  requestId,
  operation,
  parameters,
}: GenerationWorkflowContext) {
  const input = operation.input;
  if (input.intent.runType !== 'chapter') return workflowMismatch('chapter', input.intent.runType);
  const intent = input.intent;
  const chapterId = requireChapter(input.chapterId);
  requireDraft(input.baseDraftId, input.baseDraftRevision);
  const provider = createProviderAdapter(operation.provider, operation.credential);
  const continuation = input.continuationOfRunId
    ? services.runs.getContinuationContext({
        projectId: input.projectId,
        runId: input.continuationOfRunId,
      })
    : undefined;
  const resolved = continuation
    ? services.sources.resolveContinuationChapter(
        input.projectId,
        chapterId,
        continuation.originalRunId,
        intent.source,
      )
    : services.sources.resolveChapter(input.projectId, chapterId, intent.source);
  const previous = input.chapterWorkflow?.queue?.carryPrevious
    ? services.sources.previousExcerpt(input.projectId, input.chapterWorkflow)
    : undefined;
  const inputSources = [
    ...resolved.inputSources,
    ...(previous
      ? [
          {
            sourceType: 'candidate' as const,
            sourceId: previous.candidateId,
            sourceOrder: resolved.inputSources.length,
            contentHash: previous.contentHash,
            metadata: { temporaryPreviousChapter: true, characters: previous.text.length },
          },
        ]
      : []),
    ...(continuation
      ? [
          {
            sourceType: 'generation_run' as const,
            sourceId: continuation.originalRunId,
            sourceOrder: resolved.inputSources.length,
            contentHash: continuation.originalConstraintHash,
            metadata: {
              originalPromptId: continuation.originalPromptId,
              originalPromptVersion: continuation.originalPromptVersion,
              receivedCharacters: continuation.receivedText.length,
              receivedTextHash: createHash('sha256')
                .update(continuation.receivedText, 'utf8')
                .digest('hex'),
            },
          },
        ]
      : []),
  ];
  const constraints = buildChapterContext(
    services.constraints,
    input.projectId,
    chapterId,
    intent,
    resolved,
    operation.provider.protocol === 'custom'
      ? undefined
      : operation.provider.options.contextWindowTokens,
    continuation?.receivedText,
    parameters?.maxOutputTokens,
    previous?.text,
  );
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'chapter',
    promptId: chapterPrompt.promptId,
    promptVersion: chapterPrompt.version,
  });
  const outputMode = selectChapterOutputMode({
    preferStructured: true,
    promptId: chapterPrompt.promptId,
    promptVersion: chapterPrompt.version,
    profile,
  }).mode;
  const bundle = chapterPrompt.build({
    ...(previous ? { previousCandidateExcerpt: previous.text } : {}),
    constraintHash: constraints.constraintHash,
    constraintContext: serializeConstraintPackage(constraints),
    targetLanguage: intent.targetLanguage,
    source: resolved.source,
    targetCharacters: intent.targetCharacters,
    styleInstructions: intent.styleInstructions,
    outputMode,
    continuation,
  });
  const baseRun = runSettings(
    input,
    'chapter',
    chapterPrompt,
    outputMode,
    operation,
    profile,
    constraints,
    inputSources,
  );
  if (outputMode === 'text') {
    return services.runtime.startProse({
      requestId,
      run: baseRun,
      provider,
      requestFor: (runId) =>
        request(runId, operation.provider, bundle, intent.targetCharacters * 1.5, parameters),
      candidate: {
        title: continuation ? '继续生成候选' : '章节生成候选',
        candidateType: 'full',
      },
      parse: (raw) => {
        const parsed = parseChapterTextCandidate(raw);
        if (!parsed.ok) {
          throw Object.assign(new Error('The chapter output was empty after cleaning.'), {
            code: parsed.errorCode,
            retryable: false,
          });
        }
        return [continuation?.receivedText, parsed.text]
          .filter((text): text is string => Boolean(text))
          .join('\n\n')
          .split(/\n\s*\n/u)
          .map((text) => text.trim())
          .filter(Boolean)
          .map((text) => ({ blockType: 'paragraph' as const, text, attributes: {} }));
      },
    });
  }
  return services.runtime.startStructured({
    requestId,
    run: baseRun,
    provider,
    requestFor: (runId) =>
      request(runId, operation.provider, bundle, intent.targetCharacters * 1.5, parameters),
    partialOnFailure: true,
    complete: async (runId, raw, usage) => {
      const output = parseStructured(ChapterCandidateOutputSchema, raw);
      const completed = await services.runs.completeProseCandidate(randomUUID(), {
        projectId: input.projectId,
        runId,
        title: continuation ? '继续生成候选' : '章节生成候选',
        candidateType: 'full',
        completeness: 'complete',
        blocks: [
          ...(continuation
            ? continuation.receivedText
                .split(/\n\s*\n/u)
                .map((text) => text.trim())
                .filter(Boolean)
                .map((text) => ({
                  blockType: 'paragraph' as const,
                  text,
                  attributes: {},
                }))
            : []),
          ...proseBlocks(output),
        ],
        usage,
      });
      return {
        run: completed.run,
        candidateIds: [completed.candidate.candidateId],
        resultRefs: completed.run.resultRefs,
      };
    },
  });
}

async function rewriteWorkflow({
  services,
  requestId,
  operation,
  parameters,
}: GenerationWorkflowContext) {
  const input = operation.input;
  if (input.intent.runType !== 'rewrite') return workflowMismatch('rewrite', input.intent.runType);
  const intent = input.intent;
  const chapterId = requireChapter(input.chapterId);
  const draft = requireDraft(input.baseDraftId, input.baseDraftRevision);
  const provider = createProviderAdapter(operation.provider, operation.credential);
  const resolved = services.sources.resolveRewrite(
    input.projectId,
    chapterId,
    draft.baseDraftId,
    draft.baseDraftRevision,
    intent.scope,
  );
  const constraints = services.constraints.build({
    projectId: input.projectId,
    chapterId,
    taskType: 'rewrite',
    ...generationConstraintBudget(
      operation.provider,
      resolved.sourceText.length * 2,
      {
        instruction: intent.instruction,
        sourceText: resolved.sourceText,
      },
      parameters,
    ),
    query: retrievalHint(intent.instruction),
  });
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'rewrite',
    promptId: rewritePrompt.promptId,
    promptVersion: rewritePrompt.version,
  });
  const bundle = rewritePrompt.build({
    constraintHash: constraints.constraintHash,
    constraintContext: serializeConstraintPackage(constraints),
    targetLanguage: intent.targetLanguage,
    instruction: intent.instruction,
    sourceText: resolved.sourceText,
  });
  return services.runtime.startStructured({
    requestId,
    run: runSettings(
      input,
      'rewrite',
      rewritePrompt,
      'structured',
      operation,
      profile,
      constraints,
      resolved.inputSources,
    ),
    provider,
    requestFor: (runId) =>
      request(runId, operation.provider, bundle, resolved.sourceText.length * 2, parameters),
    partialOnFailure: intent.scope.scopeType !== 'candidate_selection',
    complete: async (runId, raw, usage) => {
      const output = parseStructured(RewriteOutputSchema, raw);
      const completed = await services.runs.completeProseCandidate(randomUUID(), {
        projectId: input.projectId,
        runId,
        title: intent.scope.scopeType === 'candidate_selection' ? '定点返修建议稿' : '改写候选',
        candidateType: resolved.candidateType ?? 'rewrite',
        completeness: 'complete',
        blocks: resolved.buildBlocks(output.replacement),
        ...(resolved.sourceVersionId === undefined
          ? {}
          : { sourceVersionId: resolved.sourceVersionId }),
        sourceMappings: resolved.sourceMappings,
        usage,
      });
      return {
        run: completed.run,
        candidateIds: [completed.candidate.candidateId],
        resultRefs: completed.run.resultRefs,
      };
    },
  });
}

async function mergeWorkflow({
  services,
  requestId,
  operation,
  parameters,
}: GenerationWorkflowContext) {
  const input = operation.input;
  if (input.intent.runType !== 'merge') return workflowMismatch('merge', input.intent.runType);
  const intent = input.intent;
  const chapterId = requireChapter(input.chapterId);
  requireDraft(input.baseDraftId, input.baseDraftRevision);
  const provider = createProviderAdapter(operation.provider, operation.credential);
  const resolved = services.sources.resolveMerge(input.projectId, chapterId, intent.mapping);
  const constraints = services.constraints.build({
    projectId: input.projectId,
    chapterId,
    taskType: 'merge',
    ...generationConstraintBudget(
      operation.provider,
      resolved.sources.reduce((total, source) => total + source.text.length, 0) * 1.5,
      { instruction: intent.instruction, sources: resolved.sources },
      parameters,
    ),
    query: retrievalHint(intent.instruction ?? '融合作者选定的来源单元'),
  });
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'merge',
    promptId: mergePrompt.promptId,
    promptVersion: mergePrompt.version,
  });
  const bundle = mergePrompt.build({
    constraintHash: constraints.constraintHash,
    constraintContext: serializeConstraintPackage(constraints),
    targetLanguage: intent.targetLanguage,
    sources: [...resolved.sources],
    instruction: intent.instruction,
  });
  return services.runtime.startStructured({
    requestId,
    run: runSettings(
      input,
      'merge',
      mergePrompt,
      'structured',
      operation,
      profile,
      constraints,
      resolved.inputSources,
    ),
    provider,
    requestFor: (runId) =>
      request(
        runId,
        operation.provider,
        bundle,
        resolved.sources.reduce((total, source) => total + source.text.length, 0) * 1.5,
        parameters,
      ),
    partialOnFailure: true,
    complete: async (runId, raw, usage) => {
      const output = parseStructured(ChapterCandidateOutputSchema, raw);
      const completed = await services.runs.completeProseCandidate(randomUUID(), {
        projectId: input.projectId,
        runId,
        title: '融合候选',
        candidateType: 'merge',
        completeness: 'complete',
        blocks: proseBlocks(output),
        sourceMappings: resolved.sourceMappings,
        usage,
      });
      return {
        run: completed.run,
        candidateIds: [completed.candidate.candidateId],
        resultRefs: completed.run.resultRefs,
      };
    },
  });
}

async function stateExtractWorkflow({
  services,
  requestId,
  operation,
  parameters,
}: GenerationWorkflowContext) {
  const input = operation.input;
  if (input.intent.runType !== 'state_extract') {
    return workflowMismatch('state_extract', input.intent.runType);
  }
  const intent = input.intent;
  const chapterId = requireChapter(input.chapterId);
  const provider = createProviderAdapter(operation.provider, operation.credential);
  const resolved = services.sources.resolveFinalVersion(
    input.projectId,
    chapterId,
    intent.sourceVersionId,
  );
  const constraints = services.constraints.build({
    projectId: input.projectId,
    chapterId,
    taskType: 'state_extract',
    ...generationConstraintBudget(
      operation.provider,
      Math.max(2_048, resolved.blocks.length * 256),
      resolved.blocks,
      parameters,
    ),
    query: '从当前定稿提取需要作者确认的实体状态和人物弧光变化',
  });
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'state_extract',
    promptId: stateExtractPrompt.promptId,
    promptVersion: stateExtractPrompt.version,
  });
  const bundle = stateExtractPrompt.build({
    constraintHash: constraints.constraintHash,
    constraintContext: serializeConstraintPackage(constraints),
    finalVersionId: resolved.versionId,
    blocks: resolved.blocks.map((block) => ({
      logicalBlockId: block.logicalBlockId,
      content: block.content,
    })),
  });
  return services.runtime.startStructured({
    requestId,
    run: runSettings(
      input,
      'state_extract',
      stateExtractPrompt,
      'structured',
      operation,
      profile,
      constraints,
      resolved.inputSources,
    ),
    provider,
    requestFor: (runId) =>
      request(
        runId,
        operation.provider,
        bundle,
        Math.max(2_048, resolved.blocks.length * 256),
        parameters,
      ),
    partialOnFailure: false,
    complete: async (runId, raw, usage) => {
      const output = parseStructured(StateExtractionOutputSchema, raw);
      await services.stateProposals.completeProviderBatch(randomUUID(), {
        projectId: input.projectId,
        chapterId,
        sourceVersionId: resolved.versionId,
        runId,
        proposals: output.proposals,
        usage,
      });
      const run = services.runs.get({ projectId: input.projectId, runId });
      return { run, candidateIds: [], resultRefs: run.resultRefs };
    },
  });
}

async function candidateReviewWorkflow(
  { services, requestId, operation, parameters }: GenerationWorkflowContext,
  candidateId: string,
  candidateHash: string,
) {
  const input = operation.input;
  const chapterId = requireChapter(input.chapterId);
  if (input.continuationOfRunId !== null || input.scopeType !== 'chapter') {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_INVALID',
      'Candidate review requires a chapter scope and no continuation.',
    );
  }
  const resolved = services.sources.resolveCandidateReview(
    input.projectId,
    chapterId,
    candidateId,
    candidateHash,
  );
  const blocks = resolved.candidate.blocks.map((block) => ({
    candidateBlockId: block.candidateBlockId,
    content: block.text,
  }));
  const outputTokens = Math.max(2_048, Math.min(32_768, blocks.length * 256));
  const constraints = services.constraints.build({
    projectId: input.projectId,
    chapterId,
    taskType: 'validate',
    ...generationConstraintBudget(
      operation.provider,
      outputTokens,
      {
        blocks,
        selectedPlans: resolved.selectedPlans,
      },
      parameters,
    ),
    query: '核对候选稿人物意图、因果条件、连续性、知情、伏笔、世界规则、剧情兑现和文风',
  });
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'validate',
    promptId: candidateReviewPrompt.promptId,
    promptVersion: candidateReviewPrompt.version,
  });
  const bundle = candidateReviewPrompt.build({
    candidateId,
    candidateHash,
    constraintHash: constraints.constraintHash,
    constraintContext: serializeConstraintPackage(constraints, true),
    blocks,
    selectedPlans: resolved.selectedPlans,
  });
  return services.runtime.startStructured({
    requestId,
    run: runSettings(
      input,
      'validate',
      candidateReviewPrompt,
      'structured',
      operation,
      profile,
      constraints,
      [
        {
          sourceType: 'candidate',
          sourceId: candidateId,
          contentHash: candidateHash,
          sourceOrder: 0,
          metadata: { authorityHash: resolved.authorityHash },
        },
      ],
    ),
    provider: createProviderAdapter(operation.provider, operation.credential),
    requestFor: (runId) => request(runId, operation.provider, bundle, outputTokens, parameters),
    partialOnFailure: false,
    complete: async (runId, raw, usage) => {
      const output = parseStructured(CandidateReviewOutputSchema, raw);
      await services.runs.completeCandidateSemanticReview(randomUUID(), {
        projectId: input.projectId,
        chapterId,
        runId,
        candidateId,
        candidateHash,
        authorityHash: resolved.authorityHash,
        constraints,
        selectedPlans: resolved.selectedPlans,
        output,
        usage,
      });
      const run = services.runs.get({ projectId: input.projectId, runId });
      return { run, candidateIds: [], resultRefs: run.resultRefs };
    },
  });
}

async function validateWorkflow({
  services,
  requestId,
  operation,
  parameters,
}: GenerationWorkflowContext) {
  const input = operation.input;
  if (input.intent.runType !== 'validate')
    return workflowMismatch('validate', input.intent.runType);
  const intent = input.intent;
  if (intent.memoryRecall) return memoryRecallWorkflow({ services, requestId, operation });
  if (intent.sourceCandidateId && intent.expectedCandidateHash) {
    return candidateReviewWorkflow(
      { services, requestId, operation, parameters },
      intent.sourceCandidateId,
      intent.expectedCandidateHash,
    );
  }
  if (!intent.sourceVersionId) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_INVALID',
      'The Final Version source is missing.',
    );
  }
  const chapterId = requireChapter(input.chapterId);
  const provider = createProviderAdapter(operation.provider, operation.credential);
  const resolved = services.sources.resolveFinalVersion(
    input.projectId,
    chapterId,
    intent.sourceVersionId,
    intent.reviewSnapshot === true,
  );
  await services.validation.runRules(randomUUID(), {
    projectId: input.projectId,
    ...(intent.reviewSnapshot ? { snapshotChapterId: chapterId } : {}),
    sourceVersionId: resolved.versionId,
  });
  const constraints = services.constraints.build({
    projectId: input.projectId,
    chapterId,
    taskType: 'validate',
    ...generationConstraintBudget(
      operation.provider,
      Math.max(2_048, resolved.blocks.length * 256),
      resolved.blocks,
      parameters,
    ),
    query:
      '核对当章目标、人物意图、因果条件、连续性、知情、伏笔、世界规则、兑现、悬念、文风和人物成长',
  });
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'validate',
    promptId: validatePrompt.promptId,
    promptVersion: validatePrompt.version,
  });
  const bundle = validatePrompt.build({
    constraintHash: constraints.constraintHash,
    constraintContext: serializeConstraintPackage(constraints, true),
    versionId: resolved.versionId,
    blocks: resolved.blocks.map((block) => ({
      logicalBlockId: block.logicalBlockId,
      content: block.content,
    })),
  });
  return services.runtime.startStructured({
    requestId,
    run: runSettings(
      input,
      'validate',
      validatePrompt,
      'structured',
      operation,
      profile,
      constraints,
      resolved.inputSources,
    ),
    provider,
    requestFor: (runId) =>
      request(
        runId,
        operation.provider,
        bundle,
        Math.max(2_048, resolved.blocks.length * 256),
        parameters,
      ),
    partialOnFailure: false,
    complete: async (runId, raw, usage) => {
      const output = parseStructured(SemanticValidationOutputSchema, raw);
      await services.validation.completeAiBatch(randomUUID(), {
        projectId: input.projectId,
        chapterId,
        sourceVersionId: resolved.versionId,
        runId,
        output,
        usage,
      });
      const run = services.runs.get({ projectId: input.projectId, runId });
      return { run, candidateIds: [], resultRefs: run.resultRefs };
    },
  });
}

async function ideaExploreWorkflow({
  services,
  requestId,
  operation,
  parameters,
}: GenerationWorkflowContext) {
  const input = operation.input;
  if (input.intent.runType !== 'idea_explore') {
    return workflowMismatch('idea_explore', input.intent.runType);
  }
  const intent = input.intent;
  const scopeId = requireScopeId(input.scopeId);
  const resolved = services.runs.resolveIdeaScopeContext({
    projectId: input.projectId,
    scopeType: input.scopeType,
    scopeId,
    chapterId: input.chapterId,
  });
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'idea_explore',
    promptId: ideaExplorePrompt.promptId,
    promptVersion: ideaExplorePrompt.version,
  });
  const bundle = ideaExplorePrompt.build({
    projectId: input.projectId,
    scopeType: input.scopeType,
    scopeId,
    chapterId: input.chapterId,
    ideaKind: intent.ideaKind,
    divergenceLevel: intent.divergenceLevel,
    depthLevel: intent.depthLevel,
    authorInstruction: intent.authorInstruction,
    context: resolved.context,
    constraintHash: resolved.constraintHash,
    count: intent.count,
  });
  const provider = createProviderAdapter(operation.provider, operation.credential);
  return services.runtime.startStructured({
    requestId,
    run: {
      projectId: input.projectId,
      scopeType: input.scopeType,
      scopeId,
      chapterId: input.chapterId,
      baseDraftId: null,
      baseDraftRevision: null,
      runType: 'idea_explore',
      promptId: ideaExplorePrompt.promptId,
      promptVersion: ideaExplorePrompt.version,
      outputMode: 'structured',
      providerId: operation.provider.id,
      actualModel: operation.provider.model,
      supportStatus: profile.status,
      constraintPackage: null,
      inputSources: resolved.inputSources,
      researchReferences: input.researchReferences,
    },
    provider,
    requestFor: (runId) =>
      request(runId, operation.provider, bundle, Math.max(2_048, intent.count * 2_048), parameters),
    partialOnFailure: false,
    complete: async (runId, raw, usage) => {
      const output = parseStructured(IdeaExploreOutputSchema, raw);
      if (output.ideas.length !== intent.count) {
        throw Object.assign(new Error('The IdeaCard count does not match the request.'), {
          code: 'AI_OUTPUT_INVALID_008',
          retryable: false,
        });
      }
      const completed = await services.runs.completeIdeaCards(randomUUID(), {
        projectId: input.projectId,
        runId,
        ideaKind: intent.ideaKind,
        divergenceLevel: intent.divergenceLevel,
        depthLevel: intent.depthLevel,
        sourceContext: resolved.sourceContext,
        ideas: output.ideas,
        usage,
      });
      return {
        run: completed.run,
        candidateIds: [],
        resultRefs: completed.run.resultRefs,
      };
    },
  });
}

async function journalSummarizeWorkflow({
  services,
  requestId,
  operation,
  parameters,
}: GenerationWorkflowContext) {
  const input = operation.input;
  if (input.intent.runType !== 'journal_summarize') {
    return workflowMismatch('journal_summarize', input.intent.runType);
  }
  const intent = input.intent;
  const scopeId = requireScopeId(input.scopeId);
  if (input.scopeType !== 'project' || scopeId !== input.projectId) {
    throw new GenerationSourceResolverError(
      'GENERATION_SOURCE_NOT_FOUND',
      'Journal summary generation requires the current project scope.',
    );
  }
  const source = services.journal.prepareAiInput(input.projectId, intent.journalEntryId);
  const profile = modelSupport(services, {
    projectId: input.projectId,
    providerId: operation.provider.id,
    providerUpdatedAt: operation.provider.updatedAt,
    model: operation.provider.model,
    taskType: 'journal_summarize',
    promptId: journalSummaryPrompt.promptId,
    promptVersion: journalSummaryPrompt.version,
  });
  const bundle = journalSummaryPrompt.build(source);
  const provider = createProviderAdapter(operation.provider, operation.credential);
  const started = await services.runtime.startStructured({
    requestId,
    run: {
      projectId: input.projectId,
      scopeType: 'project',
      scopeId: input.projectId,
      chapterId: null,
      baseDraftId: null,
      baseDraftRevision: null,
      runType: 'journal_summarize',
      promptId: journalSummaryPrompt.promptId,
      promptVersion: journalSummaryPrompt.version,
      outputMode: 'structured',
      providerId: operation.provider.id,
      actualModel: operation.provider.model,
      supportStatus: profile.status,
      constraintPackage: null,
      inputSources: [
        {
          sourceType: 'journal_entry',
          sourceId: intent.journalEntryId,
          sourceOrder: 0,
          contentHash: source.constraintHash,
          metadata: { periodType: source.periodType },
        },
      ],
      researchReferences: input.researchReferences,
    },
    provider,
    requestFor: (runId) => request(runId, operation.provider, bundle, 4_096, parameters),
    partialOnFailure: false,
    onFailure: async (runId) => {
      await services.journal.markAiFailed(randomUUID(), {
        projectId: input.projectId,
        entryId: intent.journalEntryId,
        generationRunId: runId,
      });
    },
    complete: async (runId, raw, usage) => {
      const output = parseStructured(JournalAiSummaryOutputSchema, raw);
      await services.journal.completeAiSummary(randomUUID(), {
        projectId: input.projectId,
        entryId: intent.journalEntryId,
        runId,
        output,
        usage,
      });
      const run = services.runs.get({ projectId: input.projectId, runId });
      return { run, candidateIds: [], resultRefs: run.resultRefs };
    },
  });
  await services.journal.markAiPending(randomUUID(), {
    projectId: input.projectId,
    entryId: intent.journalEntryId,
    generationRunId: started.run.runId,
    expectedSourceHash: source.constraintHash,
  });
  return started;
}

export const GenerationWorkflowHandlers = {
  skeleton: skeletonWorkflow,
  chapter: chapterWorkflow,
  rewrite: rewriteWorkflow,
  merge: mergeWorkflow,
  validate: validateWorkflow,
  state_extract: stateExtractWorkflow,
  idea_explore: ideaExploreWorkflow,
  journal_summarize: journalSummarizeWorkflow,
} as const satisfies Record<GenerationRunType, GenerationWorkflowHandler>;

// The author command ID owns run creation and replay. Each terminal write is
// a separate atomic operation with its own request ID; reusing the start ID
// would replay the creation result instead of saving the model output.
async function startGeneration(
  services: UtilityGenerationServices,
  requestId: string,
  operation: StartOperation,
) {
  const runType = operation.input.intent.runType;
  const parameters = services.longform
    .getSettings(operation.input.projectId)
    .taskRoutes.find((route) => route.taskType === runType)?.parameters;
  // Validate against the actual selected/fallback connection before creating a run.
  resolveTaskGenerationParameters(operation.provider, parameters, 512);
  return GenerationWorkflowHandlers[runType]({ services, requestId, operation, parameters });
}

export async function executeGenerationOperation(
  services: UtilityGenerationServices,
  requestId: string,
  operation: CoreGenerationOperation,
): Promise<CoreGenerationResult> {
  try {
    switch (operation.operation) {
      case GENERATION_COMMANDS.evaluateModel:
        if (!services.modelEvaluation) throw new Error('Model evaluation service is unavailable.');
        return CoreGenerationResultSchema.parse({
          ok: true,
          operation: operation.operation,
          data: services.modelEvaluation.execute(
            requestId,
            operation.input,
            operation.provider,
            operation.credential,
          ),
        });
      case GENERATION_COMMANDS.start:
        return CoreGenerationResultSchema.parse({
          ok: true,
          operation: operation.operation,
          data: await startGeneration(services, requestId, operation),
        });
      case GENERATION_COMMANDS.getRun:
        return CoreGenerationResultSchema.parse({
          ok: true,
          operation: operation.operation,
          data: services.runs.get(operation.input),
        });
      case GENERATION_COMMANDS.listRuns: {
        const modelEvaluations =
          !operation.input.chapterId && !operation.input.scopeType
            ? (services.modelEvaluation?.list(operation.input.projectId) ?? [])
            : [];
        return CoreGenerationResultSchema.parse({
          ok: true,
          operation: operation.operation,
          data: {
            ...services.runs.list(operation.input),
            ...(modelEvaluations.length ? { modelEvaluations } : {}),
          },
        });
      }
      case GENERATION_COMMANDS.cancel:
        return CoreGenerationResultSchema.parse({
          ok: true,
          operation: operation.operation,
          data: await services.runtime.cancel(requestId, operation.input),
        });
      case GENERATION_COMMANDS.savePartial: {
        const decision = await services.runs.savePartial(requestId, operation.input);
        return CoreGenerationResultSchema.parse({
          ok: true,
          operation: operation.operation,
          data: {
            run: decision.run,
            candidateId: decision.candidate?.candidateId ?? null,
          },
        });
      }
      case GENERATION_COMMANDS.discardPartial: {
        const decision = await services.runs.discardPartial(requestId, operation.input);
        return CoreGenerationResultSchema.parse({
          ok: true,
          operation: operation.operation,
          data: { run: decision.run, candidateId: null },
        });
      }
      case GENERATION_COMMANDS.getModelSupport:
        return CoreGenerationResultSchema.parse({
          ok: true,
          operation: operation.operation,
          data: { profile: services.runs.getModelSupport(operation.input) },
        });
    }
  } catch (error) {
    return CoreGenerationResultSchema.parse({
      ok: false,
      operation: operation.operation,
      errorCode: generationOperationError(error),
    });
  }
}
