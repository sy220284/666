import { z } from 'zod';

import { StateProposalDraftSchema } from './state-proposal.js';
import { ProjectIdSchema } from './task-protocol.js';

export const PromptTaskTypeSchema = z.enum([
  'skeleton',
  'chapter',
  'rewrite',
  'merge',
  'validate',
  'state_extract',
  'idea_explore',
  'journal_summarize',
]);
export const PromptOutputModeSchema = z.enum(['structured', 'text']);
export const ProviderProtocolSchema = z.enum(['openai_compatible', 'anthropic', 'custom']);
export const PromptIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9._-]*$/);
export const ConstraintHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const PromptMetadataSchema = z.strictObject({
  promptId: PromptIdSchema,
  promptVersion: z.number().int().positive(),
  taskType: PromptTaskTypeSchema,
  constraintHash: ConstraintHashSchema,
});

export const PromptMessageSchema = z.strictObject({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(2_000_000),
});

export const StructuredOutputRequestSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-z][a-z0-9_]*$/),
  schema: z.record(z.string(), z.unknown()),
});

export const GenerationRequestSchema = z.strictObject({
  runId: z.uuid(),
  model: z.string().min(1).max(256),
  systemPrompt: z.string().min(1).max(2_000_000),
  messages: z.array(PromptMessageSchema).max(512),
  maxOutputTokens: z.number().int().positive().max(1_000_000),
  temperature: z.number().finite().min(0).max(2).optional(),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
  // Client-side visible-text estimate only. Never serialize this as an API field.
  localOutputTokenLimit: z.number().int().min(512).max(1_000_000).optional(),
  structuredOutput: StructuredOutputRequestSchema.optional(),
  metadata: PromptMetadataSchema,
});

export const ProviderEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('connected') }),
  z.strictObject({ type: z.literal('delta'), text: z.string().min(1).max(65_536) }),
  z
    .strictObject({
      type: z.literal('usage'),
      inputTokens: z.number().int().nonnegative().optional(),
      outputTokens: z.number().int().nonnegative().optional(),
    })
    .refine((event) => event.inputTokens !== undefined || event.outputTokens !== undefined, {
      message: 'Usage requires at least one token count.',
    }),
  z.strictObject({
    type: z.literal('completed'),
    finishReason: z.string().min(1).max(128).optional(),
  }),
  z.strictObject({
    type: z.literal('warning'),
    code: z.string().min(1).max(128),
    message: z.string().min(1).max(512),
  }),
]);

export const CharacterIntentionSchema = z.strictObject({
  characterId: z.string().min(1).max(128),
  intention: z.string().min(1).max(4_096),
});

export const SkeletonBeatSchema = z.strictObject({
  beatId: z.string().min(1).max(128),
  order: z.number().int().positive(),
  event: z.string().min(1).max(16_384),
  cause: z.string().max(16_384),
  consequence: z.string().max(16_384),
  informationReleased: z.array(z.string().min(1).max(4_096)).max(256),
  characterIntentions: z.array(CharacterIntentionSchema).max(256),
  transitionToNext: z.string().min(1).max(4_096).optional(),
});

const branchText = z.string().trim().min(1).max(2_048);
const branchEvidenceIds = z.array(z.string().trim().min(1).max(1_000)).max(12);
const branchBeatIds = z.array(z.string().trim().min(1).max(128)).max(16);

export const SkeletonBranchAnalysisSchema = z.strictObject({
  distinctChoice: branchText,
  prerequisites: z
    .array(
      z.strictObject({
        condition: branchText,
        state: z.enum(['evidence_available', 'requires_setup', 'uncertain']),
        evidenceIds: branchEvidenceIds,
        setupBeatIds: branchBeatIds,
      }),
    )
    .max(12),
  foreshadowing: z
    .array(
      z.strictObject({
        subject: branchText,
        decision: z.enum(['plant', 'reinforce', 'reveal', 'preserve_secret']),
        timing: branchText,
        evidenceIds: branchEvidenceIds,
        beatIds: branchBeatIds,
      }),
    )
    .max(12),
  contradictions: z
    .array(
      z.strictObject({
        concern: branchText,
        mitigation: branchText,
        evidenceIds: branchEvidenceIds,
        beatIds: branchBeatIds,
      }),
    )
    .max(12),
  projectedConsequences: z.array(branchText).max(12),
  nextGoal: z.string().trim().max(2_048),
  readerExpectation: z.string().trim().max(2_048),
  tradeoff: z.string().trim().max(2_048),
});

