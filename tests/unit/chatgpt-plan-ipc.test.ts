import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_COMMANDS,
  IPC_CHANNELS,
  PROTOCOL_VERSION,
  PROVIDER_CORE_OPERATIONS,
  type CoreProviderOperation,
  type CoreProviderResult,
  type ProviderConfig,
} from '@worldforge/contracts';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { registerProviderIpcHandlers } from '../../apps/desktop/main/src/provider-ipc-handlers.js';
import type { CoreSupervisor } from '../../apps/desktop/main/src/core-supervisor.js';
import type { PrivacyLogger } from '../../apps/desktop/main/src/privacy-logger.js';
import { CredentialBroker } from '../../apps/desktop/main/src/credential-broker.js';
import { ChatGptPlanSessions } from '../../apps/desktop/main/src/chatgpt-plan-sessions.js';
import type {
  ChatGptOAuth,
  ChatGptProfile,
} from '../../apps/desktop/main/src/chatgpt-plan-auth.js';
import { summarizeProviderConfig } from '../../packages/core-service/src/provider-connection.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const profile: ChatGptProfile = {
  kind: 'chatgpt-plan-v1',
  clientId: 'oaiapp_fake',
  subject: 'test-user',
  email: 'writer@example.invalid',
  status: 'enabled',
  accessToken: 'fake-access-secret',
  refreshToken: 'fake-refresh-secret',
  idToken: 'fake-id-secret',
  expiresAt: Date.now() + 3600000,
  scopes: ['chatgpt.tokens.use.direct', 'resource.invoke', 'offline_access'],
};
const input = {
  id: 'chatgpt-plan-test',
  name: 'ChatGPT',
  protocol: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  timeoutMs: 30000,
  model: 'unavailable-model',
  options: { chatgptPlan: 'disconnected' },
} as const;

