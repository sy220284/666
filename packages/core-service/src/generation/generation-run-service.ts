import type { ModelEvaluationCommit } from '../model-evaluation-history.js';
import { prepareMemoryRecall, MEMORY_RECALL_PROMPT_ID } from '../semantic-memory.js';
import { completeMemoryRecall } from '../semantic-memory-completion.js';
import type { MemoryRecallScope } from '@worldforge/contracts';
import { randomUUID } from 'node:crypto';
import { withChapterWorkflowSource } from './chapter-workflow-record.js';

import {
  type ErrorCode,
  type GenerationGetRunInput,
  type GenerationListRunsInput,
  type GenerationModelSupportInput,
  type GenerationRun,
  type ModelSupportProfile,
  type ResearchReference,
} from '@worldforge/contracts';

import {
  BoundedIdempotentPromiseCache,
  IdempotentRequestConflictError,
} from '../bounded-idempotent-promise-cache.js';
import { type DatabaseClock } from '../database/index.js';
import { type ProjectWorkspaceService } from '../project-workspace.js';
import { stableJson } from '../stable-json.js';
import { CANDIDATE_REVIEW_PROMPT_ID } from '../candidate-semantic-context.js';
import { validationVersion, validationSemanticIdentity } from '../validation/validation-model.js';
import { completeProseCandidate, completeSkeletonCandidates } from './candidate-persistence.js';
import {
  completeCandidateSemanticReview,
  type CompleteCandidateSemanticReviewInput,
} from './candidate-semantic-review-completion.js';
import { getModelSupport, upsertModelSupport } from './model-support-repository.js';
import {
  resolveIdeaScopeContext,
  type IdeaScopeContext,
  type IdeaScopeContextInput,
} from './idea-context.js';
import {
  completeIdeaCards,
  type IdeaGenerationCompletion,
  type IdeaGenerationCompletionInput,
} from './idea-persistence.js';
import { discardPartial, recordPartial, savePartial } from './partial-result-service.js';
import {
  persistPreparedResearchReferenceSnapshots,
  persistedResearchSelectionHash,
  researchReferenceMessage,
  researchReferenceSelectionHash,
  snapshotResearchReferences,
} from './research-reference-context.js';
import { generationCreateFingerprint, readGenerationRunReplay } from './run-command-identity.js';
import {
  cancel,
  create,
  fail,
  type GenerationCompletion,
  type GenerationContinuationContext,
  type GenerationPartialDecision,
  type GenerationProseCandidateInput,
  type GenerationRunCreateInput as PersistedGenerationRunCreateInput,
  type GenerationRunIdentity,
  type GenerationRunServiceContext,
  type GenerationRunServiceOptions,
  type GenerationRunStageInput,
  type GenerationSkeletonCompletion,
  type GenerationSkeletonCompletionInput,
  type GenerationUsage,
  get,
  getContinuationContext,
  list,
  markRunning,
  markStage,
  recoverInterrupted,
  updateUsage,
  GenerationRunServiceError,
} from './run-repository.js';

export { GenerationRunServiceError } from './run-repository.js';
export type {
  GenerationRunServiceErrorCode,
  GenerationRunServiceOptions,
  GenerationInputSourceInput,
  GenerationRunIdentity,
  GenerationRunStageInput,
  GenerationUsage,
  GenerationProseCandidateInput,
  GenerationCandidateSourceMappingInput,
  GenerationSkeletonCandidateInput,
  GenerationSkeletonCompletionInput,
  GenerationCompletion,
  GenerationSkeletonCompletion,
  GenerationPartialDecision,
  GenerationContinuationContext,
} from './run-repository.js';
export type { IdeaScopeContext, IdeaScopeContextInput } from './idea-context.js';
export type {
  IdeaGenerationCompletion,
  IdeaGenerationCompletionInput,
} from './idea-persistence.js';

export type GenerationRunCreateInput = Omit<
  PersistedGenerationRunCreateInput,
  'scopeType' | 'scopeId'