const SkeletonCandidateLegacyShapeSchema = z.strictObject({
  titleSuggestion: z.string().min(1).max(512).optional(),
  tendency: z.string().max(512),
  beats: z.array(SkeletonBeatSchema).min(1).max(256),
  endingHook: z.string().max(16_384),
  risks: z.array(z.string().min(1).max(4_096)).max(256),
});

function validateSkeletonBeatIdentity(
  output: z.infer<typeof SkeletonCandidateLegacyShapeSchema>,
  context: z.core.$RefinementCtx,
): void {
  const beatIds = new Set<string>();
  const orders = new Set<number>();
  for (const beat of output.beats) {
    if (beatIds.has(beat.beatId)) {
      context.addIssue({
        code: 'custom',
        message: `Duplicate beatId: ${beat.beatId}`,
        path: ['beats'],
      });
    }
    if (orders.has(beat.order)) {
      context.addIssue({
        code: 'custom',
        message: `Duplicate beat order: ${beat.order}`,
        path: ['beats'],
      });
    }
    beatIds.add(beat.beatId);
    orders.add(beat.order);
  }
}

function validateSkeletonBranch(
  output: {
    readonly beats: readonly { readonly beatId: string }[];
    readonly branchAnalysis?: z.infer<typeof SkeletonBranchAnalysisSchema> | undefined;
  },
  context: z.core.$RefinementCtx,
): void {
  const analysis = output.branchAnalysis;
  if (!analysis) return;
  const beats = new Set(output.beats.map((beat) => beat.beatId));
  const references = [
    ...analysis.prerequisites.map((item) => item.setupBeatIds),
    ...analysis.foreshadowing.map((item) => item.beatIds),
    ...analysis.contradictions.map((item) => item.beatIds),
  ].flat();
  if (references.some((id) => !beats.has(id))) {
    context.addIssue({
      code: 'custom',
      path: ['branchAnalysis'],
      message: 'Branch analysis references an unknown beat ID.',
    });
  }
  if (
    analysis.prerequisites.some(
      (item) => item.state === 'evidence_available' && item.evidenceIds.length === 0,
    )
  ) {
    context.addIssue({
      code: 'custom',
      path: ['branchAnalysis', 'prerequisites'],
      message: 'Evidence-available prerequisites require evidence IDs.',
    });
  }
}

export const SkeletonCandidateOutputV1Schema = SkeletonCandidateLegacyShapeSchema.superRefine(
  validateSkeletonBeatIdentity,
);
export const SkeletonCandidateOutputV2Schema = SkeletonCandidateLegacyShapeSchema.extend({
  branchAnalysis: SkeletonBranchAnalysisSchema,
})
  .superRefine(validateSkeletonBeatIdentity)
  .superRefine(validateSkeletonBranch);

// Stored candidates/revisions may predate branch analysis or contain an author edit.
export const SkeletonCandidateOutputSchema = SkeletonCandidateLegacyShapeSchema.extend({
  branchAnalysis: SkeletonBranchAnalysisSchema.optional(),
})
  .superRefine(validateSkeletonBeatIdentity)
  .superRefine(validateSkeletonBranch);

export const SkeletonCandidateBatchOutputV1Schema = z.strictObject({
  candidates: z.array(SkeletonCandidateOutputV1Schema).min(1).max(5),
});
export const SkeletonCandidateBatchOutputV2Schema = z.strictObject({
  candidates: z.array(SkeletonCandidateOutputV2Schema).min(1).max(5),
});
export const SkeletonCandidateBatchOutputSchema = z.strictObject({
  candidates: z.array(SkeletonCandidateOutputSchema).min(1).max(5),
});