describe('ChatGPT plan provider settings entry point', () => {
  it('connects, discovers, saves securely, prevents mode switching, and signs out', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'wf-plan-ipc-'));
    roots.push(root);
    const broker = new CredentialBroker(
      {
        isEncryptionAvailable: () => true,
        encryptString: (v) => Buffer.from(v),
        decryptString: (v) => v.toString(),
      },
      path.join(root, 'creds.json'),
    );
    let abandonBrowser = false;
    let onBrowserOpened: (() => void) | undefined;
    const oauth = {
      signIn: vi.fn(async (_id: string, _previous?: ChatGptProfile, signal?: AbortSignal) => {
        if (!abandonBrowser) return profile;
        onBrowserOpened?.();
        return new Promise<ChatGptProfile>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('CHATGPT_SIGNIN_CANCELLED')), {
            once: true,
          });
        });
      }),
      signOut: vi.fn(async () => ({
        profile: {
          ...profile,
          status: 'disconnected',
          accessToken: null,
          refreshToken: null,
          idToken: null,
        },
        revoked: true,
      })),
    } as unknown as ChatGptOAuth;
    const manager = new ChatGptPlanSessions(broker, oauth);
    const handlers = new Map<string, (event: IpcMainInvokeEvent, raw: unknown) => unknown>();
    let saved: ProviderConfig | null = null;
    const ops: CoreProviderOperation[] = [];
    let pauseCatalog = false;
    let onCatalogOpened: (() => void) | undefined;
    let finishCatalog: (() => void) | undefined;
    const invokeProviderOperation = vi.fn(
      async (_requestId: string, op: CoreProviderOperation): Promise<CoreProviderResult> => {
        ops.push(op);
        const now = new Date().toISOString();
        switch (op.operation) {
          case PROVIDER_CORE_OPERATIONS.get:
            return { ok: true, operation: op.operation, data: { provider: saved } };
          case PROVIDER_CORE_OPERATIONS.upsert:
            saved = { ...op.config, createdAt: now, updatedAt: now };
            return { ok: true, operation: op.operation, data: summarizeProviderConfig(saved) };
          case PROVIDER_CORE_OPERATIONS.list:
            return {
              ok: true,
              operation: op.operation,
              data: { providers: saved ? [summarizeProviderConfig(saved)] : [] },
            };
          case PROVIDER_CORE_OPERATIONS.listModels:
            if (pauseCatalog) {
              onCatalogOpened?.();
              await new Promise<void>((resolve) => {
                finishCatalog = resolve;
              });
            }
            return {
              ok: true,
              operation: op.operation,
              data: {
                providerId: op.config.id,
                configUpdatedAt: op.config.updatedAt,
                status: 'available',
                models: ['gpt-6.2-sol'],
                complete: true,
                checkedAt: now,
              },
            };
          default:
            throw new Error('unexpected core operation');
        }
      },
    );
    registerProviderIpcHandlers({
      ipcMain: {
        handle: (name: string, handler: (event: IpcMainInvokeEvent, raw: unknown) => unknown) =>
          handlers.set(name, handler),
        removeHandler: vi.fn(),
      } as unknown as IpcMain,
      supervisor: { invokeProviderOperation } as unknown as CoreSupervisor,
      credentialBroker: broker,
      chatgptPlanSessions: manager,
      rendererUrl: 'worldforge://app/index.html',
      logger: { log: vi.fn() } as unknown as PrivacyLogger,
    });
    const event = { senderFrame: { url: 'worldforge://app/index.html' } } as IpcMainInvokeEvent;
    const call = async (channel: string, command: string, payload: unknown) =>
      handlers.get(channel)!(event, {
        protocolVersion: PROTOCOL_VERSION,
        requestId: randomUUID(),
        sentAt: new Date().toISOString(),
        command,
        payload,
      });
    // The cancel command must target only this attempt, bypass the waiting save and leave no profile.
    abandonBrowser = true;
    const opened = new Promise<void>((resolve) => {
      onBrowserOpened = resolve;
    });
    const attemptId = randomUUID();
    const blocked = call(IPC_CHANNELS.providerSave, APP_COMMANDS.providerSave, {
      config: input,
      credential: { action: 'chatgpt_sign_in', attemptId },
    });
    expect(handlers.has('worldforge:provider:cancel-sign-in')).toBe(true);
    await opened;
    expect(
      await call('worldforge:provider:cancel-sign-in', 'ai.provider.cancelSignIn', {
        providerId: input.id,
        attemptId: randomUUID(),
      }),
    ).toMatchObject({ ok: true, data: { cancelled: false } });
    expect(
      await call('worldforge:provider:cancel-sign-in', 'ai.provider.cancelSignIn', {
        providerId: input.id,
        attemptId,
      }),
    ).toMatchObject({ ok: true, data: { cancelled: true } });
    expect(await blocked).toMatchObject({ ok: false, error: { code: 'COMMON_CANCELLED_004' } });
    expect(saved).toBeNull();
    expect(ops.some((op) => op.operation === PROVIDER_CORE_OPERATIONS.upsert)).toBe(false);
    abandonBrowser = false;
    pauseCatalog = true;
    const catalogOpened = new Promise<void>((resolve) => {
      onCatalogOpened = resolve;
    });
    const catalogAttempt = randomUUID();
    const pendingCatalog = call(IPC_CHANNELS.providerSave, APP_COMMANDS.providerSave, {
      config: input,
      credential: { action: 'chatgpt_sign_in', attemptId: catalogAttempt },
    });
    await catalogOpened;
    expect(
      await call(IPC_CHANNELS.providerCancelSignIn, APP_COMMANDS.providerCancelSignIn, {
        providerId: input.id,
        attemptId: catalogAttempt,
      }),
    ).toMatchObject({ ok: true, data: { cancelled: true } });
    const cancelledBeforeCatalog = await Promise.race([
      pendingCatalog,
      new Promise<string>((resolve) => setTimeout(() => resolve('catalog-still-waiting'), 200)),
    ]);
    finishCatalog?.();
    await pendingCatalog;
    expect(cancelledBeforeCatalog).toMatchObject({
      ok: false,
      error: { code: 'COMMON_CANCELLED_004' },
    });
    expect(saved).toBeNull();
    pauseCatalog = false;
    const connected = await call(IPC_CHANNELS.providerSave, APP_COMMANDS.providerSave, {
      config: input,
      credential: { action: 'chatgpt_sign_in' },
    });
    expect(connected).toMatchObject({
      ok: true,
      data: {
        model: 'gpt-6.2-sol',
        credentialConfigured: true,
        options: { chatgptPlan: 'enabled' },
      },
    });
    expect(JSON.stringify(connected)).not.toContain('fake-access-secret');
    expect(JSON.stringify(connected)).not.toContain('fake-refresh-secret');
    expect(
      ops.filter((op) => op.operation === PROVIDER_CORE_OPERATIONS.listModels)[0],
    ).toMatchObject({ credential: 'fake-access-secret' });
    expect(JSON.stringify(ops)).not.toContain('fake-refresh-secret');
    const ref = (saved as ProviderConfig | null)?.credentialRef;
    expect(ref).toBeTruthy();
    expect(await broker.resolveForProvider(input.id, ref!)).toContain('fake-refresh-secret');
    abandonBrowser = true;
    const reopening = new Promise<void>((resolve) => {
      onBrowserOpened = resolve;
    });
    const anotherAttempt = randomUUID();
    const retry = call(IPC_CHANNELS.providerSave, APP_COMMANDS.providerSave, {
      config: { ...input, model: 'gpt-6.2-sol', options: { chatgptPlan: 'enabled' } },
      credential: { action: 'chatgpt_sign_in', attemptId: anotherAttempt },
    });
    await reopening;
    expect(
      await handlers.get(IPC_CHANNELS.providerCancelSignIn)!(
        { senderFrame: { url: 'https://example.invalid' } } as IpcMainInvokeEvent,
        {
          protocolVersion: PROTOCOL_VERSION,
          requestId: randomUUID(),
          sentAt: new Date().toISOString(),
          command: APP_COMMANDS.providerCancelSignIn,
          payload: { providerId: input.id, attemptId: anotherAttempt },
        },
      ),
    ).toMatchObject({ ok: false });
    expect(
      await call(IPC_CHANNELS.providerCancelSignIn, APP_COMMANDS.providerCancelSignIn, {
        providerId: 'different-provider',
        attemptId: anotherAttempt,
      }),
    ).toMatchObject({ ok: true, data: { cancelled: false } });
    expect(
      await call(IPC_CHANNELS.providerCancelSignIn, APP_COMMANDS.providerCancelSignIn, {
        providerId: input.id,
        attemptId: anotherAttempt,
      }),
    ).toMatchObject({ ok: true, data: { cancelled: true } });
    expect(await retry).toMatchObject({ ok: false, error: { code: 'COMMON_CANCELLED_004' } });
    expect(await broker.resolveForProvider(input.id, ref!)).toContain('fake-refresh-secret');
    expect(saved).toMatchObject({ options: { chatgptPlan: 'enabled' } });
    abandonBrowser = false;

    expect(
      await call(IPC_CHANNELS.providerSave, APP_COMMANDS.providerSave, {
        config: { ...input, options: {} },
        credential: { action: 'preserve' },
      }),
    ).toMatchObject({ ok: false });
    expect(
      await call(IPC_CHANNELS.providerRemove, APP_COMMANDS.providerRemove, {
        providerId: input.id,
      }),
    ).toMatchObject({ ok: false });
    const disconnected = await call(IPC_CHANNELS.providerSave, APP_COMMANDS.providerSave, {
      config: { ...input, model: 'gpt-6.2-sol', options: { chatgptPlan: 'enabled' } },
      credential: { action: 'chatgpt_sign_out' },
    });
    expect(disconnected).toMatchObject({
      ok: true,
      data: { credentialConfigured: false, options: { chatgptPlan: 'disconnected' } },
    });
    expect(await broker.resolveForProvider(input.id, ref!)).not.toContain('fake-refresh-secret');
  });
});
