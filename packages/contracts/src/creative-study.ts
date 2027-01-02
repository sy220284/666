import { z } from 'zod';
import { ProviderConfigIdSchema } from './app-data.js';
import { ProjectIdSchema } from './task-protocol.js';

const label = z.string().trim().min(1).max(240);
const field = z.string().trim().max(600);
const pos = z.int().min(1).max(20000);
const hash = z.string().regex(/^[0-9a-f]{64}$/u);
const ref = z.strictObject({ id: z.uuid(), revision: z.uuid() });
const board = z.strictObject({ platform: label, channel: label, list: label });
export const StudyFeedSchema = z.enum([
  '起点新书',
  '起点畅销',
  '晋江新晋作者',
  '七猫大热',
  '番茄阅读',
  '番茄新书',
]);
export const StudyEntrySchema = z.strictObject({
  rank: pos,
  title: label,
  author: label,
  genre: field,
  tags: field,
  words: z.int().nonnegative().nullable(),
  level: field,
  published: z.iso.date().nullable(),
  intro: z.string().max(3000),
  metric: field,
  value: z.number().nonnegative().nullable(),
  url: z.string().max(1000),
});
export const StudySnapshotSchema = board.extend({
  kind: z.literal('snapshot'),
  date: z.iso.date(),
  source: label,
  entries: z.array(StudyEntrySchema).min(1).max(2000),
});
const card = z.strictObject({
  kind: z.literal('method'),
  category: label,
  mechanism: label,
  genre: field,
  conditions: field,
  steps: field,
  risks: field,
  variants: field,
  rating: field,
  stages: z.array(z.enum(['skeleton', 'chapter', 'validate'])).max(3),
  evidence: field,
  origin: ref.nullable(),
  approved: z.boolean(),
});
export const StudyMethodSchema = card.extend({
  history: z
    .array(z.strictObject({ title: label, updatedAt: z.iso.datetime(), card }))
    .max(10)
    .optional(),
});
const trace = z.strictObject({
  kind: z.literal('trace'),
  origin: ref,
  index: z.int().min(0).max(24),
  thread: label,
  storyOrder: z.int().min(-1000000).max(1000000),
  phase: z.enum([
    '事件',
    '选择',
    '结果',
    '埋设',
    '强化',
    '误导',
    '回收',
    '人物关系',
    '目标',
    '兑现',
    '情绪',
  ]),
  actor: field,
  change: field,
  cause: field,
  emotion: z.int().min(-5).max(5),
  decision: z.enum(['待核对', '采纳', '忽略', '有意设计']),
  comment: field,
});
export const StudyFindingSchema = z.strictObject({
  angle: label,
  observation: field,
  quote: z.string().min(2).max(64),
  mechanism: label,
  risk: field,
  variation: field,
  event: trace
    .pick({
      thread: true,
      phase: true,
      actor: true,
      cause: true,
      change: true,
      storyOrder: true,
      emotion: true,
    })
    .nullable()
    .optional(),
});
export const StudyAnalysisSchema = z.strictObject({
  findings: z.array(StudyFindingSchema).min(1).max(25),
});
export const StudyChapterSchema = z.strictObject({
  ordinal: pos,
  title: label,
  digest: hash,
  body: z.string().max(500000),
});
export const StudyReportSchema = z.strictObject({
  kind: z.literal('report'),
  origin: ref,
  ordinal: pos,
  part: pos,
  digest: hash,
  mode: z.enum(['快速', '标准', '深度', '扫榜', '综合']),
  material: z.string().max(10001),
  usage: z.strictObject({ input: z.int().nonnegative(), output: z.int().nonnegative() }).optional(),
  sampleStart: z.int().nonnegative(),
  analysisKey: hash,
  model: label,
  focus: field,
  findings: z.array(StudyFindingSchema.extend({ offset: z.int().nonnegative() })).max(25),
  length: z.int().nonnegative(),
  dialogue: z.number(),
  emotion: z.number(),
  turns: z.int(),
  suspense: z.int(),
  selection: z.array(pos).max(100),
});
export const StudyPayloadSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('book'),
    source: label,
    count: pos,
    digest: hash,
    own: z.boolean(),
  }),
  trace,
  z.strictObject({ kind: z.literal('benchmark'), snapshot: ref, rank: pos, bookId: z.uuid() }),
  StudyReportSchema,
  StudySnapshotSchema,
  StudyMethodSchema,
  z.strictObject({
    kind: z.literal('watch'),
    lastFailed: z.boolean().optional(),
    feed: StudyFeedSchema,
    interval: z.int().min(1).max(168),
  }),
]);
export const StudyItemSchema = ref.extend({
  updatedAt: z.iso.datetime(),
  commercial: z.boolean(),
  title: label,
  payload: StudyPayloadSchema,
});
const provider = z.strictObject({
  id: ProviderConfigIdSchema,
  model: label,
  updatedAt: z.iso.datetime(),
  tokens: z.int().min(512).max(8192),
});
export const StudyActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('trace'), item: ref.nullable(), trace }),
  z.strictObject({ type: z.literal('benchmark'), snapshot: ref, rank: pos, book: ref }),
  z.strictObject({ type: z.literal('refresh') }),
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('read'), book: ref, ordinal: pos }),
  z.strictObject({ type: z.literal('import'), attachmentId: z.uuid(), update: ref.nullable() }),
  z.strictObject({ type: z.literal('own'), update: ref.nullable() }),
  z.strictObject({ type: z.literal('remove'), item: ref }),
  z.strictObject({
    type: z.literal('method'),
    item: ref.nullable(),
    title: label,
    commercial: z.boolean(),
    method: StudyMethodSchema,
  }),
  z.strictObject({ type: z.literal('snapshot'), snapshot: StudySnapshotSchema }),
  z.strictObject({ type: z.literal('fetch'), feed: StudyFeedSchema }),
  z.strictObject({
    type: z.literal('watch'),
    feed: StudyFeedSchema,
    interval: z.int().min(1).max(168),
  }),
  z.strictObject({
    type: z.literal('analyse'),
    origin: ref,
    ordinal: pos,
    part: pos,
    mode: StudyReportSchema.shape.mode,
    sourceAnalysisKey: hash.optional(),
    focus: field,
    commercial: z.boolean(),
    selection: z.array(pos).max(100),
    provider: provider.nullable(),
  }),
]);
export const StudyInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  action: StudyActionSchema,
});
export const StudyResponseSchema = z.strictObject({
  commercial: z.boolean(),
  items: z.array(StudyItemSchema),
  chapter: StudyChapterSchema.optional(),
  nextPart: pos.optional(),
  notice: field.optional(),
});
export type StudyAction = z.infer<typeof StudyActionSchema>;
export type StudyInput = z.infer<typeof StudyInputSchema>;
export type StudyItem = z.infer<typeof StudyItemSchema>;
export type StudyResponse = z.infer<typeof StudyResponseSchema>;
export type StudyChapter = z.infer<typeof StudyChapterSchema>;
export type StudyReport = z.infer<typeof StudyReportSchema>;
export type StudyMethod = z.infer<typeof StudyMethodSchema>;
export type StudySnapshot = z.infer<typeof StudySnapshotSchema>;
export type StudyEntry = z.infer<typeof StudyEntrySchema>;
export type StudyFeed = z.infer<typeof StudyFeedSchema>;
export type StudyFinding = z.infer<typeof StudyFindingSchema>;
