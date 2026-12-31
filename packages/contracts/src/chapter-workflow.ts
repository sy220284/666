import { z } from 'zod';
import { DraftEntityIdSchema } from './draft.js';

export const ChapterQueueSchema = z
  .strictObject({
    retryOf: DraftEntityIdSchema.optional(),
    carryPrevious: z.boolean().optional(),
    skipChapterId: DraftEntityIdSchema.optional(),
    pauseBetween: z.boolean().optional(),
    targetLanguage: z.string().min(2).max(32),
    targetCharacters: z.number().int().min(100).max(200000),
    entries: z
      .array(
        z.strictObject({
          workflowId: DraftEntityIdSchema,
          chapterId: DraftEntityIdSchema,
          draftId: DraftEntityIdSchema,
          revision: z.number().int().nonnegative(),
          scenes: z
            .array(z.strictObject({ id: DraftEntityIdSchema, updatedAt: z.iso.datetime() }))
            .min(1)
            .max(64),
        }),
      )
      .min(1)
      .max(5),
  })
  .refine(
    (q) =>
      (q.retryOf
        ? q.entries.length === 1 && !q.carryPrevious && !q.pauseBetween
        : q.entries.length >= 2) &&
      (!q.skipChapterId || q.entries.slice(1).some((e) => e.chapterId === q.skipChapterId)) &&
      new Set(q.entries.map((e) => e.workflowId)).size === q.entries.length &&
      new Set(q.entries.map((e) => e.chapterId)).size === q.entries.length,
  );
export type ChapterQueue = z.infer<typeof ChapterQueueSchema>;
// A receipt for author-authorized calls, stored with GenerationRun provenance.
// It never grants permission to adopt prose or update confirmed story facts.
export const ChapterWorkflowRecordSchema = z
  .strictObject({
    queue: ChapterQueueSchema.optional(),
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
    if (
      record.queue &&
      (record.maxRepairRounds !== 0 ||
        !record.queue.entries.some((item) => item.workflowId === record.workflowId))
    )
      context.addIssue({ code: 'custom', message: 'Invalid chapter queue scope.' });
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
