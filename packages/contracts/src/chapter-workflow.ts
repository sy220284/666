import { z } from 'zod';
import { DraftEntityIdSchema } from './draft.js';

// A receipt for author-authorized calls, stored with GenerationRun provenance.
// It never grants permission to adopt prose or update confirmed story facts.
export const ChapterWorkflowRecordSchema = z
  .strictObject({
    workflowId: DraftEntityIdSchema,
    maxRepairRounds: z.number().int().min(0).max(2),
    requestIndex: z.number().int().min(1).max(6),
    phase: z.enum(['chapter', 'review', 'repair']),
    sourceCandidateId: DraftEntityIdSchema.nullable(),
    reviewRunId: DraftEntityIdSchema.nullable(),
    providerBinding: z.strictObject({
      protocol: z.enum(['openai_compatible', 'anthropic', 'custom']),
      baseUrl: z.string().min(1).max(2048),
      model: z.string().min(1).max(256),
      chatgptPlan: z.boolean(),
      // Older receipts remain readable; starting a request requires a version.
      updatedAt: z.iso.datetime().optional(),
    }),
  })
  .superRefine((record, context) => {
    if (record.requestIndex > 2 + 2 * record.maxRepairRounds)
      context.addIssue({ code: 'custom', message: 'The authorized request budget is exhausted.' });
    if ((record.phase === 'chapter') !== (record.sourceCandidateId === null))
      context.addIssue({
        code: 'custom',
        message: 'Review and repair require the original candidate.',
      });
    if ((record.phase === 'repair') !== (record.reviewRunId !== null))
      context.addIssue({ code: 'custom', message: 'Repair requires the exact review it follows.' });
  });
export type ChapterWorkflowRecord = z.infer<typeof ChapterWorkflowRecordSchema>;
