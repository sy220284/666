import { describe, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '@worldforge/contracts';

import { ProviderConnectionService } from '../../packages/core-service/src/provider-connection.js';

const now = '2026-12-30T00:00:00.000Z';
const secret = 'test-secret-never-exposed';
function config(baseUrl = 'https://provider.example/v1'): ProviderConfig {
  return {
    id: 'test-provider',
    name: '测试服务',
    protocol: 'openai_compatible',
    baseUrl,
    model: 'writer-old',
    timeoutMs: 1000,
    credentialRef: null,
    options: {},
    createdAt: now,
    updatedAt: now,
  };
}
const lookup = async () => [{ address: '8.8.8.8', family: 4 }];
const json = (data: unknown) =>
  new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
describe('服务模型目录真实读取边界', () => {
  it('只读 GET 已配置地址，严格去重、过滤无效ID和回显密钥，不发送选中模型或作品', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      expect(String(input)).toBe('https://provider.example/v1/models');
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(init?.redirect).toBe('manual');
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${secret}`);
      return json({
        data: [
          { id: 'writer-next' },
          { id: 'writer-next' },
          { id: 'another/model:v2' },
          { id: secret },
          { id: 'bad\nvalue' },
          { id: null },
          { credential: secret },
        ],
      });
    });
    const provider = config();
    const result = await new ProviderConnectionService({
      lookup,
      fetch,
      clock: { now: () => new Date(now) },
    }).listModels(provider, secret);
    expect(fetch).toHaveBeenCalledOnce();
    expect(result).toEqual({
      providerId: provider.id,
      configUpdatedAt: now,
      status: 'available',
      models: ['writer-next', 'another/model:v2'],
      complete: true,
      checkedAt: now,
    });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(provider.model).toBe('writer-old');
  });
  it('Anthropic 在同地址按游标分页，不跟随响应指定的第三方地址', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://provider.example');
      expect(init?.method).toBe('GET');
      expect(new Headers(init?.headers).get('x-api-key')).toBe(secret);
      return url.searchParams.get('after_id')
        ? json({ data: [{ id: 'claude-new' }], has_more: false })
        : json({
            data: [{ id: 'claude-first' }],
            has_more: true,
            last_id: 'claude-first',
            next: 'https://evil.invalid/models',
          });
    });
    const result = await new ProviderConnectionService({ lookup, fetch }).listModels(
      { ...config(), protocol: 'anthropic', options: { anthropicVersion: '2023-06-01' } },
      secret,
    );
    expect(result.models).toEqual(['claude-first', 'claude-new']);
    expect(result.complete).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('无列表接口返回可手动填写状态，认证失败和重定向明确拒绝', async () => {
    const make = (status: number) =>
      new ProviderConnectionService({
        lookup,
        fetch: vi.fn(
          async () => new Response(null, { status, headers: { location: 'https://evil.invalid' } }),
        ),
      });
    await expect(make(404).listModels(config(), secret)).resolves.toMatchObject({
      status: 'unsupported',
      models: [],
      complete: false,
    });
    await expect(make(401).listModels(config(), secret)).rejects.toMatchObject({
      code: 'AI_AUTH_FAILED_004',
    });
    await expect(make(302).listModels(config(), secret)).rejects.toMatchObject({
      code: 'AI_ENDPOINT_UNSAFE_013',
    });
  });
  it('DNS 尚未完成时取消，之后不携带密钥发起请求', async () => {
    let finish!: (value: { address: string; family: number }[]) => void;
    const pending = () =>
      new Promise<{ address: string; family: number }[]>((resolve) => {
        finish = resolve;
      });
    const fetch = vi.fn<typeof globalThis.fetch>();
    const controller = new AbortController();
    const service = new ProviderConnectionService({ lookup: pending, fetch });
    const result = service.listModels(config(), secret, controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'COMMON_CANCELLED_004' });
    finish([{ address: '8.8.8.8', family: 4 }]);
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('DNS 超时也计入目录读取时限', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const service = new ProviderConnectionService({
      lookup: () => new Promise(() => {}),
      fetch,
    });
    await expect(service.listModels(config(), secret)).rejects.toMatchObject({
      code: 'AI_REQUEST_TIMEOUT_006',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
