import { describe, expect, it } from 'vitest';
import {
  ProviderConfigSchema,
  ProviderSaveInputSchema,
  type GenerationRequest,
} from '@worldforge/contracts';
import { createProviderAdapter } from '../../packages/core-service/src/provider-adapters.js';

const config = () =>
  ProviderConfigSchema.parse({
    id: 'chatgpt-plan-test',
    name: 'ChatGPT test',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.2-sol',
    credentialRef: 'cred_550e8400-e29b-41d4-a716-446655440000',
    timeoutMs: 30_000,
    options: { chatgptPlan: 'enabled' },
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
  });
const generation: GenerationRequest = {
  runId: '550e8400-e29b-41d4-a716-446655440000',
  model: 'gpt-6.2-sol',
  systemPrompt: '写作指令',
  messages: [{ role: 'user', content: '写一句原创小说' }],
  maxOutputTokens: 200,
  temperature: 0.7,
  metadata: {
    taskType: 'chapter',
    promptId: 'chapter.test',
    promptVersion: 1,
    constraintHash: '0'.repeat(64),
  },
};
const sse = (...events: unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
describe('ChatGPT plan Responses adapter', () => {
  it('uses only the public Responses API and the account catalog', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const provider = createProviderAdapter(config(), 'fake-account-access-token', {
      fetch: async (url, init) => {
        calls.push({ url: String(url), ...(init ? { init } : {}) });
        return String(url).endsWith('/models')
          ? Response.json({
              models: [
                { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' },
                { slug: 'private-model', visibility: 'hidden' },
              ],
            })
          : sse(
              { type: 'response.output_text.delta', delta: '春天到了。' },
              {
                type: 'response.completed',
                response: { usage: { input_tokens: 11, output_tokens: 5 } },
              },
            );
      },
    });
    expect(await provider.listModels()).toMatchObject({
      models: ['gpt-6.2-sol'],
      displayNames: { 'gpt-6.2-sol': 'GPT-6.2 Sol' },
      complete: true,
    });
    const events = [];
    for await (const event of provider.generate(generation, new AbortController().signal))
      events.push(event);
    expect(calls.map((call) => call.url)).toEqual([
      'https://api.openai.com/v1/models',
      'https://api.openai.com/v1/responses',
    ]);
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      model: 'gpt-6.2-sol',
      instructions: '写作指令',
      input: generation.messages,
      stream: true,
      store: false,
    });
    expect(events).toEqual([
      { type: 'connected' },
      { type: 'delta', text: '春天到了。' },
      { type: 'usage', inputTokens: 11, outputTokens: 5 },
      { type: 'completed' },
    ]);
  });
  it('does not accept a truncated stream as completed', async () => {
    const provider = createProviderAdapter(config(), 'fake-account-access-token', {
      fetch: async () => sse({ type: 'response.output_text.delta', delta: '未完成' }),
    });
    await expect(
      (async () => {
        for await (const _event of provider.generate(generation, new AbortController().signal)) {
          /* consume */
        }
      })(),
    ).rejects.toMatchObject({ code: 'AI_STREAM_INTERRUPTED_009' });
  });
  it('requires account authorization and rejects API-key substitution', () => {
    const { credentialRef: _ref, createdAt: _created, updatedAt: _updated, ...editable } = config();
    expect(
      ProviderSaveInputSchema.safeParse({
        config: editable,
        credential: { action: 'chatgpt_sign_in' },
      }).success,
    ).toBe(true);
    expect(
      ProviderSaveInputSchema.safeParse({
        config: editable,
        credential: { action: 'replace', credential: 'fake-key' },
      }).success,
    ).toBe(false);
    expect(
      ProviderSaveInputSchema.safeParse({
        config: { ...editable, baseUrl: 'https://other.invalid/v1' },
        credential: { action: 'chatgpt_sign_in' },
      }).success,
    ).toBe(false);
    expect(
      ProviderSaveInputSchema.safeParse({
        config: { ...editable, options: {} },
        credential: { action: 'chatgpt_sign_in' },
      }).success,
    ).toBe(false);
  });
  it('stops when the included usage limit is reached', async () => {
    const provider = createProviderAdapter(config(), 'fake-token', {
      fetch: async () =>
        Response.json(
          { error: { code: 'subscription_sharing_usage_limit_exceeded' } },
          { status: 429 },
        ),
    });
    await expect(
      (async () => {
        for await (const _event of provider.generate(generation, new AbortController().signal)) {
          /* consume */
        }
      })(),
    ).rejects.toMatchObject({ code: 'AI_RATE_LIMITED_005', retryable: false });
  });
  it('rejects a substituted endpoint before requests', () => {
    expect(() =>
      createProviderAdapter(
        { ...config(), baseUrl: 'https://example.invalid/v1' },
        'fake-account-access-token',
      ),
    ).toThrow();
  });
});
