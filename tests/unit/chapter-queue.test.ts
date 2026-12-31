import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { ChapterWorkflowRecordSchema, GenerationStartInputSchema } from '@worldforge/contracts';
import { runQueue } from '../../apps/desktop/renderer/src/features/writing/chapter-queue.js';
import { workflowHarness, chapterWorkflowIntent } from '../testkit/chapter-workflow-fixture.js';

function setup() {
  const h = workflowHarness();
  const queue = ChapterWorkflowRecordSchema.shape.queue.unwrap().parse({
    targetCharacters: 1200,
    targetLanguage: 'zh-CN',
    entries: [1, 2].map(() => ({
      workflowId: randomUUID(),
      chapterId: randomUUID(),
      draftId: h.draft.draftId,
      revision: 3,
      scenes: [{ id: randomUUID(), updatedAt: '2026-12-30T00:00:00.000Z' }],
    })),
  });
  const props = {
    bridge: h.bridge,
    projectId: randomUUID(),
    chapterId: queue.entries[0]!.chapterId,
    intent: chapterWorkflowIntent,
    providers: [h.provider],
    currentProviderId: h.provider.id,
    disabled: false,
    flush: async () => true,
    onBusy: vi.fn(),
    onCandidate: vi.fn(),
    onRun: vi.fn(),
    onRefresh: async () => undefined,
  };
  const plan = { queue, provider: h.provider, titles: ['上', '下'] };
  const execute = (signal: AbortSignal, notify: (s: string) => void) =>
    runQueue(props, plan, signal, notify);
  return { h, queue, execute };
}
describe('跨章生成与复审', () => {
  it('在两章之间暂停，恢复时不重发已结束的调用', async () => {
    const { h, queue, execute } = setup();
    const controller = new AbortController();
    await execute(controller.signal, (message) => {
      if (message.startsWith('2 /')) controller.abort();
    });
    expect(h.requests).toHaveLength(2);
    await execute(new AbortController().signal, vi.fn());
    expect(h.requests.map((x) => x.intent.runType)).toEqual([
      'chapter',
      'validate',
      'chapter',
      'validate',
    ]);
    expect(h.requests.map((x) => x.chapterId)).toEqual(
      queue.entries.flatMap((e) => [e.chapterId, e.chapterId]),
    );
    expect(h.requests.every((x) => x.researchReferences?.length === 0)).toBe(true);
    expect(GenerationStartInputSchema.safeParse(h.requests[0]).success).toBe(true);
    expect(
      GenerationStartInputSchema.safeParse({
        ...h.requests[0],
        chapterId: queue.entries[1]!.chapterId,
      }).success,
    ).toBe(false);
    await execute(new AbortController().signal, vi.fn());
    expect(h.requests).toHaveLength(4);
  });
  it('逐章确认时停在两章之间，恢复时只继续下一章', async () => {
    const { h, queue, execute } = setup();
    queue.pauseBetween = true;
    await execute(new AbortController().signal, vi.fn());
    expect(h.requests).toHaveLength(2);
    await execute(new AbortController().signal, vi.fn());
    expect(h.requests).toHaveLength(4);
  });
  it('单章重跑使用独立范围且禁止携带前文', () => {
    const { queue } = setup();
    const schema = ChapterWorkflowRecordSchema.shape.queue.unwrap();
    const single = { ...queue, entries: queue.entries.slice(0, 1) };
    expect(schema.safeParse(single).success).toBe(false);
    const retry = { ...single, retryOf: randomUUID() };
    expect(schema.safeParse(retry).success).toBe(true);
    expect(schema.safeParse({ ...retry, carryPrevious: true }).success).toBe(false);
    expect(schema.safeParse({ ...queue, retryOf: retry.retryOf }).success).toBe(false);
  });
  it('跳过指定章不会产生请求', async () => {
    const { h, queue, execute } = setup();
    queue.skipChapterId = queue.entries[1]!.chapterId;
    await execute(new AbortController().signal, vi.fn());
    expect(h.requests.map((r) => r.chapterId)).toEqual([
      queue.entries[0]!.chapterId,
      queue.entries[0]!.chapterId,
    ]);
  });
  it('首章复审过期时不发起下一章', async () => {
    const { h, execute } = setup();
    const get = h.get.getMockImplementation()!;
    h.get.mockImplementation(async (input) => {
      const out = await get(input);
      if (out.data.semanticReview) out.data.semanticReview.freshness = 'stale';
      return out;
    });
    await execute(new AbortController().signal, vi.fn());
    expect(h.requests).toHaveLength(2);
  });
});
