import { describe, expect, it } from 'vitest';
import type { ChapterWorkflowRecord, ProviderConfig } from '@worldforge/contracts';
import { assertChapterWorkflowProvider } from '../../packages/core-service/src/generation/chapter-workflow-record.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

describe('创作流程连接版本', () => {
  it('Core拒绝同端点同模型的凭据更换，以及缺少版本的历史授权', () => {
    const provider = contractInput<ProviderConfig>({
      protocol: 'openai_compatible',
      baseUrl: 'http://127.0.0.1/v1',
      model: 'writer',
      updatedAt: '2026-12-30T00:00:00.000Z',
      options: {},
    });
    const record = contractInput<ChapterWorkflowRecord>({
      providerBinding: {
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        model: provider.model,
        chatgptPlan: false,
        updatedAt: provider.updatedAt,
      },
    });
    expect(() => assertChapterWorkflowProvider(record, provider)).not.toThrow();
    expect(() =>
      assertChapterWorkflowProvider(record, {
        ...provider,
        updatedAt: '2026-12-31T00:00:00.000Z',
      }),
    ).toThrow();
    Reflect.deleteProperty(record.providerBinding, 'updatedAt');
    expect(() => assertChapterWorkflowProvider(record, provider)).toThrow();
  });
});