> &
  Partial<Pick<PersistedGenerationRunCreateInput, 'scopeType' | 'scopeId'>> & {
    readonly researchReferences?: readonly ResearchReference[];
  };

export interface GenerationRunCreation {
  readonly run: GenerationRun;
  readonly replayed: boolean;
}

const systemClock: DatabaseClock = { now: () => new Date() };
const VALIDATION_SEMANTIC_IDENTITY_METADATA_KEY = '__worldforgeValidationSemanticIdentityV1';

function normalizeCreateInput(input: GenerationRunCreateInput): PersistedGenerationRunCreateInput {
  const { researchReferences: _researchReferences, ...persistedInput } = input;
  const scopeType = persistedInput.scopeType ?? 'chapter';
  const scopeId =
    persistedInput.scopeId ??
    (scopeType === 'chapter'
      ? persistedInput.chapterId
      : scopeType === 'project'
        ? persistedInput.projectId
        : null);
  if (scopeId === null) {
    throw new GenerationRunServiceError(
      'GENERATION_BASE_CONFLICT',
      'A non-chapter GenerationRun requires an explicit scopeId.',
    );
  }
  return withChapterWorkflowSource({ ...persistedInput, scopeType, scopeId });
}

function withValidationSemanticIdentity(
  context: GenerationRunServiceContext,
  input: PersistedGenerationRunCreateInput,
): PersistedGenerationRunCreateInput {
  if (
    input.runType !== 'validate' ||
    input.promptId === CANDIDATE_REVIEW_PROMPT_ID ||
    input.promptId === MEMORY_RECALL_PROMPT_ID
  )
    return input;
  if (input.chapterId === null || input.constraintPackage === null) {
    throw new GenerationRunServiceError(
      'GENERATION_BASE_CONFLICT',
      'Validation GenerationRun requires a chapter scope and ConstraintPackage.',
    );
  }
  const sources = input.inputSources ?? [];
  const versionSource =
    sources.find(
      (source) =>
        source.sourceType === 'version' &&
        (source.metadata?.final === true || source.metadata?.reviewSnapshot === true),
    ) ??
    sources.find(
      (source) =>
        source.sourceType === 'version' &&
        input.constraintPackage?.sourceVersionIds.includes(source.sourceId),
    );
  if (!versionSource) {
    throw new GenerationRunServiceError(
      'GENERATION_BASE_CONFLICT',
      'Validation GenerationRun requires an authoritative Final Version input source.',
    );
  }
  const chapterId = input.chapterId;
  const guide = input.constraintPackage.sections.P1.find(
    (entry) => entry.semanticKey === 'brief:web-novel',
  );
  const identity = context.workspace.readProject(input.projectId, (database) => {
    const resolved = validationVersion(
      database,
      input.projectId,
      versionSource.sourceId,
      versionSource.metadata?.reviewSnapshot === true ? chapterId : undefined,
    );
    if (resolved.version.chapterId !== chapterId) {
      throw new GenerationRunServiceError(
        'GENERATION_BASE_CONFLICT',
        'Validation GenerationRun Final Version input belongs to another chapter.',
      );
    }
    return {
      ...validationSemanticIdentity(database, resolved),
      ...(guide ? { webNovelHash: guide.contentHash } : {}),
    };
  });
  return {
    ...input,
    inputSources: sources.map((source) =>
      source === versionSource
        ? {
            ...source,
            metadata: {
              ...(source.metadata ?? {}),
              [VALIDATION_SEMANTIC_IDENTITY_METADATA_KEY]: identity,
            },
          }
        : source,
    ),
  };
}

function createFingerprint(
  input: PersistedGenerationRunCreateInput,
  researchReferences: readonly ResearchReference[],
): string {
  return stableJson({
    generation: generationCreateFingerprint(input),
    researchReferences,
  });
}

export class GenerationRunService {
  readonly #context: GenerationRunServiceContext;
  readonly #creates = new BoundedIdempotentPromiseCache();

