import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import * as publicContracts from '@worldforge/contracts';
import type { WorldforgeBridge as PublicWorldforgeBridge } from '@worldforge/contracts';
import * as appRuntimeContracts from '../../packages/contracts/src/app-runtime-contracts.js';
import * as sourceCompatibilityRoot from '../../packages/contracts/src/index.js';
import * as protocolRegistry from '../../packages/contracts/src/protocol-registry.js';
import type { WorldforgeBridge as InternalWorldforgeBridge } from '../../packages/contracts/src/worldforge-bridge.js';

type IsExact<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? (<T>() => T extends B ? 1 : 2) extends <T>() => T extends A ? 1 : 2
      ? true
      : false
    : false;

const bridgeSurfaceIsExact: IsExact<PublicWorldforgeBridge, InternalWorldforgeBridge> = true;
const APPROVED_RUNTIME_EXPORT_ADDITIONS = [
  'StudyFeedSchema',
  'StudyEntrySchema',
  'StudySnapshotSchema',
  'StudyMethodSchema',
  'StudyFindingSchema',
  'StudyAnalysisSchema',
  'StudyChapterSchema',
  'StudyReportSchema',
  'StudyPayloadSchema',
  'StudyItemSchema',
  'StudyActionSchema',
  'StudyInputSchema',
  'StudyResponseSchema',
  'StudyCommandSchema',
  'StudyResultSchema',
  'PublicationInputSchema',
  'PublicationCommandSchema',
  'MemoryRecallScopeSchema',
  'MemoryRecallRequestSchema',
  'MemoryRecallSelectionSchema',
  'MemoryRecallPassageSchema',
  'MemoryRecallPreviewSchema',
  'MemoryRecallOutputSchema',
  'MemoryRecallEvidenceSchema',
  'MemoryRecallResultSchema',
  'memoryIntentKey',
  'ChapterWorkflowRecordSchema',
  // Author-triggered bounded writing adaptation; no automatic quality verification.
  'ModelEvaluationInputSchema',
  'ModelEvaluationReportSchema',
  'GenerationEvaluateModelCommandSchema',
  'ModelEvaluationEnvelopeSchema',
  'modelParameterSupport',
  'officialProviderHost',
  // 2026-12-30 reference workflow preferences and read-only model directory.
  'ProjectCategorySchema',
  'WORKFLOW_STAGE_IDS',
  'WorkflowStageIdSchema',
  'WorkflowStagesSchema',
  'ProjectPreferenceSchema',
  'ProjectPreferencesSchema',
  'ProviderModelIdSchema',
  'ProviderModelCatalogInputSchema',
  'ProviderModelCatalogResultSchema',
  'ProviderListModelsCommandSchema',
  'ProviderCancelSignInCommandSchema',
  'ProviderCancelSignInResultSchema',
  'ProviderModelCatalogEnvelopeSchema',
  'AiTaskRouteCandidateSchema',
  'AiTaskRouteResolutionResultSchema',
  'AiTaskRouteResolutionSchema',
  'AiTaskRouteResolveInputSchema',
  'AiTaskRouteSchema',
  'AIReviewCatalogSchema',
  'AIReviewSummarySchema',
  'CentralBridgeCommandSchema',
  // M13-01 versioned compatibility and new reader evidence schemas.
  'ResolvedChapterGenerationSourceV1Schema',
  'ProductionChapterPromptInputV1Schema',
  'SemanticValidationOutputLegacySchema',
  'SemanticValidationOutputLegacyJsonSchema',
  // M13-01 candidate review, point repair and versioned branch plans.
  'CandidateReviewOutputSchema',
  'CandidateReviewOutputJsonSchema',
  'CandidateReviewPromptInputSchema',
  'CandidateSemanticReviewSchema',
  'CandidateRewriteAnchorSchema',
  'SkeletonBranchAnalysisSchema',
  'SkeletonCandidateOutputV1Schema',
  'SkeletonCandidateOutputV2Schema',
  'SkeletonCandidateBatchOutputV1Schema',
  'SkeletonCandidateBatchOutputV2Schema',
  'SkeletonCandidateBatchJsonV1Schema',
  'SkeletonCandidateBatchJsonV2Schema',
  'AIReviewProposalTypeSchema',
  'CanonFactProposalDraftSchema',
  'CanonFactProposalValueSchema',
  'CharacterRelationshipCategorySchema',
  'CharacterRelationshipInvalidateCommandSchema',
  'CharacterRelationshipInvalidateInputSchema',
  'CharacterRelationshipProposalDraftSchema',
  'CharacterRelationshipProposalValueSchema',
  'CharacterRelationshipRecordStatusSchema',
  'CharacterRelationshipSchema',
  'CharacterRelationshipSetCommandSchema',
  'CharacterRelationshipSetInputSchema',
  'CoreIdeaOperationSchema',
  'CoreIdeaResultSchema',
  'CoreLongformAiOperationSchema',
  'CoreLongformAiResultSchema',
  'CoreResearchOperationSchema',
  'CoreResearchResultSchema',
  'CoreStoryKnowledgeOperationSchema',
  'CoreStoryKnowledgeResultSchema',
  'EntityCreateProposalDraftSchema',
  'EntityCreateProposalValueSchema',
  'EntityStateProposalValueSchema',
  'EntityStateSemanticKindSchema',
  'ForeshadowingProposalDraftSchema',
  'ForeshadowingProposalValueSchema',
  'GenerationScopeSchema',
  'GenerationScopeTypeSchema',
  'IDEA_CAPSULE_BRIDGE_COMMAND',
  'IDEA_CAPSULE_COMMANDS',
  'IDEA_CAPSULE_IPC_CHANNELS',
  'IdeaCardSchema',
  'IdeaConversionApplyInputSchema',
  'IdeaConversionApplyResultSchema',
  'IdeaConversionPreviewInputSchema',
  'IdeaConversionPreviewSchema',
  'IdeaConversionSchema',
  'IdeaConversionStatusSchema',
  'IdeaConversionTargetSchema',
  'IdeaConversionTargetTypeSchema',
  'IdeaCreateInputSchema',
  'IdeaDepthLevelSchema',
  'IdeaDetailSchema',
  'IdeaDivergenceLevelSchema',
  'IdeaExploreOutputItemSchema',
  'IdeaExploreOutputJsonSchema',
  'IdeaExploreOutputSchema',
  'IdeaExplorePromptInputSchema',
  'IdeaGetInputSchema',
  'IdeaKindSchema',
  'IdeaListCursorSchema',
  'IdeaListInputSchema',
  'IdeaListSchema',
  'IdeaMutableStatusSchema',
  'IdeaOperationCommandSchema',
  'IdeaOperationDataSchema',
  'IdeaOperationResultSchema',
  'IdeaSetStatusInputSchema',
  'IdeaSourceContextSchema',
  'IdeaStatusSchema',
  'CoreJournalOperationSchema',
  'CoreJournalResultSchema',
  'JOURNAL_COMMANDS',
  'JOURNAL_IPC_CHANNELS',
  'JournalAiPromptInputSchema',
  'JournalAiSummaryOutputJsonSchema',
  'JournalAiSummaryOutputSchema',
  'JournalCatalogResultSchema',
  'JournalCatalogSchema',
  'JournalCatchUpCommandSchema',
  'JournalCatchUpInputSchema',
  'JournalCursorSchema',
  'JournalDeterministicSummarySchema',
  'JournalDigestReferenceSchema',
  'JournalEntrySchema',
  'JournalEntryStatusSchema',
  'JournalGenerateCommandSchema',
  'JournalListCommandSchema',
  'JournalListInputSchema',
  'JournalMarkAiFailedCommandSchema',
  'JournalMarkAiFailedInputSchema',
  'JournalNavigationReferenceSchema',
  'JournalPeriodTypeSchema',
  'JournalPreferencesSchema',
  'JournalPreviewCommandSchema',
  'JournalPreviewResultSchema',
  'JournalPreviewSchema',
  'JournalScheduleSchema',
  'JournalUpdateNoteCommandSchema',
  'JournalUpdateNoteInputSchema',
  'JournalUpdatePreferencesCommandSchema',
  'JournalUpdatePreferencesInputSchema',
  'JournalWindowInputSchema',
  'journalCompletedScheduleWindow',
  'journalCurrentDayWindow',
  'journalCurrentWeekWindow',
  'journalDateRangeWindow',
  'KnowledgeStateProposalDraftSchema',
  'KnowledgeStateProposalValueSchema',
  'LONGFORM_AI_COMMANDS',
  'LONGFORM_AI_IPC_CHANNELS',
  'LongformAiEvaluateStyleCommandSchema',
  'LongformAiGetSettingsCommandSchema',
  'LongformAiListDigestsCommandSchema',
  'LongformAiRebuildDigestsCommandSchema',
  'LongformAiResolveTaskRouteCommandSchema',
  'LongformAiSettingsResultSchema',
  'LongformAiSettingsSchema',
  'LongformAiSettingsUpdateInputSchema',
  'LongformAiUpdateSettingsCommandSchema',
  'normalizeJournalTimeZone',
  'RESEARCH_COMMANDS',
  'RESEARCH_IPC_CHANNELS',
  'ResearchAddLinkCommandSchema',
  'ResearchAttachmentDeleteInputSchema',
  'ResearchAttachmentImportInputSchema',
  'ResearchAttachmentPreviewInputSchema',
  'ResearchAttachmentPreviewResultSchema',
  'ResearchAttachmentPreviewSchema',
  'ResearchAttachmentSchema',
  'ResearchCatalogResultSchema',
  'ResearchCatalogSchema',
  'ResearchCreateNoteCommandSchema',
  'ResearchDeleteAttachmentCommandSchema',
  'ResearchDeleteNoteCommandSchema',
  'ResearchImportAttachmentCommandSchema',
  'ResearchLinkAddInputSchema',
  'ResearchLinkRemoveInputSchema',
  'ResearchLinkSchema',
  'ResearchListCommandSchema',
  'ResearchListInputSchema',
  'ResearchNoteCreateInputSchema',
  'ResearchNoteDeleteInputSchema',
  'ResearchNoteSchema',
  'ResearchNoteSourceTypeSchema',
  'ResearchNoteStatusInputSchema',
  'ResearchNoteStatusSchema',
  'ResearchNoteUpdateInputSchema',
  'ResearchPreviewAttachmentCommandSchema',
  'ResearchReferenceSchema',
  'ResearchReferencesSchema',
  'ResearchRemoveLinkCommandSchema',
  'ResearchSetNoteStatusCommandSchema',
  'ResearchSourceTypeSchema',
  'ResearchTagSchema',
  'ResearchTagsSchema',
  'ResearchTargetTypeSchema',
  'ResearchUpdateNoteCommandSchema',
  'ReviewProposalActionabilitySchema',
  'ReviewProposalConfidenceSchema',
  'ReviewProposalFreshnessSchema',
  'ReviewProposalSchema',
  'ReviewProposalTargetSchema',
  'ReviewProposalTypeSchema',
  'STORY_KNOWLEDGE_COMMANDS',
  'STORY_KNOWLEDGE_IPC_CHANNELS',
  'ShortcutChordSchema',
  'ShortcutOverrideSchema',
  'StateProposalTargetSchema',
  'StoryCommentBatchCommandSchema',
  'StoryCommentBatchInputSchema',
  'StoryCommentReopenCommandSchema',
  'StoryCommentReopenInputSchema',
  'StoryCommentTagSchema',
  'StoryDigestFreshnessSchema',
  'StoryDigestGenerationSourceSchema',
  'StoryDigestListInputSchema',
  'StoryDigestListResultSchema',
  'StoryDigestListSchema',
  'StoryDigestRebuildCommandResultSchema',
  'StoryDigestRebuildInputSchema',
  'StoryDigestRebuildResultSchema',
  'StoryDigestSchema',
  'StoryDigestScopeTypeSchema',
  'StoryKnowledgeProjectCommandSchema',
  'StoryKnowledgeProjectionInputSchema',
  'StoryKnowledgeProjectionResultSchema',
  'StoryKnowledgeProjectionSchema',
  'StyleDeviationInputSchema',
  'StyleDeviationResultSchema',
  'StyleDeviationSchema',
  'StyleMetricSchema',
  'StyleProfileSceneMappingSchema',
  'StyleProfileSchema',
  'ThemeSealTextSchema',
  'TimelineEventProposalDraftSchema',
  'TimelineEventProposalValueSchema',
  'ValidationExceptionDisableCommandSchema',
  'ValidationExceptionDisableInputSchema',
  'ValidationExceptionRememberCommandSchema',
  'ValidationExceptionRememberInputSchema',
  'ValidationExceptionSchema',
  'ValidationExceptionScopeSchema',
  'ValidationExceptionTypeSchema',
] as const;
const BASELINE = {
  protocolVersion: 1,
  ipcChannelCount: 100,
  appCommandCount: 99,
  runtimeExportCount: 1099,
  legacySurfaceSha256: 'a841f0657b53bc59b45109093c89621e0b131c8a81ab7d4824942f608e7a5590',
} as const;

