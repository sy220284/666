import { createRequire } from 'node:module';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import type { ReferenceHomeMetrics } from '../../apps/desktop/renderer/src/app/reference-home-metrics.js';
import { useReferenceHomeMetrics } from '../../apps/desktop/renderer/src/app/use-reference-home-metrics.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const req = createRequire(new URL('../../apps/desktop/renderer/package.json', import.meta.url));
const { createElement } = req('react') as { createElement: typeof createReactElement };
interface Renderer {
  readonly root: { findByType(type: string): { props: { metrics: ReferenceHomeMetrics } } };
  update(element: ReactElement): void;
  unmount(): void;
}
const { create, act } = req('react-test-renderer') as {
  create(element: ReactElement): Renderer;
  act(work: () => void | Promise<void>): Promise<void>;
};
const mounted: Renderer[] = [];
interface PreviewInput {
  projectId: string;
  periodStart: string;
  periodEnd: string;
}
function response(input: PreviewInput, accepted = 3, finalized = 2) {
  return {
    ok: true,
    data: {
      projectId: input.projectId,
      deterministicSummary: {
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        generation: { acceptedCandidates: accepted },
        versions: { finalized },
      },
    },
  };
}
function setup(timeZone = 'Asia/Shanghai') {
  const get = vi.fn(async () => ({
    state: 'success',
    data: {
      profile: { timeZone },
      days: [{ day: '2026-12-31', manualNetCharacters: -40 }],
    },
  }));
  const list = vi.fn(async () => ({ state: 'success', data: { batches: [], issues: [] } }));
  const preview = vi.fn(async (input: PreviewInput) => response(input));
  const generate = vi.fn();
  const catchUp = vi.fn();
  vi.stubGlobal('window', { worldforgeJournal: { preview, generate, catchUp } });
  const bridge = contractInput<RendererBridgeAdapter>({ rhythm: { get }, validation: { list } });
  return { bridge, get, list, preview, generate, catchUp };
}
function Probe(props: {
  bridge: RendererBridgeAdapter;
  projectId: string | null;
  enabled: boolean;
}) {
  const metrics = useReferenceHomeMetrics(props.bridge, props.projectId, props.enabled, null);
  return createElement('output', { metrics });
}
async function mount(
  bridge: RendererBridgeAdapter,
  projectId: string | null = 'a',
  enabled = true,
) {
  let renderer!: Renderer;
  await act(async () => {
    renderer = create(createElement(Probe, { bridge, projectId, enabled }));
  });
  mounted.push(renderer);
  return renderer;
}
const metrics = (renderer: Renderer) => renderer.root.findByType('output').props.metrics;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-31T09:00:00.000Z'));
});
afterEach(async () => {
  await act(() => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('首页统计从现有只读日志入口读取', () => {
  it('按作品时区读取本周，采用份数和定稿章数不混入字数，不调用模型或生成日志', async () => {
    const { bridge, preview, generate, catchUp } = setup();
    const renderer = await mount(bridge);
    expect(preview).toHaveBeenCalledExactlyOnceWith({
      projectId: 'a',
      periodType: 'weekly',
      periodStart: '2026-12-27T16:00:00.000Z',
      periodEnd: '2026-12-31T09:00:00.000Z',
    });
    expect(metrics(renderer)).toMatchObject({
      weeklyOutputs: -40,
      weeklyAcceptedCandidates: 3,
      weeklyFinalizedChapters: 2,
      qualityLabel: '待检查',
    });
    expect(generate).not.toHaveBeenCalled();
    expect(catchUp).not.toHaveBeenCalled();
  });
  it('读取失败不伪装零产出，同时保留已读到的手写统计', async () => {
    const { bridge, preview } = setup();
    preview.mockRejectedValue(new Error('unavailable'));
    const renderer = await mount(bridge);
    expect(metrics(renderer)).toMatchObject({
      weeklyOutputs: -40,
      weeklyAcceptedCandidates: null,
      weeklyFinalizedChapters: null,
    });
  });
  it('等待中的数据与实际零值分开', async () => {
    const { bridge, preview } = setup();
    let finish!: (value: ReturnType<typeof response>) => void;
    preview.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const renderer = await mount(bridge);
    expect(metrics(renderer).weeklyAcceptedCandidates).toBeNull();
    await act(() => {
      finish(response(preview.mock.calls[0]![0], 0, 0));
    });
    expect(metrics(renderer)).toMatchObject({
      weeklyAcceptedCandidates: 0,
      weeklyFinalizedChapters: 0,
    });
  });
  it('切换作品后丢弃迟到结果，不显示上个作品的数值', async () => {
    const { bridge, preview } = setup();
    let finish!: (value: ReturnType<typeof response>) => void;
    preview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const renderer = await mount(bridge);
    await act(() => {
      renderer.update(createElement(Probe, { bridge, projectId: 'b', enabled: true }));
    });
    await act(() => {
      finish(response(preview.mock.calls[0]![0], 99, 99));
    });
    expect(metrics(renderer)).toMatchObject({
      weeklyAcceptedCandidates: 3,
      weeklyFinalizedChapters: 2,
    });
  });
  it('拒绝其他作品的返回结果', async () => {
    const { bridge, preview } = setup();
    preview.mockImplementation(async (input) => response({ ...input, projectId: 'other' }));
    const renderer = await mount(bridge);
    expect(metrics(renderer).weeklyAcceptedCandidates).toBeNull();
  });
  it('不接收与请求时间范围不一致的缓存统计', async () => {
    const { bridge, preview } = setup();
    preview.mockImplementation(async (input) =>
      response({ ...input, periodEnd: '2026-12-30T09:00:00.000Z' }),
    );
    const renderer = await mount(bridge);
    expect(metrics(renderer).weeklyAcceptedCandidates).toBeNull();
  });
  it('无作品或离开首页不读取统计', async () => {
    const { bridge, get, list, preview } = setup();
    await mount(bridge, null);
    await mount(bridge, 'a', false);
    expect(get).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });
  it('无效时区不改用另一时区，周一零点不发送空区间', async () => {
    const invalid = setup('not/a-zone');
    const renderer = await mount(invalid.bridge);
    expect(metrics(renderer).weeklyOutputs).toBeNull();
    expect(invalid.preview).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-12-27T16:00:00.000Z'));
    const midnight = setup();
    await mount(midnight.bridge);
    expect(midnight.preview).not.toHaveBeenCalled();
  });
});