  constructor(workspace: ProjectWorkspaceService, options: GenerationRunServiceOptions = {}) {
    this.#context = {
      workspace,
      clock: options.clock ?? systemClock,
      idFactory: options.idFactory ?? randomUUID,
    };
  }

  prepareMemoryRecall(projectId: string, chapterId: string, scope: MemoryRecallScope) {
    return this.#context.workspace.readProject(projectId, (db) =>
      prepareMemoryRecall(db, projectId, chapterId, scope),
    );
  }

  completeMemoryRecall(requestId: string, input: Parameters<typeof completeMemoryRecall>[1]) {
    return this.#context.workspace.writeProject(requestId, input.projectId, (db) =>
      completeMemoryRecall(db, input, this.#context.clock.now().toISOString()),
    );
  }

  completeCandidateSemanticReview(
    requestId: string,
    input: CompleteCandidateSemanticReviewInput,
  ): Promise<void> {
    return this.#context.workspace.writeProject(requestId, input.projectId, (database) =>
      completeCandidateSemanticReview(database, input, this.#context.clock.now().toISOString()),
    );
  }

  async create(requestId: string, input: GenerationRunCreateInput): Promise<GenerationRun> {
    return (await this.createWithReplay(requestId, input)).run;
  }

  async createWithReplay(
    requestId: string,
    rawInput: GenerationRunCreateInput,
  ): Promise<GenerationRunCreation> {
    const researchReferences = rawInput.researchReferences ?? [];
    const input = normalizeCreateInput(rawInput);
    const fingerprint = createFingerprint(input, researchReferences);
    const cacheKey = `${input.projectId}:${requestId}`;
    try {
      const existing = this.#creates.get<GenerationRun>(cacheKey, fingerprint);
      if (existing) return { run: await existing, replayed: true };
    } catch (error) {
      if (error instanceof IdempotentRequestConflictError) {
        throw new GenerationRunServiceError(
          'GENERATION_RESULT_CONFLICT',
          'The requestId was already used for a different GenerationRun command.',
          { cause: error },
        );
      }
      throw error;
    }

    let replayed = false;
    const operation = Promise.resolve().then(async () => {
      const persisted = readGenerationRunReplay(this.#context.workspace, requestId, input);
      const expectedSelectionHash = researchReferenceSelectionHash(researchReferences);
      if (persisted) {
        const persistedSelectionHash = this.#context.workspace.readProject(
          input.projectId,
          (database) => persistedResearchSelectionHash(database, input.projectId, persisted.runId),
        );
        if (persistedSelectionHash !== null && persistedSelectionHash !== expectedSelectionHash) {
          throw new GenerationRunServiceError(
            'GENERATION_RESULT_CONFLICT',
            'The requestId was already used with a different research reference selection.',
          );
        }
        if (persistedSelectionHash === null) {
          const snapshots = this.#context.workspace.readProject(input.projectId, (database) =>
            snapshotResearchReferences(database, input.projectId, researchReferences),
          );
          await this.#context.workspace.writeProject(
            this.#context.idFactory(),
            input.projectId,
            (database) => {
              persistPreparedResearchReferenceSnapshots(
                database,
                persisted.runId,
                input.projectId,
                researchReferences,
                snapshots,
                this.#context.clock.now().toISOString(),
              );
            },
          );
        }
        replayed = true;
        return persisted;
      }
      if (input.runType === 'idea_explore') {
        resolveIdeaScopeContext(this.#context.workspace, {
          projectId: input.projectId,
          scopeType: input.scopeType,
          scopeId: input.scopeId,
          chapterId: input.chapterId,
        });
      }
      const snapshots = this.#context.workspace.readProject(input.projectId, (database) =>
        snapshotResearchReferences(database, input.projectId, researchReferences),
      );
      const run = await create(
        this.#context,
        requestId,
        withValidationSemanticIdentity(this.#context, input),
      );
      await this.#context.workspace.writeProject(
        this.#context.idFactory(),
        input.projectId,
        (database) => {
          persistPreparedResearchReferenceSnapshots(
            database,
            run.runId,
            input.projectId,
            researchReferences,
            snapshots,
            this.#context.clock.now().toISOString(),
          );
        },
      );
      return run;
    });
    const run = await this.#creates.remember(cacheKey, fingerprint, operation);
    return { run, replayed };
  }

  get(raw: GenerationGetRunInput): GenerationRun {
    return get(this.#context, raw);
  }

  list(raw: GenerationListRunsInput): {
    readonly runs: readonly GenerationRun[];
  } {
    return list(this.#context, raw);
  }

  getContinuationContext(input: GenerationRunIdentity): GenerationContinuationContext {
    return getContinuationContext(this.#context, input);
  }

  getResearchReferenceMessage(input: GenerationRunIdentity): string | null {
    return this.#context.workspace.readProject(input.projectId, (database) =>
      researchReferenceMessage(database, input.projectId, input.runId),
    );
  }

  markRunning(requestId: string, input: GenerationRunIdentity): Promise<GenerationRun> {
    return markRunning(this.#context, requestId, input);
  }

  markStage(requestId: string, input: GenerationRunStageInput): Promise<GenerationRun> {
    return markStage(this.#context, requestId, input);
  }

  updateUsage(
    requestId: string,
    input: GenerationRunIdentity & GenerationUsage,
  ): Promise<GenerationRun> {
    return updateUsage(this.#context, requestId, input);
  }

  recordPartial(
    requestId: string,
    input: GenerationRunIdentity & { readonly text: string },
  ): Promise<GenerationRun> {
    return recordPartial(this.#context, requestId, input);
  }

  cancel(
    requestId: string,
    input: GenerationRunIdentity,
    partialText?: string,
  ): Promise<GenerationRun> {
    return cancel(this.#context, requestId, input, partialText);
  }

  fail(
    requestId: string,
    input: GenerationRunIdentity & {
      readonly errorCode: ErrorCode;
      readonly retryable: boolean;
      readonly partialText?: string;
    },
  ): Promise<GenerationRun> {
    return fail(this.#context, requestId, input);
  }

  completeProseCandidate(
    requestId: string,
    input: GenerationProseCandidateInput,
  ): Promise<GenerationCompletion> {
    return completeProseCandidate(this.#context, requestId, input);
  }

  completeSkeletonCandidates(
    requestId: string,
    input: GenerationSkeletonCompletionInput,
  ): Promise<GenerationSkeletonCompletion> {
    return completeSkeletonCandidates(this.#context, requestId, input);
  }

  savePartial(requestId: string, input: GenerationRunIdentity): Promise<GenerationPartialDecision> {
    return savePartial(this.#context, requestId, input);
  }

  discardPartial(
    requestId: string,
    input: GenerationRunIdentity,
  ): Promise<GenerationPartialDecision> {
    return discardPartial(this.#context, requestId, input);
  }

  recoverInterrupted(requestId: string, projectId: string): Promise<number> {
    return recoverInterrupted(this.#context, requestId, projectId);
  }

  resolveIdeaScopeContext(input: IdeaScopeContextInput): IdeaScopeContext {
    return resolveIdeaScopeContext(this.#context.workspace, input);
  }

  completeIdeaCards(
    requestId: string,
    input: IdeaGenerationCompletionInput,
  ): Promise<IdeaGenerationCompletion> {
    return completeIdeaCards(this.#context, requestId, input);
  }

  getModelSupport(raw: GenerationModelSupportInput): ModelSupportProfile {
    return getModelSupport(this.#context, raw);
  }

  upsertModelSupport(
    requestId: string,
    projectId: string,
    raw: ModelSupportProfile,
    receipt?: ModelEvaluationCommit,
  ): Promise<ModelSupportProfile> {
    return upsertModelSupport(this.#context, requestId, projectId, raw, receipt);
  }
}
