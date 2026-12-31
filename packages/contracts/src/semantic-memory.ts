import { z } from 'zod';

const hash = z.string().regex(/^[a-f0-9]{64}$/u);
export const MemoryRecallScopeSchema = z
  .strictObject({
    query: z.string().trim().min(1).max(500),
    intentKey: z.string().min(1).max(600000),
    rangeStart: z.number().int().min(1).max(100000),
    rangeEnd: z.number().int().min(1).max(100000),
    offset: z.number().int().min(0).max(1000000).default(0),
    maxCharacters: z.number().int().min(2000).max(24000).default(12000),
  })
  .refine(
    (value) => value.rangeEnd >= value.rangeStart && value.rangeEnd - value.rangeStart < 100,
    {
      message: 'Choose an ordered range of at most 100 earlier chapters.',
    },
  );
export const MemoryRecallRequestSchema = MemoryRecallScopeSchema.extend({
  expectedSnapshotHash: hash,
  authorApproved: z.literal(true),
});
export const MemoryRecallSelectionSchema = z.strictObject({
  runId: z.uuid(),
  evidenceIds: z.array(hash).min(1).max(8),
});
export const MemoryRecallPassageSchema = z.strictObject({
  id: hash,
  chapterId: z.uuid(),
  chapterTitle: z.string().max(500),
  chapterPosition: z.number().int().positive(),
  versionId: z.uuid(),
  blockId: z.uuid(),
  blockHash: hash,
  textHash: hash,
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  text: z.string().min(1).max(800),
});
export const MemoryRecallPreviewSchema = z.strictObject({
  scope: MemoryRecallScopeSchema,
  snapshotHash: hash,
  priorChapterCount: z.number().int().nonnegative(),
  finalizedChapterCount: z.number().int().nonnegative(),
  totalPassages: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(),
  sentCharacters: z.number().int().nonnegative(),
  passages: z.array(MemoryRecallPassageSchema).max(40),
});
export const MemoryRecallOutputSchema = z.strictObject({
  matches: z
    .array(
      z.strictObject({
        passageId: hash,
        quote: z.string().trim().min(8).max(800),
      }),
    )
    .max(8),
});
export const MemoryRecallEvidenceSchema = MemoryRecallPassageSchema.extend({
  quote: z.string().min(8).max(800),
});
export const MemoryRecallResultSchema = z.strictObject({
  runId: z.uuid(),
  status: z.enum(['current', 'stale']),
  query: z.string().max(500),
  intentKey: z.string().max(600000),
  snapshotHash: hash,
  evidence: z.array(MemoryRecallEvidenceSchema).max(8),
});
export type MemoryRecallScope = z.infer<typeof MemoryRecallScopeSchema>;
export type MemoryRecallRequest = z.infer<typeof MemoryRecallRequestSchema>;
export type MemoryRecallPreview = z.infer<typeof MemoryRecallPreviewSchema>;
export type MemoryRecallPassage = z.infer<typeof MemoryRecallPassageSchema>;
export type MemoryRecallSelection = z.infer<typeof MemoryRecallSelectionSchema>;
export type MemoryRecallResult = z.infer<typeof MemoryRecallResultSchema>;

/** The author selection is request-local: changing the source or instructions invalidates it. */
export function memoryIntentKey(intent: {
  readonly source: unknown;
  readonly targetLanguage: string;
  readonly targetCharacters: number;
  readonly styleInstructions: readonly string[];
}): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b, 'en'))
          .map(([key, nested]) => [key, canonical(nested)]),
      );
    }
    return value;
  };
  return JSON.stringify(
    canonical([
      intent.source,
      intent.targetLanguage,
      intent.targetCharacters,
      intent.styleInstructions,
    ]),
  );
}
