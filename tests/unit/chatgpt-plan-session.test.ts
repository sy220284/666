import { describe, expect, it, vi } from 'vitest';
import { ChatGptPlanSessions } from '../../apps/desktop/main/src/chatgpt-plan-sessions.js';
import type {
  ChatGptProfile,
  ChatGptOAuth,
} from '../../apps/desktop/main/src/chatgpt-plan-auth.js';
import type { CredentialBroker } from '../../apps/desktop/main/src/credential-broker.js';
import type { ProviderConfig } from '@worldforge/contracts';

const profile: ChatGptProfile = {
  kind: 'chatgpt-plan-v1',
  clientId: 'oaiapp_fixture',
  subject: 'user',
  email: 'writer@example.invalid',
  status: 'enabled',
  accessToken: 'old',
  refreshToken: 'refresh',
  idToken: 'id',
  expiresAt: 0,
  scopes: ['chatgpt.tokens.use.direct', 'resource.invoke', 'offline_access'],
};
const config: ProviderConfig = {
  id: 'chatgpt-plan-test',
  name: 'ChatGPT',
  protocol: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-6.2-sol',
  credentialRef: 'cred_550e8400-e29b-41d4-a716-446655440000',
  timeoutMs: 30000,
  options: { chatgptPlan: 'enabled' },
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};
describe('ChatGPT plan credential isolation', () => {
  it('serializes rotating refresh and exposes only the access token', async () => {
    let stored = JSON.stringify(profile);
    const broker = {
      resolveForProvider: async () => stored,
      replaceForProvider: async (_id: string, _ref: string, value: string) => {
        stored = value;
      },
    } as unknown as CredentialBroker;
    const refresh = vi.fn(async () => ({
      ...profile,
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: Date.now() + 3600000,
    }));
    const manager = new ChatGptPlanSessions(broker, { refresh } as unknown as ChatGptOAuth);
    expect(await Promise.all([manager.resolve(config), manager.resolve(config)])).toEqual([
      'new-access',
      'new-access',
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stored)).toMatchObject({ refreshToken: 'new-refresh' });
    await expect(
      manager.resolve({ ...config, baseUrl: 'https://other.invalid/v1' }),
    ).rejects.toThrow();
    await expect(manager.resolve({ ...config, options: {} })).rejects.toThrow();
  });
});
