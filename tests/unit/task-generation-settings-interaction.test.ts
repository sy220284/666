import { createRequire } from 'node:module';
import type { createElement as createReactElement, ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ProviderSummarySchema, type LongformAiSettings } from '@worldforge/contracts';
import { TaskGenerationSettings } from '../../apps/desktop/renderer/src/features/settings/task-generation-settings.js';

interface Instance {
  readonly props: Record<string, unknown>;
  readonly children: readonly (Instance | string)[];
  findByProps(props: Record<string, unknown>): Instance;
  findAllByType(type: string): Instance[];
}
interface Renderer {
  readonly root: Instance;
  unmount(): void;
  update(element: ReactElement): void;
}
const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as { createElement: typeof createReactElement };
const { act, create } = rendererRequire('react-test-renderer') as {
  act: (callback: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => Renderer;
};
const provider = ProviderSummarySchema.parse({
  id: 'plan',
  name: '套餐',
  protocol: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-6.3-astra',
  credentialConfigured: true,
  timeoutMs: 30000,
  options: { chatgptPlan: 'enabled' },
  endpoint: {
    scope: 'external',
    origin: 'https://api.openai.com',
    secureTransport: true,
    warnings: [],
  },
  createdAt: '2026-12-30T00:00:00Z',
  updatedAt: '2026-12-30T00:00:00Z',
});
function text(instance: Instance | string): string {
  return typeof instance === 'string' ? instance : instance.children.map(text).join('');
}
async function change(instance: Instance, value: string) {
  await act(() => {
    (instance.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value },
    });
  });
}
async function click(renderer: Renderer, label: string) {
  const button = renderer.root.findAllByType('button').find((item) => text(item) === label)!;
  await act(() => {
    (button.props.onClick as () => void)();
  });
}

