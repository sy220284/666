import type { CoreProviderResult, GenerationRequest, ProviderConfig } from '@worldforge/contracts';
import { describe, expect, it } from 'vitest';

import {
  ProviderModelCatalogCache,
  MODEL_CATALOG_TTL_MS,
} from '../../apps/desktop/main/src/provider-model-catalog-cache.js';
import {
  PROVIDER_PRESETS,
  applyProviderPreset,
  changeProviderModel,
  mergeModelOptions,
  presetForAddress,
  uniqueProviderId,
} from '../../apps/desktop/renderer/src/features/settings/provider-presets.js';
import {
  connectionProbeBudget,
  omitsSampling,
  openAiRequestBody,
  supportsNativeSchemaProbe,
} from '../../packages/core-service/src/provider-request-parameters.js';

const now = '2026-12-30T00:00:00.000Z';
function config(baseUrl: string, model: string): ProviderConfig {
  return {
    id: 'test-provider',
    name: '测试服务',
    protocol: 'openai_compatible',
    baseUrl,
    model,
    timeoutMs: 30_000,
    options: {},
    credentialRef: null,
    createdAt: now,
    updatedAt: now,
  };
}
const generation: GenerationRequest = {
  runId: '550e8400-e29b-41d4-a716-446655440000',
  model: 'gpt-6.3-astra',
  systemPrompt: 'Write fiction.',
  messages: [{ role: 'user', content: 'story' }],
  maxOutputTokens: 512,
  temperature: 0.7,
  metadata: {
    taskType: 'validate',
    promptId: 'test',
    promptVersion: 1,
    constraintHash: '0'.repeat(64),
  },
  structuredOutput: {
    name: 'answer',
    schema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
      additionalProperties: false,
    },
  },
};

