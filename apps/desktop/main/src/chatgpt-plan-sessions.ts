import type { ProviderConfig } from '@worldforge/contracts';
import type { CredentialBroker } from './credential-broker.js';
import {
  parseChatGptProfile,
  type ChatGptOAuth,
  type ChatGptProfile,
} from './chatgpt-plan-auth.js';

export const CHATGPT_PLAN_ENDPOINT = 'https://api.openai.com/v1';

export function isChatGptPlan(config: Pick<ProviderConfig, 'protocol' | 'options'>): boolean {
  return (
    config.protocol === 'openai_compatible' &&
    'chatgptPlan' in config.options &&
    Boolean(config.options.chatgptPlan)
  );
}
function isProfile(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    return Boolean(
      parsed && typeof parsed === 'object' && 'kind' in parsed && parsed.kind === 'chatgpt-plan-v1',
    );
  } catch {
    return false;
  }
}

/** One owner-bound encrypted profile per connection. No refresh token crosses into the core or renderer. */
export class ChatGptPlanSessions {
  private readonly tails = new Map<string, Promise<unknown>>();
  constructor(
    private readonly broker: CredentialBroker,
    private readonly oauth: ChatGptOAuth,
  ) {}
  runExclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const pending = (this.tails.get(id) ?? Promise.resolve()).then(operation, operation);
    const tail = pending.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(id, tail);
    void tail.then(() => {
      if (this.tails.get(id) === tail) this.tails.delete(id);
    });
    return pending;
  }
  private async profile(id: string, ref: string): Promise<ChatGptProfile> {
    const value = await this.broker.resolveForProvider(id, ref);
    if (!value) throw new Error('CHATGPT_SIGNIN_REQUIRED');
    return parseChatGptProfile(value);
  }
  /** Called only within runExclusive, including the caller's credential/config transaction. */
  async signInLocked(
    id: string,
    ref: string | null,
    signal?: AbortSignal,
  ): Promise<ChatGptProfile> {
    return this.oauth.signIn(id, ref ? await this.profile(id, ref) : undefined, signal);
  }
  /** Called only within runExclusive. */
  async signOutLocked(
    id: string,
    ref: string,
  ): Promise<{ profile: ChatGptProfile; revoked: boolean }> {
    const outcome = await this.oauth.signOut(await this.profile(id, ref));
    await this.broker.replaceForProvider(id, ref, JSON.stringify(outcome.profile));
    return outcome;
  }
  async status(id: string, ref: string): Promise<ChatGptProfile['status']> {
    return this.runExclusive(id, async () => (await this.profile(id, ref)).status);
  }
  async resolve(config: ProviderConfig): Promise<string | null> {
    return this.runExclusive(config.id, async () => {
      if (!config.credentialRef) return null;
      if (!isChatGptPlan(config)) {
        const raw = await this.broker.resolveForProvider(config.id, config.credentialRef);
        if (raw && isProfile(raw)) throw new Error('CHATGPT_BILLING_MISMATCH');
        return raw;
      }
      if (
        config.baseUrl !== CHATGPT_PLAN_ENDPOINT ||
        config.protocol !== 'openai_compatible' ||
        config.options.chatgptPlan !== 'enabled'
      )
        throw new Error('CHATGPT_SIGNIN_REQUIRED');
      let profile = await this.profile(config.id, config.credentialRef);
      if (profile.status !== 'enabled') throw new Error('CHATGPT_SIGNIN_REQUIRED');
      if (profile.expiresAt <= Date.now() + 60000) {
        profile = await this.oauth.refresh(profile);
        await this.broker.replaceForProvider(
          config.id,
          config.credentialRef,
          JSON.stringify(profile),
        );
      }
      if (profile.status !== 'enabled' || !profile.accessToken)
        throw new Error('CHATGPT_SIGNIN_REQUIRED');
      return profile.accessToken;
    });
  }
}
