import { randomUUID } from 'node:crypto';
import {
  APP_COMMANDS,
  GENERATION_COMMANDS,
  GENERATION_IPC_CHANNELS,
  IPC_CHANNELS,
  PROVIDER_CORE_OPERATIONS,
  PROTOCOL_VERSION,
  type CoreGenerationOperation,
  type CoreGenerationResult,
  type CoreProviderOperation,
  type CoreProviderResult,
  type ProviderConfig,
  type ProviderSummary,
} from '@worldforge/contracts';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { CoreSupervisor } from '../../apps/desktop/main/src/core-supervisor.js';
import type { CredentialBroker } from '../../apps/desktop/main/src/credential-broker.js';
import { ChatGptPlanSessions } from '../../apps/desktop/main/src/chatgpt-plan-sessions.js';
import type { ChatGptOAuth } from '../../apps/desktop/main/src/chatgpt-plan-auth.js';
import { registerGenerationIpc } from '../../apps/desktop/main/src/generation-ipc.js';
import { registerProviderIpcHandlers } from '../../apps/desktop/main/src/provider-ipc-handlers.js';
import { ProviderOperationCoordinator } from '../../apps/desktop/main/src/provider-operation-coordinator.js';
import type { PrivacyLogger } from '../../apps/desktop/main/src/privacy-logger.js';

