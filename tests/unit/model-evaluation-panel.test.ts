import { createRequire } from 'node:module';
import type { createElement as CreateElement, ReactElement } from 'react';
import type { ModelEvaluationReport, ProviderSummary } from '@worldforge/contracts';
import { chapterPrompt } from '@worldforge/prompts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { ModelEvaluationPanel } from '../../apps/desktop/renderer/src/features/settings/model-evaluation-panel.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const consent = vi.hoisted(() => ({ allowed: false }));
vi.mock('../../apps/desktop/renderer/src/runtime/author-dialog.js', () => ({
  authorConfirm: async () => consent.allowed,
}));
const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as { createElement: typeof CreateElement };
interface Node {
  type: unknown;
  props: Record<string, unknown>;
  children: readonly (Node | string)[];
  findAll(predicate: (node: Node) => boolean): Node[];
}
interface Renderer {
  root: Node;
  unmount(): void;
}
const { act, create } = rendererRequire('react-test-renderer') as {
  act(callback: () => void | Promise<void>): Promise<void>;
  create(element: ReactElement): Renderer;
};
const projectId = 'aaaa0000-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const provider: ProviderSummary = {
  id: 'demo',
  name: '测试模型',
  protocol: 'openai_compatible',
  baseUrl: 'https://example.test/v1',
  model: 'writer',
  timeoutMs: 30000,
  options: {},
  credentialConfigured: true,
  endpoint: {
    scope: 'external',
    origin: 'https://example.test',
    secureTransport: true,
    warnings: [],
  },
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};
function success<T>(data: T) {
  return { state: 'success' as const, generation: 1, requestId: 'a', data };
}
const initial: ModelEvaluationReport = {
  evaluationId: 'bbbb0000-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  projectId,
  providerId: provider.id,
  model: provider.model,
  providerUpdatedAt: provider.updatedAt,
  fixtureSetVersion: 'chapter-adaptation-v1',
  promptId: 'worldforge.chapter',
  promptVersion: 2,
  state: 'running',
  startedAt: provider.updatedAt,
  total: 6,
  samples: [],
};
const profile = {
  providerId: provider.id,
  model: provider.model,
  taskType: 'chapter',
  promptId: 'worldforge.chapter',
  promptVersion: 2,
  status: 'unverified',
  limitations: [],
};
function text(node: Node): string {
  return node.children.map((c) => (typeof c === 'string' ? c : text(c))).join('');
}
async function click(root: Node, attribute: string) {
  const handler = root.findAll((n) => n.type === 'button' && attribute in n.props)[0]?.props
    .onClick;
  if (typeof handler !== 'function') throw new Error(`Missing control ${attribute}`);
  await act(async () => {
    handler();
    await Promise.resolve();
  });
}
beforeEach(() => {
  consent.allowed = false;
});
describe('model evaluation UI', () => {
  it('does not call a model on mount or refused consent; starts only on explicit confirmation and cancels on leaving', async () => {
    const evaluateModel = vi.fn(async (input: { action: string }) =>
      success({
        ...initial,
        state: input.action === 'cancel' ? ('cancelled' as const) : ('running' as const),
      }),
    );
    const bridge = contractInput<RendererBridgeAdapter>({
      generation: { getModelSupport: vi.fn(async () => success({ profile })), evaluateModel },
    });
    let rendered!: Renderer;
    await act(async () => {
      rendered = create(
        createElement(ModelEvaluationPanel, { bridge, projectId, provider, disabled: false }),
      );
    });
    expect(evaluateModel).not.toHaveBeenCalled();
    expect(bridge.generation.getModelSupport).toHaveBeenCalledWith(
      expect.objectContaining({
        promptId: chapterPrompt.promptId,
        promptVersion: chapterPrompt.version,
        providerUpdatedAt: provider.updatedAt,
      }),
    );
    expect(text(rendered.root)).toContain('尚未独立评估');
    await click(rendered.root, 'data-start-model-evaluation');
    expect(evaluateModel).not.toHaveBeenCalled();
    consent.allowed = true;
    await click(rendered.root, 'data-start-model-evaluation');
    expect(evaluateModel).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'start',
        consent: 'six-synthetic-writing-requests',
        expectedModel: 'writer',
        expectedProviderUpdatedAt: provider.updatedAt,
      }),
      { mode: 'replace' },
    );
    await act(async () => rendered.unmount());
    expect(evaluateModel).toHaveBeenLastCalledWith({
      action: 'cancel',
      projectId,
      evaluationId: initial.evaluationId,
    });
  });
  it('explains why unopened projects and unsaved connection changes cannot start', async () => {
    const bridge = contractInput<RendererBridgeAdapter>({ generation: { evaluateModel: vi.fn() } });
    let rendered!: Renderer;
    await act(async () => {
      rendered = create(
        createElement(ModelEvaluationPanel, { bridge, projectId: null, provider, disabled: true }),
      );
    });
    const button = rendered.root.findAll(
      (n) => n.type === 'button' && 'data-start-model-evaluation' in n.props,
    )[0];
    expect(button?.props.disabled).toBe(true);
    expect(text(rendered.root)).toContain('先保存连接设置');
    await act(async () => rendered.unmount());
  });
  it('shows completed protocol evidence separately from writing quality', async () => {
    consent.allowed = true;
    const completed = {
      ...initial,
      state: 'completed' as const,
      profile: {
        ...profile,
        status: 'limited' as const,
        fixtureSetVersion: 'chapter-adaptation-v1',
        evaluatedAt: provider.updatedAt,
        metrics: {
          protocolSampleCount: 6,
          protocolFixtureCount: 6,
          protocolEvidenceVersion: 1,
          structuredSchemaRate: 1,
          protocolContentPassRate: 1,
          independentQualityEvaluated: 0,
        },
      },
    };
    const evaluateModel = vi.fn(async (input: { action: string }) =>
      success(input.action === 'read' ? completed : initial),
    );
    const bridge = contractInput<RendererBridgeAdapter>({
      generation: { getModelSupport: vi.fn(async () => success({ profile })), evaluateModel },
    });
    let rendered!: Renderer;
    vi.useFakeTimers();
    try {
      await act(async () => {
        rendered = create(
          createElement(ModelEvaluationPanel, { bridge, projectId, provider, disabled: false }),
        );
      });
      await click(rendered.root, 'data-start-model-evaluation');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(text(rendered.root)).toContain('已通过六段试写');
      expect(text(rendered.root)).toContain('尚未独立评估');
      expect(text(rendered.root)).toContain('结果已保存');
      await act(async () => rendered.unmount());
      expect(evaluateModel.mock.calls.some(([input]) => input.action === 'cancel')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it('stops the running evaluation if polling fails instead of leaving hidden paid work', async () => {
    consent.allowed = true;
    const evaluateModel = vi.fn(async (input: { action: string }) => {
      if (input.action === 'read') throw new Error('disconnected');
      return success(
        input.action === 'cancel' ? { ...initial, state: 'cancelled' as const } : initial,
      );
    });
    const bridge = contractInput<RendererBridgeAdapter>({
      generation: { getModelSupport: vi.fn(async () => success({ profile })), evaluateModel },
    });
    let rendered!: Renderer;
    vi.useFakeTimers();
    try {
      await act(async () => {
        rendered = create(
          createElement(ModelEvaluationPanel, { bridge, projectId, provider, disabled: false }),
        );
      });
      await click(rendered.root, 'data-start-model-evaluation');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(evaluateModel).toHaveBeenCalledWith({
        action: 'cancel',
        projectId,
        evaluationId: initial.evaluationId,
      });
      expect(text(rendered.root)).toContain('试写连接中断');
      await act(async () => rendered.unmount());
    } finally {
      vi.useRealTimers();
    }
  });
});
