import { describe, expect, it, vi } from 'vitest';
import {
  GenerationRequestSchema,
  ProviderConfigSchema,
  type ProviderEvent,
} from '@worldforge/contracts';
import { createProviderAdapter } from '../../packages/core-service/src/provider-adapters.js';
import { anthropicOutputConfig } from '../../packages/core-service/src/provider-request-parameters.js';
const config = ProviderConfigSchema.parse({
  id: 'plan',
  name: '套餐',
  protocol: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-6.3-astra',
  credentialRef: null,
  timeoutMs: 30000,
  options: { chatgptPlan: 'enabled' },
  createdAt: '2026-12-30T00:00:00Z',
  updatedAt: '2026-12-30T00:00:00Z',
});
const request = GenerationRequestSchema.parse({
  runId: '550e8400-e29b-41d4-a716-446655440000',
  model: config.model,
  systemPrompt: '写作',
  messages: [{ role: 'user', content: '旧约' }],
  maxOutputTokens: 512,
  reasoningEffort: 'high',
  metadata: {
    taskType: 'chapter',
    promptId: 'chapter.test',
    promptVersion: 1,
    constraintHash: '0'.repeat(64),
  },
});
const sse = (...events: unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

describe('任务参数到实际请求的最后边界', () => {
  it('sends plan reasoning but no forbidden fields, preserving local-only budget metadata', async () => {
    let body: unknown;
    const adapter = createProviderAdapter(config, 'test-not-a-real-token', {
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return sse(
          { type: 'response.output_text.delta', delta: '旧约未解。' },
          { type: 'response.completed' },
        );
      },
    });
    for await (const _ of adapter.generate(
      { ...request, temperature: 0.8, localOutputTokenLimit: 512 },
      new AbortController().signal,
    )) {
      /* consume */
    }
    expect(body).toEqual({
      model: config.model,
      instructions: '写作',
      input: request.messages,
      reasoning: { effort: 'high' },
      store: false,
      stream: true,
    });
  });
  it('stops over-budget plan streaming without reporting a truncated response as complete', async () => {
    const events: ProviderEvent[] = [];
    // A slow transport cancellation must not hold the task open forever.
    const cancel = vi.fn(() => new Promise<void>(() => undefined));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '雨'.repeat(600) })}\n\n`,
          ),
        );
      },
      cancel,
    });
    const adapter = createProviderAdapter(config, 'test-not-a-real-token', {
      fetch: async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }),
    });
    await expect(
      (async () => {
        for await (const event of adapter.generate(
          { ...request, localOutputTokenLimit: 512 },
          new AbortController().signal,
        ))
          events.push(event);
      })(),
    ).rejects.toMatchObject({ code: 'AI_OUTPUT_BUDGET_REACHED_015', retryable: false });
    expect(events.some((event) => event.type === 'delta')).toBe(true);
    expect(events.some((event) => event.type === 'completed')).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('keeps native Anthropic effort and schema in the same output configuration', async () => {
    const anthropic = ProviderConfigSchema.parse({
      ...config,
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-sonnet-5-6',
      options: {},
    });
    const generation = {
      ...request,
      model: anthropic.model,
      structuredOutput: { name: 'result', schema: { type: 'object' } },
    };
    expect(anthropicOutputConfig(anthropic, generation, true)).toEqual({
      output_config: {
        effort: 'high',
        format: { type: 'json_schema', schema: { type: 'object' } },
      },
    });
    expect(
      anthropicOutputConfig(
        { ...anthropic, baseUrl: 'https://proxy.example/v1' },
        generation,
        false,
      ),
    ).toEqual({});
    let body: unknown;
    const adapter = createProviderAdapter(anthropic, 'test-not-a-real-key', {
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return sse(
          { type: 'content_block_delta', delta: { text: '旧约未解。' } },
          { type: 'message_stop' },
        );
      },
    });
    for await (const _ of adapter.generate(generation, new AbortController().signal)) {
      /* consume */
    }
    expect(body).toMatchObject({
      max_tokens: 512,
      output_config: {
        effort: 'high',
        format: { type: 'json_schema', schema: { type: 'object' } },
      },
    });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('reasoning_effort');
  });
});