const now = '2026-12-30T12:00:00.000Z';
const later = '2026-12-30T12:01:00.000Z';
const projectId = '550e8400-e29b-41d4-a716-446655440001';
const original: ProviderConfig = {
  id: 'writer',
  name: '写作模型',
  protocol: 'openai_compatible',
  baseUrl: 'https://old.example.invalid/v1',
  model: 'writer-model',
  credentialRef: 'cred_550e8400-e29b-41d4-a716-446655440006',
  timeoutMs: 30_000,
  options: {},
  createdAt: now,
  updatedAt: now,
};
const newAddress = 'https://new.example.invalid/v1';
const trusted = { senderFrame: { url: 'file:///trusted/index.html' } } as IpcMainInvokeEvent;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}
function command(command: string, payload: unknown) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId: randomUUID(),
    sentAt: now,
    command,
    payload,
  };
}
type Mode = 'chapter' | 'evaluation';
function start(mode: Mode, revision = now) {
  return mode === 'evaluation'
    ? command(GENERATION_COMMANDS.evaluateModel, {
        action: 'start',
        projectId,
        providerId: original.id,
        expectedModel: original.model,
        expectedProviderUpdatedAt: revision,
        consent: 'six-synthetic-writing-requests',
      })
    : command(GENERATION_COMMANDS.start, {
        projectId,
        chapterId: randomUUID(),
        baseDraftId: randomUUID(),
        baseDraftRevision: 0,
        providerId: original.id,
        intent: {
          runType: 'chapter',
          source: { sourceType: 'direct_chapter_goal', chapterGoal: '推进调查' },
          targetLanguage: 'zh-CN',
          targetCharacters: 3000,
          styleInstructions: [],
        },
      });
}
function harness(
  options: {
    delayCredential?: boolean;
    delaySave?: boolean;
    delayAdmission?: boolean;
    failSave?: boolean;
    sessions?: boolean;
  } = {},
) {
  let config = { ...original };
  let secret = 'old-test-secret';
  let firstResolve = true;
  const credentialEntered = deferred();
  const credentialRelease = deferred();
  const saveEntered = deferred();
  const saveRelease = deferred();
  const admissionEntered = deferred();
  const admissionRelease = deferred();
  const admitted: Array<{ baseUrl: string; credential: string | null }> = [];
  const handlers = new Map<string, (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>>();
  const ipcMain = {
    handle: (
      channel: string,
      handler: (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>,
    ) => handlers.set(channel, handler),
    removeHandler: vi.fn(),
  } as unknown as IpcMain;
  const credentialBroker = {
    resolveForProvider: vi.fn(async () => {
      if (firstResolve && options.delayCredential) {
        firstResolve = false;
        credentialEntered.resolve();
        await credentialRelease.promise;
      }
      return secret;
    }),
    replaceForProvider: vi.fn(async (_id: string, _ref: string, next: string) => {
      secret = next;
    }),
    hasForProvider: vi.fn(async () => true),
  } as unknown as CredentialBroker;
  const supervisor = {
    invokeProviderOperation: vi.fn(
      async (_id: string, op: CoreProviderOperation): Promise<CoreProviderResult> => {
        if (op.operation === PROVIDER_CORE_OPERATIONS.get)
          return { ok: true, operation: op.operation, data: { provider: { ...config } } };
        if (op.operation === PROVIDER_CORE_OPERATIONS.upsert) {
          saveEntered.resolve();
          if (options.delaySave) await saveRelease.promise;
          if (options.failSave)
            return { ok: false, operation: op.operation, errorCode: 'COMMON_INTERNAL_999' };
          config = { ...op.config, createdAt: now, updatedAt: later };
          const { credentialRef: _ref, ...visible } = config;
          const data: ProviderSummary = {
            ...visible,
            credentialConfigured: true,
            endpoint: {
              scope: 'external',
              origin: newAddress,
              secureTransport: true,
              warnings: [],
            },
          };
          return { ok: true, operation: op.operation, data };
        }
        throw new Error('unexpected-provider-operation');
      },
    ),
    invokeGenerationOperation: vi.fn(
      async (_id: string, op: CoreGenerationOperation): Promise<CoreGenerationResult> => {
        if (
          op.operation !== GENERATION_COMMANDS.start &&
          op.operation !== GENERATION_COMMANDS.evaluateModel
        )
          throw new Error('unexpected-generation-operation');
        if (!op.provider) throw new Error('provider-missing');
        admitted.push({ baseUrl: op.provider.baseUrl, credential: op.credential });
        admissionEntered.resolve();
        if (options.delayAdmission) await admissionRelease.promise;
        // Admission failure keeps the harness independent of run persistence; it must release the lock.
        return { ok: false, operation: op.operation, errorCode: 'PROJECT_READ_ONLY_005' };
      },
    ),
  } as unknown as CoreSupervisor;
  const coordinator = new ProviderOperationCoordinator();
  const shared = {
    ipcMain,
    supervisor,
    credentialBroker,
    coordinator,
    ...(options.sessions
      ? { chatgptPlanSessions: new ChatGptPlanSessions(credentialBroker, {} as ChatGptOAuth) }
      : {}),
    rendererUrl: trusted.senderFrame!.url,
    logger: { log: vi.fn(async () => undefined) } as unknown as PrivacyLogger,
  };
  registerProviderIpcHandlers(shared);
  registerGenerationIpc(shared);
  const invoke = (channel: string, raw: unknown) => handlers.get(channel)!(trusted, raw);
  return {
    admitted,
    credentialBroker,
    credentialEntered,
    credentialRelease,
    saveEntered,
    saveRelease,
    admissionEntered,
    admissionRelease,
    secret: () => secret,
    save: () => {
      const {
        credentialRef: _ref,
        createdAt: _created,
        updatedAt: _updated,
        ...editable
      } = original;
      return invoke(
        IPC_CHANNELS.providerSave,
        command(APP_COMMANDS.providerSave, {
          config: { ...editable, baseUrl: newAddress },
          credential: { action: 'replace', credential: 'new-test-secret' },
        }),
      );
    },
    start: (mode: Mode, revision = now) =>
      invoke(
        mode === 'chapter' ? GENERATION_IPC_CHANNELS.start : GENERATION_IPC_CHANNELS.evaluateModel,
        start(mode, revision),
      ),
  };
}

describe('generation and provider mutations share one admission transaction', () => {
  it.each(['chapter', 'evaluation'] as const)(
    '%s cannot pair a new secret with the old address during a delayed read',
    async (mode) => {
      const subject = harness({ delayCredential: true, sessions: true });
      const generating = subject.start(mode);
      await subject.credentialEntered.promise;
      const saving = subject.save();
      await flush();
      const duringRead = subject.secret();
      subject.credentialRelease.resolve();
      await Promise.all([generating, saving]);
      expect(duringRead).toBe('old-test-secret');
      expect(subject.admitted).toEqual([
        { baseUrl: original.baseUrl, credential: 'old-test-secret' },
      ]);
      await subject.start(mode, later);
      expect(subject.admitted[1]).toEqual({ baseUrl: newAddress, credential: 'new-test-secret' });
    },
  );

  it('waits for the configuration commit when a replacement secret is already saved', async () => {
    const subject = harness({ delaySave: true });
    const saving = subject.save();
    await subject.saveEntered.promise;
    expect(subject.secret()).toBe('new-test-secret');
    const generating = subject.start('chapter');
    await flush();
    const beforeCommit = [...subject.admitted];
    subject.saveRelease.resolve();
    await Promise.all([saving, generating]);
    expect(beforeCommit).toEqual([]);
    expect(subject.admitted).toEqual([{ baseUrl: newAddress, credential: 'new-test-secret' }]);
  });

  it('rejects an outdated trial after a queued save without admitting or resolving another secret', async () => {
    const subject = harness({ delaySave: true });
    const saving = subject.save();
    await subject.saveEntered.promise;
    const trial = subject.start('evaluation');
    await flush();
    subject.saveRelease.resolve();
    await saving;
    await expect(trial).resolves.toMatchObject({
      ok: false,
      error: { code: 'COMMON_CONFLICT_003' },
    });
    expect(subject.admitted).toEqual([]);
    expect(subject.credentialBroker.resolveForProvider).toHaveBeenCalledTimes(1);
  });

  it('keeps the snapshot locked through Core admission and releases it on refusal', async () => {
    const subject = harness({ delayAdmission: true });
    const generating = subject.start('chapter');
    await subject.admissionEntered.promise;
    const saving = subject.save();
    await flush();
    const duringAdmission = subject.secret();
    subject.admissionRelease.resolve();
    await expect(generating).resolves.toMatchObject({
      ok: false,
      error: { code: 'PROJECT_READ_ONLY_005' },
    });
    await expect(saving).resolves.toMatchObject({ ok: true });
    expect(duringAdmission).toBe('old-test-secret');
    expect(subject.secret()).toBe('new-test-secret');
  });

  it('waits for failed saves to restore the old secret before admitting a run', async () => {
    const subject = harness({ delaySave: true, failSave: true });
    const saving = subject.save();
    await subject.saveEntered.promise;
    const generating = subject.start('chapter');
    await flush();
    subject.saveRelease.resolve();
    await Promise.all([saving, generating]);
    expect(subject.secret()).toBe('old-test-secret');
    expect(subject.admitted).toEqual([
      { baseUrl: original.baseUrl, credential: 'old-test-secret' },
    ]);
  });
});