describe('写作模型推荐与请求兼容', () => {
  it('提供七家服务、十九个具体模型，保留自由填写而不保留两个专用本机预设', () => {
    expect(PROVIDER_PRESETS).toHaveLength(8);
    expect(PROVIDER_PRESETS.flatMap((one) => one.models)).toHaveLength(19);
    expect(PROVIDER_PRESETS.map((one) => one.id)).not.toContain('ollama');
    expect(PROVIDER_PRESETS.map((one) => one.id)).not.toContain('lm-studio');
    for (const preset of PROVIDER_PRESETS.filter(({ id }) => id !== 'custom')) {
      expect(new URL(preset.config.baseUrl).protocol).toBe('https:');
      expect(preset.models[0]?.id).toBe(preset.config.model);
      expect(presetForAddress(preset.config)?.id).toBe(preset.id);
    }
    expect(applyProviderPreset('custom').model).toBe('');
    expect(presetForAddress(config('http://127.0.0.1:11434/v1', 'my-local-model'))).toBeUndefined();
  });

  it('合并推荐和服务列表不重复，不覆盖所选模型或旧连接', () => {
    const old = config('http://127.0.0.1:1234/v1', 'writer-custom');
    expect(presetForAddress(old)).toBeUndefined();
    expect(
      mergeModelOptions([{ id: 'gpt-test', purpose: '正文' }], ['gpt-test', 'gpt-next']),
    ).toEqual([
      { id: 'gpt-test', label: '正文 · 服务列表' },
      { id: 'gpt-next', label: '服务列表' },
    ]);
    expect(
      uniqueProviderId('openai-compatible', [
        { id: 'openai-compatible' },
        { id: 'openai-compatible-2' },
      ]),
    ).toBe('openai-compatible-3');
    expect(
      changeProviderModel({ ...old, options: { contextWindowTokens: 8192 } }, 'new-model').options,
    ).toEqual({});
    expect(old.model).toBe('writer-custom');
  });

  it('最新 OpenAI GPT 6 使用正式输出上限与采样约束，不污染其他兼容服务', () => {
    const body = openAiRequestBody(
      config('https://api.openai.com/v1', generation.model),
      generation,
      true,
    );
    expect(body).toMatchObject({
      max_completion_tokens: 512,
      reasoning_effort: 'low',
      store: false,
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(body).not.toHaveProperty('max_tokens');
    expect(body).not.toHaveProperty('temperature');
    const legacy = openAiRequestBody(
      config('https://provider.example/v1', generation.model),
      generation,
      true,
    );
    expect(legacy).toMatchObject({ max_tokens: 512, temperature: 0.7 });
    expect(legacy).not.toHaveProperty('reasoning_effort');
    expect(legacy).not.toHaveProperty('store');
    const terra = { ...generation, model: 'gpt-6.1-terra' };
    expect(
      openAiRequestBody(config('https://api.openai.com/v1', terra.model), terra, false),
    ).toMatchObject({ reasoning_effort: 'none' });
  });

  it('Claude 5 与 Kimi 3 不传被拒绝的固定采样参数，Kimi 使用正确的输出限制', () => {
    const anthropic = {
      ...config('https://api.anthropic.com/v1', 'claude-sonnet-5-6'),
      protocol: 'anthropic' as const,
    };
    expect(omitsSampling(anthropic, anthropic.model)).toBe(true);
    expect(connectionProbeBudget(anthropic)).toBeGreaterThan(16);
    const kimi = { ...generation, model: 'kimi-k3.1-pro' };
    const body = openAiRequestBody(config('https://api.moonshot.cn/v1', kimi.model), kimi, true);
    expect(body).toMatchObject({ max_completion_tokens: 512, reasoning_effort: 'low' });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('max_tokens');
  });

  it('DeepSeek 和 GLM 的普通 JSON 模式保留本地结构验证所需的 Schema，不虚报原生严格输出', () => {
    for (const [address, model] of [
      ['https://api.deepseek.com', 'deepseek-flash'],
      ['https://open.bigmodel.cn/api/paas/v4', 'glm-5.4'],
    ] as const) {
      const provider = config(address, model);
      expect(supportsNativeSchemaProbe(provider)).toBe(false);
      const body = openAiRequestBody(provider, { ...generation, model }, true);
      expect(body.response_format).toEqual({ type: 'json_object' });
      expect(body.messages[0]?.content).toContain(
        JSON.stringify(generation.structuredOutput?.schema),
      );
      expect(body.max_tokens).toBe(512);
      if (model === 'deepseek-flash')
        expect(body).toMatchObject({ thinking: { type: 'disabled' } });
      else expect(body).not.toHaveProperty('thinking');
    }
  });
  it('Gemini 保留流式统计，使用允许的思考档位', () => {
    const model = 'gemini-4-carbon';
    const body = openAiRequestBody(
      config('https://generativelanguage.googleapis.com/v1beta/openai/', model),
      { ...generation, model },
      true,
    );
    expect(body).toMatchObject({
      reasoning_effort: 'low',
      stream_options: { include_usage: true },
      response_format: { type: 'json_schema' },
    });
  });
});

describe('模型目录缓存', () => {
  const provider = config('https://api.openai.com/v1', 'gpt-6.1-terra');
  const result: CoreProviderResult = {
    ok: true,
    operation: 'provider.models.list',
    data: {
      providerId: provider.id,
      configUpdatedAt: provider.updatedAt,
      checkedAt: now,
      status: 'available',
      models: ['gpt-6.1-terra', 'gpt-next'],
      complete: true,
    },
  };
  it('自动读取限时缓存，手动刷新节流，变更或删除连接立即失效', () => {
    let time = 1_000;
    const cache = new ProviderModelCatalogCache(() => time);
    expect(cache.get(provider, false)).toBeNull();
    cache.store(provider, result);
    expect(cache.get(provider, false)).toBe(result);
    expect(cache.get(provider, true)).toBe(result);
    time += 2_001;
    expect(cache.get(provider, true)).toBeNull();
    expect(cache.get(provider, false)).toBe(result);
    expect(cache.get({ ...provider, baseUrl: 'https://example.invalid/v1' }, false)).toBeNull();
    expect(cache.get({ ...provider, id: 'another-provider' }, false)).toBeNull();
    expect(cache.get({ ...provider, updatedAt: '2026-12-30T00:01:00.000Z' }, false)).toBeNull();
    time += MODEL_CATALOG_TTL_MS;
    expect(cache.get(provider, false)).toBeNull();
    cache.store(provider, result);
    cache.invalidate(provider.id);
    expect(cache.get(provider, false)).toBeNull();
  });
  it('失败最多缓存一分钟，保留手动重试入口且不接受非目录操作结果', () => {
    let time = 1_000;
    const cache = new ProviderModelCatalogCache(() => time);
    const failure: CoreProviderResult = {
      ok: false,
      operation: 'provider.models.list',
      errorCode: 'AI_AUTH_FAILED_004',
    };
    cache.store(provider, failure);
    time += 2_001;
    expect(cache.get(provider, false)).toBe(failure);
    expect(cache.get(provider, true)).toBeNull();
    time += 60_000;
    expect(cache.get(provider, false)).toBeNull();
    cache.store(provider, {
      ok: true,
      operation: 'provider.config.remove',
      data: { removed: true },
    });
    expect(cache.get(provider, false)).toBeNull();
  });
});
