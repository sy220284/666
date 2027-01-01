import { describe, expect, it } from 'vitest';
import {
  workflowHarness as harness,
  chapterWorkflowIntent as intent,
} from '../testkit/chapter-workflow-fixture.js';
describe('作者触发的有限创作流程', () => {
  it('正文、复审、精确返修、复审全部复用生成入口，原稿不采用', async () => {
    const h = harness();
    await h.session.start(intent, 1);
    expect(h.requests.map((r) => r.intent.runType)).toEqual([
      'chapter',
      'validate',
      'rewrite',
      'validate',
    ]);
    expect(h.requests.map((r) => r.providerId)).toEqual(['writer', 'writer', 'writer', 'writer']);
    expect(h.requests.map((r) => r.chapterWorkflow?.requestIndex)).toEqual([1, 2, 3, 4]);
    expect(h.session.snapshot.status).toBe('review');
    expect(new Set(h.seen).size).toBe(2);
    expect(h.session.snapshot.usage).toMatchObject({
      requests: 4,
      inputTokens: 40,
      unknownOutput: 4,
    });
  });
  it.each([{ ungrounded: true }, { malformed: true }, { opinionOnly: true }])(
    '主观意见、不能精确定位或过期的意见停在作者审阅',
    async (options) => {
      const h = harness(options);
      await h.session.start(intent, 2);
      expect(h.requests).toHaveLength(2);
      expect(new Set(h.seen).size).toBe(1);
    },
  );
  it('默认不返修；持续报同一问题也不超过授权上限', async () => {
    const h = harness({ alwaysIssue: true });
    await h.session.start(intent, 0);
    expect(h.requests).toHaveLength(2);
    const retry = harness({ alwaysIssue: true });
    await retry.session.start(intent, 2);
    expect(retry.requests).toHaveLength(6);
  });
  it('复审结构化异常保留生成的候选，不自动重试', async () => {
    const h = harness({ failReview: true });
    await h.session.start(intent, 2);
    expect(h.requests).toHaveLength(2);
    expect(new Set(h.seen).size).toBe(1);
    expect(h.session.snapshot.status).toBe('paused');
  });
  it('重复点击不重复开始；启动结果迟到也会取消，不能接着复审', async () => {
    const h = harness();
    let release!: () => void;
    const original = h.start.getMockImplementation()!;
    h.start.mockImplementation(async (input) => {
      await new Promise<void>((r) => {
        release = r;
      });
      return original(input);
    });
    const work = h.session.start(intent, 1);
    while (!release) await Promise.resolve();
    await h.session.start(intent, 1);
    const stopping = h.session.stop();
    release();
    await work;
    await stopping;
    expect(h.requests).toHaveLength(1);
    expect(h.cancel).toHaveBeenCalledTimes(1);
  });
  it('恢复读取实际运行记录，保留调用预算，不自动切换连接', async () => {
    const h = harness({ failReview: true });
    await h.session.start(intent, 1);
    h.provider.options = { chatgptPlan: 'enabled' };
    await h.session.resume(h.runs);
    expect(h.requests).toHaveLength(2);
    expect(h.session.snapshot.message).toContain('连接');
  });
  it('同端点同模型更换凭据版本后停止后续请求', async () => {
    const h = harness();
    const get = h.get.getMockImplementation()!;
    h.get.mockImplementation(async (input) => {
      const result = await get(input);
      h.provider.updatedAt = '2026-12-31T00:00:00.000Z';
      return result;
    });
    await h.session.start(intent, 1);
    expect(h.requests).toHaveLength(1);
    expect(h.session.snapshot.message).toContain('连接');
    expect(h.seen).toHaveLength(1);
  });
  it('没有连接版本的历史流程可以查看，但不能继续调用', async () => {
    const h = harness({ failReview: true });
    await h.session.start(intent, 1);
    for (const run of h.runs) {
      Reflect.deleteProperty(run.chapterWorkflow!.providerBinding, 'updatedAt');
    }
    await h.session.resume(h.runs);
    expect(h.requests).toHaveLength(2);
    expect(h.session.snapshot.message).toContain('连接版本');
  });
  it('恢复也分别遵守复审次数上限，不把返修额度悄悄改成反复复审', async () => {
    const h = harness({ failReview: true });
    await h.session.start(intent, 1);
    await h.session.resume(h.runs);
    await h.session.resume(h.runs);
    expect(h.requests.filter((request) => request.intent.runType === 'validate')).toHaveLength(2);
    expect(h.requests).toHaveLength(3);
    expect(h.session.snapshot.message).toContain('复审上限');
  });
  it('作者修改当前稿后不再调用下一步，建议稿依然保留', async () => {
    const h = harness();
    const get = h.get.getMockImplementation()!;
    h.get.mockImplementation(async (input) => {
      const result = await get(input);
      h.draft.revision += 1;
      return result;
    });
    await h.session.start(intent, 1);
    expect(h.requests).toHaveLength(1);
    expect(new Set(h.seen).size).toBe(1);
    expect(h.session.snapshot.message).toContain('当前稿已变化');
  });
});