export const ChapterCandidateBlockSchema = z.strictObject({
  temporaryId: z.string().min(1).max(128),
  beatId: z.string().min(1).max(128).optional(),
  type: z.enum(['paragraph', 'dialogue', 'heading', 'separator']),
  content: z.string().min(1).max(200_000),
});

export const ChapterCandidateOutputSchema = z
  .strictObject({
    blocks: z.array(ChapterCandidateBlockSchema).min(1).max(10_000),
  })
  .superRefine((output, context) => {
    const temporaryIds = new Set<string>();
    for (const block of output.blocks) {
      if (temporaryIds.has(block.temporaryId)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate temporaryId: ${block.temporaryId}`,
          path: ['blocks'],
        });
      }
      temporaryIds.add(block.temporaryId);
    }
  });

export const SkeletonCandidateJsonSchema = z.toJSONSchema(SkeletonCandidateOutputV1Schema);
export const SkeletonCandidateBatchJsonV1Schema = z.toJSONSchema(
  SkeletonCandidateBatchOutputV1Schema,
);
export const SkeletonCandidateBatchJsonV2Schema = z.toJSONSchema(
  SkeletonCandidateBatchOutputV2Schema,
);
export const SkeletonCandidateBatchJsonSchema = SkeletonCandidateBatchJsonV1Schema;
export const ChapterCandidateJsonSchema = z.toJSONSchema(ChapterCandidateOutputSchema);

export const ModelSupportStatusSchema = z.enum(['verified', 'limited', 'unverified']);
const CanonicalModelSupportProfileSchema = z.strictObject({
  providerId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  model: z.string().min(1).max(256),
  taskType: PromptTaskTypeSchema,
  promptId: PromptIdSchema,
  promptVersion: z.number().int().positive(),
  status: ModelSupportStatusSchema,
  evaluatedAt: z.iso.datetime().optional(),
  fixtureSetVersion: z.string().min(1).max(128).optional(),
  metrics: z.record(z.string(), z.number().finite()).optional(),
  limitations: z.array(z.string().min(1).max(4_096)).max(256),
});
export const ModelSupportProfileSchema = z.preprocess((input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const profile = input as Record<string, unknown>;
  return profile.status === 'untested' ? { ...profile, status: 'unverified' } : input;
}, CanonicalModelSupportProfileSchema);

export const RequiredBeatSchema = z.strictObject({
  beatId: z.string().min(1).max(128),
  event: z.string().min(1).max(16_384),
});

export const SkeletonPromptInputSchema = z.strictObject({
  constraintHash: ConstraintHashSchema,
  targetLanguage: z.string().min(2).max(32),
  chapterGoal: z.string().min(1).max(32_768),
  requiredBeats: z.array(RequiredBeatSchema).max(256),
  tendency: z.string().max(512),
});

export const ChapterPromptInputSchema = z.strictObject({
  projectId: ProjectIdSchema.optional(),
  constraintHash: ConstraintHashSchema,
  targetLanguage: z.string().min(2).max(32),
  chapterGoal: z.string().min(1).max(32_768),
  beats: z.array(RequiredBeatSchema).min(1).max(256),
  targetCharacters: z.number().int().positive().max(200_000),
  outputMode: PromptOutputModeSchema,
});

export const PromptConstraintContextSchema = z.string().min(1).max(2_000_000);
export const ProductionSkeletonPromptInputSchema = SkeletonPromptInputSchema.extend({
  constraintContext: PromptConstraintContextSchema,
  candidateCount: z.number().int().min(1).max(5).default(3),
}).strict();

// The two non-Skeleton paths retain their original resolved input contract.
const ResolvedSceneBeatsSourceSchema = z.strictObject({
  sourceType: z.literal('canonical_scene_beats'),
  sceneBeatIds: z.array(z.uuid()).min(1).max(256),
  beats: z.array(RequiredBeatSchema).min(1).max(256),
});
const ResolvedDirectGoalSourceSchema = z.strictObject({
  sourceType: z.literal('direct_chapter_goal'),
  chapterGoal: z.string().trim().min(1).max(32_768),
});

// Historical Prompt v1 reduced Skeleton revisions to event-only beats.
export const ResolvedChapterGenerationSourceV1Schema = z.discriminatedUnion('sourceType', [
  z.strictObject({
    sourceType: z.literal('skeleton_candidate'),
    selectedSkeletonCandidateId: z.uuid(),
    beats: z.array(RequiredBeatSchema).min(1).max(256),
  }),
  ResolvedSceneBeatsSourceSchema,
  ResolvedDirectGoalSourceSchema,
]);

// Prompt v2 consumes the exact validated author-selected revision, preserving
// causal links, character intentions, information releases and the ending hook.
export const ResolvedChapterGenerationSourceSchema = z.discriminatedUnion('sourceType', [
  z.strictObject({
    sourceType: z.literal('skeleton_candidate'),
    selectedSkeletonCandidateId: z.uuid(),
    structuredPayload: SkeletonCandidateOutputSchema,
  }),
  ResolvedSceneBeatsSourceSchema,
  ResolvedDirectGoalSourceSchema,
]);

export const ProductionChapterPromptInputV1Schema = z.strictObject({
  constraintHash: ConstraintHashSchema,
  constraintContext: PromptConstraintContextSchema,
  targetLanguage: z.string().min(2).max(32),
  source: ResolvedChapterGenerationSourceV1Schema,
  targetCharacters: z.number().int().positive().max(200_000),
  styleInstructions: z.array(z.string().trim().min(1).max(2_000)).max(32).default([]),
  outputMode: PromptOutputModeSchema,
  continuation: z
    .strictObject({
      originalRunId: z.uuid(),
      receivedText: z.string().min(1).max(2_000_000),
      originalPromptId: PromptIdSchema,
      originalPromptVersion: z.number().int().positive(),
      originalConstraintHash: ConstraintHashSchema,
    })
    .optional(),
});

export const ProductionChapterPromptInputSchema = ProductionChapterPromptInputV1Schema.extend({
  previousCandidateExcerpt: z.string().min(1).max(1600).optional(),
  source: ResolvedChapterGenerationSourceSchema,
}).strict();

export const RewritePromptInputSchema = z.strictObject({
  constraintHash: ConstraintHashSchema,
  constraintContext: PromptConstraintContextSchema,
  targetLanguage: z.string().min(2).max(32),
  instruction: z.string().trim().min(1).max(8_000),
  sourceText: z.string().min(1).max(200_000),
});
export const RewriteOutputSchema = z.strictObject({
  replacement: z.string().min(1).max(200_000),
  rationale: z.string().min(1).max(8_000).optional(),
});

export const MergePromptInputSchema = z.strictObject({
  constraintHash: ConstraintHashSchema,
  constraintContext: PromptConstraintContextSchema,
  targetLanguage: z.string().min(2).max(32),
  sources: z
    .array(
      z.strictObject({
        candidateId: z.uuid(),
        text: z.string().min(1).max(400_000),
      }),
    )
    .min(2)
    .max(20),
  instruction: z.string().trim().min(1).max(8_000).optional(),
});

export const PromptDocumentBlockSchema = z.strictObject({
  logicalBlockId: z.uuid(),
  content: z.string().max(200_000),
});
export const SemanticValidationPromptInputSchema = z.strictObject({
  constraintHash: ConstraintHashSchema,
  constraintContext: PromptConstraintContextSchema,
  versionId: z.uuid(),
  blocks: z.array(PromptDocumentBlockSchema).min(1).max(50_000),
});
function semanticValidationIssueSchema(maxEvidenceIdLength: number) {
  return z
    .strictObject({
      type: z.string().trim().min(1).max(120),
      severity: z.enum(['high', 'medium', 'low', 'info']),
      logicalBlockId: z.uuid().optional(),
      quote: z.string().min(1).max(2_000).optional(),
      rationale: z.string().trim().min(1).max(8_000),
      evidenceIds: z.array(z.string().trim().min(1).max(maxEvidenceIdLength)).max(100),
      suggestion: z.string().trim().min(1).max(8_000).optional(),
      confidence: z.number().finite().min(0).max(1),
    })
    .superRefine((issue, context) => {
      if (issue.severity === 'high' && issue.evidenceIds.length === 0) {
        context.addIssue({
          code: 'custom',
          path: ['evidenceIds'],
          message: 'High-severity semantic issues require evidence.',
        });
      }
    });
}

export const SemanticValidationIssueSchema = semanticValidationIssueSchema(1_000);
export const SemanticValidationOutputLegacySchema = z.strictObject({
  issues: z.array(semanticValidationIssueSchema(240)).max(2_000),
});
export const SemanticValidationOutputSchema = z.strictObject({
  issues: z.array(SemanticValidationIssueSchema).max(2_000),
});

export const StateExtractionPromptInputSchema = z.strictObject({
  constraintHash: ConstraintHashSchema,
  constraintContext: PromptConstraintContextSchema,
  finalVersionId: z.uuid(),
  blocks: z.array(PromptDocumentBlockSchema).min(1).max(50_000),
});
export const StateExtractionOutputSchema = z.strictObject({
  proposals: z.array(StateProposalDraftSchema).max(200),
});

export const RewriteOutputJsonSchema = z.toJSONSchema(RewriteOutputSchema);
export const SemanticValidationOutputJsonSchema = z.toJSONSchema(SemanticValidationOutputSchema);
export const SemanticValidationOutputLegacyJsonSchema = z.toJSONSchema(
  SemanticValidationOutputLegacySchema,
);
export const StateExtractionOutputJsonSchema = z.toJSONSchema(StateExtractionOutputSchema);

export type ContractSchema<T> = z.ZodType<T>;
export type PromptTaskType = z.infer<typeof PromptTaskTypeSchema>;
export type PromptOutputMode = z.infer<typeof PromptOutputModeSchema>;
export type PromptMetadata = z.infer<typeof PromptMetadataSchema>;
export type GenerationRequest = z.infer<typeof GenerationRequestSchema>;
export type ProviderEvent = z.infer<typeof ProviderEventSchema>;
export type SkeletonCandidateOutput = z.infer<typeof SkeletonCandidateOutputSchema>;
export type SkeletonCandidateBatchOutput = z.infer<typeof SkeletonCandidateBatchOutputSchema>;
export type ChapterCandidateOutput = z.infer<typeof ChapterCandidateOutputSchema>;
export type ModelSupportProfile = z.infer<typeof ModelSupportProfileSchema>;
export type ModelSupportStatus = z.infer<typeof ModelSupportStatusSchema>;
export type SkeletonPromptInput = z.infer<typeof SkeletonPromptInputSchema>;
export type ChapterPromptInput = z.infer<typeof ChapterPromptInputSchema>;
export type ProductionSkeletonPromptInput = z.infer<typeof ProductionSkeletonPromptInputSchema>;
export type ProductionChapterPromptInputV1 = z.infer<typeof ProductionChapterPromptInputV1Schema>;
export type ProductionChapterPromptInput = z.infer<typeof ProductionChapterPromptInputSchema>;
export type RequiredBeat = z.infer<typeof RequiredBeatSchema>;
export type ResolvedChapterGenerationSource = z.infer<typeof ResolvedChapterGenerationSourceSchema>;
export type RewritePromptInput = z.infer<typeof RewritePromptInputSchema>;
export type RewriteOutput = z.infer<typeof RewriteOutputSchema>;
export type MergePromptInput = z.infer<typeof MergePromptInputSchema>;
export type SemanticValidationPromptInput = z.infer<typeof SemanticValidationPromptInputSchema>;
export type SemanticValidationOutput = z.infer<typeof SemanticValidationOutputSchema>;
export type StateExtractionPromptInput = z.infer<typeof StateExtractionPromptInputSchema>;
export type StateExtractionOutput = z.infer<typeof StateExtractionOutputSchema>;