function legacyPublicSurfaceDigest(): string {
  const approvedAdditions = new Set<string>(APPROVED_RUNTIME_EXPORT_ADDITIONS);
  const normalized = {
    protocolVersion: publicContracts.PROTOCOL_VERSION,
    ipcChannels: Object.entries(publicContracts.IPC_CHANNELS)
      .filter(
        ([name]) =>
          name !== 'providerListModels' &&
          name !== 'providerCancelSignIn' &&
          name !== 'recordPublication',
      )
      .sort(([left], [right]) => left.localeCompare(right)),
    appCommands: Object.entries(publicContracts.APP_COMMANDS)
      .filter(
        ([name]) =>
          name !== 'providerListModels' &&
          name !== 'providerCancelSignIn' &&
          name !== 'recordPublication',
      )
      .sort(([left], [right]) => left.localeCompare(right)),
    runtimeExports: Object.keys(publicContracts)
      .filter((name) => !approvedAdditions.has(name))
      .sort(),
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

describe('AR-08 contracts public surface', () => {
  it('preserves the legacy surface and admits only explicitly approved additive schemas', () => {
    expect(publicContracts.PROTOCOL_VERSION).toBe(BASELINE.protocolVersion);
    expect(Object.keys(publicContracts.IPC_CHANNELS)).toHaveLength(BASELINE.ipcChannelCount);
    expect(Object.keys(publicContracts.APP_COMMANDS)).toHaveLength(BASELINE.appCommandCount);
    expect(Object.keys(publicContracts)).toHaveLength(BASELINE.runtimeExportCount);
    expect(publicContracts).not.toHaveProperty('ReaderRhythmEvidenceSchema');
    expect(publicContracts.IPC_CHANNELS.providerListModels).toBe('worldforge:provider:list-models');
    expect(publicContracts.APP_COMMANDS.providerListModels).toBe('ai.provider.listModels');
    expect(publicContracts.IPC_CHANNELS.providerCancelSignIn).toBe(
      'worldforge:provider:cancel-sign-in',
    );
    expect(publicContracts.APP_COMMANDS.providerCancelSignIn).toBe('ai.provider.cancelSignIn');
    expect(publicContracts.IPC_CHANNELS.recordPublication).toBe(
      'worldforge:text-io:record-publication',
    );
    expect(publicContracts.APP_COMMANDS.recordPublication).toBe('textIo.recordPublication');
    expect(publicContracts.PublicationCommandSchema.shape.payload).toBe(
      publicContracts.PublicationInputSchema,
    );
    expect(publicContracts.RESEARCH_IPC_CHANNELS.study).toBe('worldforge:research:study');
    expect(publicContracts.RESEARCH_COMMANDS.study).toBe('research.study');
    expect(publicContracts.StudyCommandSchema.shape.payload).toBe(publicContracts.StudyInputSchema);
    expect(legacyPublicSurfaceDigest()).toBe(BASELINE.legacySurfaceSha256);
    expect(publicContracts.RegisteredCommandSchema).toBe(
      publicContracts.CentralBridgeCommandSchema,
    );
    expect(publicContracts.ReviewProposalSchema).toBeDefined();
    expect(publicContracts.AIReviewCatalogSchema).toBeDefined();
    expect(publicContracts.StoryKnowledgeProjectionSchema).toBeDefined();
    expect(publicContracts.IdeaConversionTargetSchema).toBeDefined();
    expect(publicContracts.GenerationScopeSchema).toBeDefined();
    expect(publicContracts.ResearchCatalogSchema).toBeDefined();
    expect(publicContracts.CoreResearchOperationSchema).toBeDefined();
    expect(publicContracts.CoreJournalOperationSchema).toBeDefined();
    expect(publicContracts.JournalCatalogSchema).toBeDefined();
  });

  it('keeps the source compatibility root wired to the split modules', () => {
    expect(sourceCompatibilityRoot.IPC_CHANNELS).toBe(protocolRegistry.IPC_CHANNELS);
    expect(sourceCompatibilityRoot.APP_COMMANDS).toBe(protocolRegistry.APP_COMMANDS);
    expect(sourceCompatibilityRoot.RegisteredCommandSchema).toBe(
      protocolRegistry.RegisteredCommandSchema,
    );
    expect(sourceCompatibilityRoot.CentralBridgeCommandSchema).toBe(
      protocolRegistry.CentralBridgeCommandSchema,
    );
    expect(sourceCompatibilityRoot.AppInfoSchema).toBe(appRuntimeContracts.AppInfoSchema);
    expect(sourceCompatibilityRoot.CoreEventSchema).toBe(appRuntimeContracts.CoreEventSchema);
    expect(bridgeSurfaceIsExact).toBe(true);
  });
});
