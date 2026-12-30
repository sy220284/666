import { expect, it, vi } from 'vitest';
import {
  ProviderConfigInputSchema,
  type GenerationRequest,
  type ProviderConfig,
} from '@worldforge/contracts';
import { createProviderAdapter } from '../../packages/core-service/src/provider-adapters.js';
import { ConstraintPackageServiceError } from '../../packages/core-service/src/constraint-package.js';
import { generationOperationError } from '../../packages/core-service/src/generation-operation-error.js';
import {
  assertGenerationContextFits,
  generationConstraintBudget,
} from '../../packages/core-service/src/generation-limits.js';

const provider: ProviderConfig = {
  id: 'local-writer',
  name: '本地写作模型',
  protocol: 'openai_compatible',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'writer',
  credentialRef: null,
  timeoutMs: 30_000,
  options: { contextWindowTokens: 8_192 },
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};

const request: GenerationRequest = {
  runId: '550e8400-e29b-41d4-a716-446655440000',
  model: 'writer',
  systemPrompt: '根据作者确认的大纲生成正文。',
  messages: [{ role: 'user', content: '人物回忆起旧日承诺。' }],
  maxOutputTokens: 1_024,
  metadata: {
    taskType: 'chapter',
    promptId: 'chapter.generate',
    promptVersion: 1,
    constraintHash: '0'.repeat(64),
  },
};

it('reserves mandatory task material and output before trimming optional context', () => {
  const budget = generationConstraintBudget(provider, 2_000, '雨'.repeat(2_000));
  expect(budget.maxInputTokens).toBeGreaterThan(512);
  expect(budget.maxInputTokens).toBeLessThan(4_192);
  expect(() => generationConstraintBudget(provider, 5_000, '雨'.repeat(2_000))).toThrow(
    expect.objectContaining({ code: 'AI_CONTEXT_OVERFLOW_007' }),
  );
});

it('checks actual serialized input and reserves output; unknown capacity stays compatible', () => {
  expect(() => assertGenerationContextFits(provider, request)).not.toThrow();
  expect(() =>
    assertGenerationContextFits(provider, {
      ...request,
      messages: [{ role: 'user', content: '雨'.repeat(7_000) }],
    }),
  ).toThrow(expect.objectContaining({ code: 'AI_CONTEXT_OVERFLOW_007' }));
  expect(generationConstraintBudget({ ...provider, options: {} }, 8_000, '雨')).toEqual({});
});

it('blocks oversized text before an outbound Provider fetch', async () => {
  const fetchSpy = vi.fn<typeof fetch>();
  const adapter = createProviderAdapter(provider, null, { fetch: fetchSpy });
  const result = adapter.generate(
    {
      ...request,
      messages: [{ role: 'user', content: '雨'.repeat(8_000) }],
    },
    new AbortController().signal,
  );
  await expect(result[Symbol.asyncIterator]().next()).rejects.toMatchObject({
    code: 'AI_CONTEXT_OVERFLOW_007',
  });
  expect(fetchSpy).not.toHaveBeenCalled();
});

it('accepts an explicit capacity without widening the secret option allowlist', () => {
  const config = {
    id: provider.id,
    name: provider.name,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    model: provider.model,
    credentialRef: provider.credentialRef,
    timeoutMs: provider.timeoutMs,
    options: provider.options,
  };
  expect(ProviderConfigInputSchema.safeParse(config).success).toBe(true);
  expect(
    ProviderConfigInputSchema.safeParse({
      ...config,
      options: { contextWindowTokens: 100 },
    }).success,
  ).toBe(false);
  expect(
    ProviderConfigInputSchema.safeParse({
      ...config,
      options: { contextWindowTokens: 8_192, apiKey: 'secret' },
    }).success,
  ).toBe(false);
});

it('reports mandatory context overflow using the existing author-facing error', () => {
  expect(
    generationOperationError(
      new ConstraintPackageServiceError('CONSTRAINT_PACKAGE_BUDGET_EXCEEDED', 'budget'),
    ),
  ).toBe('AI_CONTEXT_OVERFLOW_007');
});
