import { createRequire } from 'node:module';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChapterWorkflowPanel } from '../../apps/desktop/renderer/src/features/writing/chapter-workflow-panel.js';
import { workflowHarness, chapterWorkflowIntent } from '../testkit/chapter-workflow-fixture.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
const { act, create } = rendererRequire('react-test-renderer') as {
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
  readonly create: (element: ReactElement) => TestRenderer;
};
interface TestInstance {
  readonly props: Record<string, unknown>;
  readonly children: readonly (TestInstance | string)[];
  findAll(predicate: (node: TestInstance) => boolean): TestInstance[];
}
interface TestRenderer {
  readonly root: TestInstance;
  unmount(): void;
}
const renders: TestRenderer[] = [];
afterEach(async () => {
  await act(() => {
    for (const renderer of renders.splice(0)) renderer.unmount();
  });
});
function control(renderer: TestRenderer, attribute: string): TestInstance {
  const node = renderer.root.findAll((node) => attribute in node.props)[0];
  if (!node) throw new Error(`Missing ${attribute}`);
  return node;
}
function text(node: TestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function setup(h = workflowHarness()) {
  const onBusy = vi.fn();
  const onCandidate = vi.fn();
  const onRun = vi.fn();
  const finished = deferred();
  let renderer!: TestRenderer;
  await act(async () => {
    renderer = create(
      createElement(ChapterWorkflowPanel, {
        bridge: h.bridge,
        projectId: 'p',
        chapterId: 'c',
        intent: chapterWorkflowIntent,
        providers: [h.provider],
        currentProviderId: h.provider.id,
        disabled: false,
        flush: async () => true,
        onBusy,
        onCandidate,
        onRun,
        onRefresh: async () => finished.resolve(),
      }),
    );
  });
  renders.push(renderer);
  return { h, renderer, onBusy, onCandidate, onRun, finished: finished.promise };
}
async function prepare(renderer: TestRenderer, rounds: number) {
  await act(() => {
    (
      control(renderer, 'data-workflow-rounds').props.onChange as (event: {
        target: { value: string };
      }) => void
    )({ target: { value: String(rounds) } });
  });
  await act(() => {
    (control(renderer, 'data-prepare-chapter-workflow').props.onClick as () => void)();
  });
}

describe('生成并复审确认与生命周期', () => {
  it('首次打开不调用模型，先展示任务、连接和调用上限，连续确认仅运行一份', async () => {
    const { h, renderer, onBusy, onCandidate, finished } = await setup();
    const reviewReady = deferred();
    const releaseReview = deferred();
    const get = h.get.getMockImplementation()!;
    h.get.mockImplementation(async (input) => {
      const result = await get(input);
      if (h.requests.length === 2) {
        reviewReady.resolve();
        await releaseReview.promise;
      }
      return result;
    });
    expect(h.requests).toHaveLength(0);
    await prepare(renderer, 1);
    const confirmation = text(control(renderer, 'data-workflow-confirmation'));
    expect(confirmation).toContain('正文 1 次、复审最多 2 次、返修最多 1 次');
    expect(confirmation).toContain('共不超过 4 次');
    expect(confirmation).toContain('不会自动切换连接');
    expect(h.requests).toHaveLength(0);
    await act(async () => {
      const confirm = control(renderer, 'data-confirm-chapter-workflow').props
        .onClick as () => void;
      confirm();
      confirm();
      await reviewReady.promise;
    });
    // The async event callback returns before the review read/hash and the
    // remaining requests finish. Observe completion instead of act's timing.
    expect(h.requests).toHaveLength(2);
    expect(onBusy.mock.calls).toEqual([[true]]);
    await act(async () => {
      releaseReview.resolve();
      await finished;
    });
    expect(h.requests).toHaveLength(4);
    expect(onBusy.mock.calls).toEqual([[true], [false]]);
    expect(new Set(onCandidate.mock.calls.flat()).size).toBe(2);
    expect(text(control(renderer, 'data-workflow-usage'))).toContain('已调用 4 次');
    expect(text(control(renderer, 'data-workflow-status'))).toContain('决定是否采用');
  });
  it('退出时撤销后续权限，即使启动返回迟到也取消；重开只展示恢复入口', async () => {
    const h = workflowHarness();
    const started = deferred();
    const release = deferred();
    const cancelled = deferred();
    const original = h.start.getMockImplementation()!;
    const originalCancel = h.cancel.getMockImplementation()!;
    h.start.mockImplementation(async (input) => {
      started.resolve();
      await release.promise;
      return original(input);
    });
    h.cancel.mockImplementation(async (input) => {
      const result = await originalCancel(input);
      cancelled.resolve();
      return result;
    });
    const first = await setup(h);
    await prepare(first.renderer, 1);
    await act(async () => {
      (control(first.renderer, 'data-confirm-chapter-workflow').props.onClick as () => void)();
      await started.promise;
    });
    await act(() => first.renderer.unmount());
    renders.splice(renders.indexOf(first.renderer), 1);
    await act(async () => {
      release.resolve();
      await cancelled.promise;
    });
    expect(h.requests).toHaveLength(1);
    expect(h.cancel).toHaveBeenCalledTimes(1);
    const second = await setup(h);
    expect(h.requests).toHaveLength(1);
    expect(control(second.renderer, 'data-resume-chapter-workflow')).toBeDefined();
    expect(first.onBusy).toHaveBeenLastCalledWith(false);
  });
  it('读取上次记录失败仍保留手动入口，错误不会启动模型', async () => {
    const h = workflowHarness();
    h.bridge.generation.listRuns = async () => {
      throw new Error('offline');
    };
    const { renderer } = await setup(h);
    expect(h.requests).toHaveLength(0);
    expect(text(renderer.root)).toContain('上次流程暂时无法读取');
    expect(control(renderer, 'data-prepare-chapter-workflow')).toBeDefined();
  });
  it('重新打开可直接查看上次结果，不调用模型也不强制恢复', async () => {
    const h = workflowHarness({ failReview: true });
    await h.session.start(chapterWorkflowIntent, 1);
    const { renderer, onCandidate, onRun } = await setup(h);
    expect(h.requests).toHaveLength(2);
    await act(() => {
      (control(renderer, 'data-workflow-result').props.onClick as () => void)();
    });
    expect(onRun).toHaveBeenLastCalledWith(h.runs.at(-1));
    expect(onCandidate).toHaveBeenLastCalledWith(h.session.snapshot.candidateId);
    expect(h.requests).toHaveLength(2);
  });
});
