import { z } from 'zod';
import { ModelSupportProfileSchema } from './ai-output-protocol.js';
import { ProviderConfigIdSchema } from './app-data.js';
import { ErrorCodeSchema } from './error-codes.js';
import { ProjectIdSchema, TaskIdSchema } from './task-protocol.js';

/** No model call is made until the author explicitly starts the fixed, bounded suite. */
export const ModelEvaluationInputSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('start'),
    projectId: ProjectIdSchema,
    providerId: ProviderConfigIdSchema,
    expectedModel: z.string().min(1).max(256),
    expectedProviderUpdatedAt: z.iso.datetime(),
    consent: z.literal('six-synthetic-writing-requests'),
  }),
  z.strictObject({
    action: z.enum(['read', 'cancel']),
    projectId: ProjectIdSchema,
    evaluationId: TaskIdSchema,
  }),
]);

export const ModelEvaluationReportSchema = z.strictObject({
  evaluationId: TaskIdSchema,
  projectId: ProjectIdSchema,
  providerId: ProviderConfigIdSchema,
  model: z.string().min(1).max(256),
  providerUpdatedAt: z.iso.datetime(),
  fixtureSetVersion: z.literal('chapter-adaptation-v1'),
  promptId: z.literal('worldforge.chapter'),
  promptVersion: z.number().int().positive(),
  state: z.enum(['running', 'saving', 'completed', 'failed', 'cancelled']),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  total: z.literal(6),
  samples: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(128),
        label: z.string().min(1).max(128),
        schemaValid: z.boolean(),
        contentValid: z.boolean(),
        characters: z.number().int().nonnegative(),
        excerpt: z.string().max(1_200),
        issues: z.array(z.string().min(1).max(512)).max(8),
      }),
    )
    .max(6),
  profile: ModelSupportProfileSchema.optional(),
  errorCode: ErrorCodeSchema.optional(),
});

export type ModelEvaluationInput = z.infer<typeof ModelEvaluationInputSchema>;
export type ModelEvaluationReport = z.infer<typeof ModelEvaluationReportSchema>;
