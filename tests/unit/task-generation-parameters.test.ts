import { describe, expect, it } from 'vitest';
import {
  AiTaskRouteSchema,
  modelParameterSupport,
  GenerationRequestSchema,
  type ProviderConfig,
} from '@worldforge/contracts';
import { resolveTaskGenerationParameters } from '../../packages/core-service/src/task-generation-parameters.js';
import { openAiRequestBody } from '../../packages/core-service/src/provider-request-parameters.js';
import { generationConstraintBudget } from '../../packages/core-service/src/generation-limits.js';

const provider: ProviderConfig = {
  id: 'writer',
  name: '写作',
  protocol: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-6.3-astra',
  credentialRef: null,
  timeoutMs: 30000,
  options: {},
  createdAt: '2026-12-30T00:00:00Z',
  updatedAt: '2026-12-30T00:00:00Z',
};
const generation = () =>
  GenerationRequestSchema.parse({
    runId: '550e8400-e29b-41d4-a716-446655440000',
    model: provider.model,
    systemPrompt: '写小说',
    messages: [{ role: 'user', content: '旧信封' }],
    maxOutputTokens: 4096,
    metadata: {
      taskType: 'chapter',
      promptId: 'chapter.test',
      promptVersion: 1,
      constraintHash: '0'.repeat(64),
    },
  });

describe('八类任务的可选生成参数', () => {
  it('reads old routes unchanged and strictly validates newly saved parameters', () => {
    const old = {
      taskType: 'chapter',
      primaryProviderId: null,
      fallbackProviderIds: [],
      minimumSupport: 'verified',
    };
    expect(AiTaskRouteSchema.parse(old)).toEqual(old);
    expect(
      AiTaskRouteSchema.parse({
        ...old,
        parameters: { temperature: 0, reasoningEffort: 'high', maxOutputTokens: 8192 },
      }).parameters,
    ).toEqual({ temperature: 0, reasoningEffort: 'high', maxOutputTokens: 8192 });
    for (const parameters of [
      { temperature: 3 },
      { maxOutputTokens: 0 },
      { reasoningEffort: 'magic' },
      { apiKey: 'secret' },
    ])
      expect(AiTaskRouteSchema.safeParse({ ...old, parameters }).success).toBe(false);
  });
  it('leaves every automatic default unchanged and reserves the chosen output consistently', () => {
    expect(resolveTaskGenerationParameters(provider, undefined, 3000)).toEqual({
      maxOutputTokens: 3000,
    });
    const selected = resolveTaskGenerationParameters(
      provider,
      { maxOutputTokens: 5000, reasoningEffort: 'high' },
      3000,
    );
    expect(selected).toEqual({ maxOutputTokens: 5000, reasoningEffort: 'high' });
    const body = openAiRequestBody(provider, { ...generation(), ...selected }, true);
    expect(body).toMatchObject({ max_completion_tokens: 5000, reasoning_effort: 'high' });
    const sized = { ...provider, options: { contextWindowTokens: 16000 } };
    expect(
      generationConstraintBudget(sized, selected.maxOutputTokens, '旧信封').maxInputTokens,
    ).toBeLessThan(generationConstraintBudget(sized, 3000, '旧信封').maxInputTokens!);
  });
  it('does not infer native reasoning from a third-party model name or hide unsupported author settings', () => {
    const thirdParty = { ...provider, baseUrl: 'https://compatible.example/v1' };
    expect(modelParameterSupport(thirdParty).reasoningEfforts).toEqual([]);
    expect(() =>
      resolveTaskGenerationParameters(thirdParty, { reasoningEffort: 'high' }, 3000),
    ).toThrow();
    expect(() => resolveTaskGenerationParameters(provider, { temperature: 0.7 }, 3000)).toThrow();
    expect(resolveTaskGenerationParameters(thirdParty, { temperature: 0 }, 3000)).toEqual({
      maxOutputTokens: 3000,
      temperature: 0,
    });
  });
  it('uses one normalized HTTPS/default-port native capability policy at settings and wire boundary', () => {
    for (const baseUrl of ['https://%61pi.openai.com/v1', 'https://API.OPENAI.COM:443/v1']) {
      const config = { ...provider, baseUrl };
      expect(modelParameterSupport(config).temperatureMax).toBeNull();
      expect(() => resolveTaskGenerationParameters(config, { temperature: 0.8 }, 4096)).toThrow();
      expect(
        openAiRequestBody(config, { ...generation(), reasoningEffort: 'high' }, true),
      ).toMatchObject({ max_completion_tokens: 4096, reasoning_effort: 'high' });
    }
    for (const baseUrl of ['https://api.openai.com:8443/v1', 'https://api.openai.com.example/v1']) {
      const config = { ...provider, baseUrl };
      expect(modelParameterSupport(config)).toMatchObject({
        temperatureMax: 2,
        reasoningEfforts: [],
      });
      const request = {
        ...generation(),
        ...resolveTaskGenerationParameters(config, { temperature: 0.8 }, 4096),
      };
      const body = openAiRequestBody(config, request, true);
      expect(body).toMatchObject({ max_tokens: 4096, temperature: 0.8 });
      expect(body).not.toHaveProperty('reasoning_effort');
      expect(body).not.toHaveProperty('max_completion_tokens');
    }
  });
  it('distinguishes a local ChatGPT plan budget from a remote output cap', () => {
    const plan = { ...provider, options: { chatgptPlan: 'enabled' as const } };
    expect(modelParameterSupport(plan)).toMatchObject({
      temperatureMax: null,
      outputBudget: 'local_estimate',
    });
    expect(
      resolveTaskGenerationParameters(
        plan,
        { maxOutputTokens: 8192, reasoningEffort: 'medium' },
        4096,
      ),
    ).toEqual({ maxOutputTokens: 8192, localOutputTokenLimit: 8192, reasoningEffort: 'medium' });
    expect(resolveTaskGenerationParameters(plan, undefined, 4096)).toEqual({
      maxOutputTokens: 4096,
    });
    expect(() => resolveTaskGenerationParameters(plan, { temperature: 1 }, 4096)).toThrow();
  });
  it('respects the native Anthropic temperature range and protocol-specific effort mapping', () => {
    const legacy = {
      ...provider,
      protocol: 'anthropic' as const,
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-legacy',
    };
    expect(modelParameterSupport(legacy).temperatureMax).toBe(1);
    expect(() => resolveTaskGenerationParameters(legacy, { temperature: 1.5 }, 3000)).toThrow();
    expect(modelParameterSupport({ ...legacy, model: 'claude-sonnet-5-6' })).toMatchObject({
      temperatureMax: null,
      reasoningEfforts: ['low', 'medium', 'high'],
    });
  });
});