describe('精简生成设置交互', () => {
  it('shows plan limits honestly and recommendations never add forbidden temperature', async () => {
    const onChange = vi.fn();
    let renderer!: Renderer;
    await act(() => {
      renderer = create(
        createElement(TaskGenerationSettings, {
          taskType: 'chapter',
          parameters: { temperature: 0.8, maxOutputTokens: 8192 },
          provider,
          disabled: false,
          onChange,
        }),
      );
    });
    expect(text(renderer.root)).toContain('不限制远端思考或套餐用量');
    expect(text(renderer.root.findByProps({ role: 'alert' }))).toContain('不支持');
    expect(renderer.root.findByProps({ 'aria-label': '表达变化' }).props.disabled).toBe(true);
    await click(renderer, '按任务推荐');
    expect(onChange).toHaveBeenLastCalledWith({ maxOutputTokens: 8192, reasoningEffort: 'low' });
    await change(renderer.root.findByProps({ 'aria-label': '输出预算' }), '9000');
    await act(() => {
      (renderer.root.findByProps({ 'aria-label': '输出预算' }).props.onBlur as () => void)();
    });
    expect(onChange).toHaveBeenLastCalledWith({ temperature: 0.8, maxOutputTokens: 9000 });
    const count = onChange.mock.calls.length;
    await change(renderer.root.findByProps({ 'aria-label': '输出预算' }), '20');
    await act(() => {
      (renderer.root.findByProps({ 'aria-label': '输出预算' }).props.onBlur as () => void)();
    });
    expect(onChange).toHaveBeenCalledTimes(count);
    await click(renderer, '恢复自动');
    expect(onChange).toHaveBeenLastCalledWith({});
    await act(() => renderer.unmount());
  });
  it('keeps all intermediate keystrokes until blur, validates then commits once', async () => {
    const onChange = vi.fn();
    let renderer!: Renderer;
    await act(() => {
      renderer = create(
        createElement(TaskGenerationSettings, {
          taskType: 'chapter',
          parameters: undefined,
          provider: { ...provider, baseUrl: 'https://compatible.example/v1', options: {} },
          disabled: false,
          onChange,
        }),
      );
    });
    const input = () => renderer.root.findByProps({ 'aria-label': '输出预算' });
    for (const value of ['8', '81', '819', '8192']) {
      await change(input(), value);
      expect(input().props.value).toBe(value);
    }
    expect(onChange).not.toHaveBeenCalled();
    await act(() => {
      (input().props.onBlur as () => void)();
    });
    expect(onChange).toHaveBeenLastCalledWith({ maxOutputTokens: 8192 });
    const temperature = () => renderer.root.findByProps({ 'aria-label': '表达变化' });
    for (const value of ['0', '0.', '0.7']) {
      await change(temperature(), value);
      expect(temperature().props.value).toBe(value);
    }
    await act(() => {
      (temperature().props.onBlur as () => void)();
    });
    expect(onChange).toHaveBeenLastCalledWith({ temperature: 0.7 });
    const count = onChange.mock.calls.length;
    await change(input(), '20');
    await act(() => {
      (input().props.onBlur as () => void)();
    });
    expect(onChange).toHaveBeenCalledTimes(count);
    expect(input().props['aria-invalid']).toBe(true);
    expect(text(renderer.root)).toContain('512');
    await act(() => renderer.unmount());
  });
  it('restores the committed value after invalid input, allows blank automatic and ignores readonly blur', async () => {
    let renderer!: Renderer;
    const onChange = vi.fn();
    const props = {
      taskType: 'chapter' as const,
      parameters: { maxOutputTokens: 4096 },
      provider,
      disabled: false,
      onChange,
    };
    await act(() => {
      renderer = create(createElement(TaskGenerationSettings, props));
    });
    const input = () => renderer.root.findByProps({ 'aria-label': '输出预算' });
    await change(input(), '1e3');
    await act(() => {
      (input().props.onBlur as () => void)();
    });
    expect(input().props.value).toBe('4096');
    expect(onChange).not.toHaveBeenCalled();
    await change(input(), '');
    await act(() => {
      (input().props.onBlur as () => void)();
    });
    expect(onChange).toHaveBeenLastCalledWith({});
    await act(() =>
      renderer.update(createElement(TaskGenerationSettings, { ...props, disabled: true })),
    );
    await change(input(), '9999');
    await act(() => {
      (input().props.onBlur as () => void)();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(input().props.value).toBe('4096');
    await act(() => renderer.unmount());
  });
  it('keeps disabled handlers inert and includes a distinct recommendation for all eight tasks', async () => {
    const onChange = vi.fn();
    let renderer!: Renderer;
    await act(() => {
      renderer = create(
        createElement(TaskGenerationSettings, {
          taskType: 'chapter',
          parameters: undefined,
          provider,
          disabled: true,
          onChange,
        }),
      );
    });
    await change(renderer.root.findByProps({ 'aria-label': '思考强度' }), 'high');
    await change(renderer.root.findByProps({ 'aria-label': '输出预算' }), '8192');
    await click(renderer, '按任务推荐');
    await click(renderer, '恢复自动');
    expect(onChange).not.toHaveBeenCalled();
    await act(() => renderer.unmount());
    const types: LongformAiSettings['taskRoutes'][number]['taskType'][] = [
      'skeleton',
      'chapter',
      'rewrite',
      'merge',
      'validate',
      'state_extract',
      'idea_explore',
      'journal_summarize',
    ];
    for (const taskType of types) {
      await act(() => {
        renderer = create(
          createElement(TaskGenerationSettings, {
            taskType,
            parameters: undefined,
            provider: { ...provider, baseUrl: 'https://compatible.example/v1', options: {} },
            disabled: false,
            onChange,
          }),
        );
      });
      await click(renderer, '按任务推荐');
      expect(onChange.mock.lastCall?.[0]).toEqual({ temperature: expect.any(Number) });
      await act(() => renderer.unmount());
    }
    expect(onChange).toHaveBeenCalledTimes(8);
  });
});
