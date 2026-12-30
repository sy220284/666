import { randomUUID } from 'node:crypto';

import {
  IPC_CHANNELS,
  PROVIDER_CORE_OPERATIONS,
  ProviderConfigInputSchema,
  ProviderListCommandSchema,
  ProviderRemoveCommandSchema,
  ProviderSaveCommandSchema,
  ProviderCancelSignInCommandSchema,
  ProviderTestConnectionCommandSchema,
  ProviderListModelsCommandSchema,
  RequestIdSchema,
  type CommandFailure,
  type CommandResult,
  type ErrorCode,
  type ProviderConfig,
  type ProviderSaveInput,
} from '@worldforge/contracts';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';

import type { CoreSupervisor } from './core-supervisor.js';
import type { CredentialBroker } from './credential-broker.js';
import type { PrivacyLogger } from './privacy-logger.js';
import { ProviderOperationCoordinator } from './provider-operation-coordinator.js';
import { ProviderModelCatalogCache } from './provider-model-catalog-cache.js';
import {
  CHATGPT_PLAN_ENDPOINT,
  isChatGptPlan,
  type ChatGptPlanSessions,
} from './chatgpt-plan-sessions.js';

interface ProviderIpcHandlerOptions {
  readonly ipcMain: IpcMain;
  readonly supervisor: CoreSupervisor;
  readonly credentialBroker: CredentialBroker;
  readonly rendererUrl: string;
  readonly logger: PrivacyLogger;
  readonly coordinator?: ProviderOperationCoordinator;
  readonly chatgptPlanSessions?: ChatGptPlanSessions;
}

const PROVIDER_CHANNELS = [
  IPC_CHANNELS.providerList,
  IPC_CHANNELS.providerSave,
  IPC_CHANNELS.providerRemove,
  IPC_CHANNELS.providerTestConnection,
  IPC_CHANNELS.providerListModels,
  IPC_CHANNELS.providerCancelSignIn,
] as const;

function success<T>(requestId: string, data: T): CommandResult<T> {
  return { ok: true, requestId, data };
}

function failure(
  requestId: string,
  code: ErrorCode,
  message: string,
  retryable: boolean,
  userAction?: string,
): CommandFailure {
  return {
    ok: false,
    requestId,
    error: {
      code,
      message,
      retryable,
      ...(userAction ? { userAction } : {}),
    },
  };
}

function requestIdFrom(raw: unknown): string {
  if (raw && typeof raw === 'object' && 'requestId' in raw) {
    const parsed = RequestIdSchema.safeParse(raw.requestId);
    if (parsed.success) return parsed.data;
  }
  return randomUUID();
}

function providerFailure(requestId: string, code: ErrorCode): CommandFailure {
  const semantics: Readonly<
    Record<string, { message: string; retryable: boolean; userAction?: string }>
  > = {
    AI_PROVIDER_NOT_CONFIGURED_001: {
      message: '未找到Provider配置。',
      retryable: false,
      userAction: '刷新Provider列表或重新保存配置。',
    },
    AI_CREDENTIAL_MISSING_002: {
      message: 'Provider凭据缺失、归属不匹配或安全存储不可用。',
      retryable: false,
      userAction: '重新保存凭据；本地无密钥服务可清除凭据后重试。',
    },
    AI_CONNECTION_FAILED_003: {
      message: '无法连接Provider。',
      retryable: true,
      userAction: '检查服务是否运行、地址、端口和网络连接。',
    },
    AI_AUTH_FAILED_004: {
      message: 'Provider认证失败。',
      retryable: false,
      userAction: '检查API密钥或本地服务认证设置。',
    },
    AI_RATE_LIMITED_005: {
      message: 'Provider当前限流。',
      retryable: true,
      userAction: '稍后重试或检查Provider配额。',
    },
    AI_REQUEST_TIMEOUT_006: {
      message: 'Provider连接测试超时。',
      retryable: true,
      userAction: '检查服务负载或适当增加超时时间。',
    },
    AI_STREAM_INTERRUPTED_009: {
      message: 'Provider流式响应中断。',
      retryable: true,
      userAction: '检查网络稳定性与Provider流式兼容性。',
    },
    AI_MODEL_UNSUPPORTED_010: {
      message: 'Provider未提供配置的模型或适配器。',
      retryable: false,
      userAction: '检查模型ID；Custom协议必须使用仓库已批准适配器。',
    },
    AI_ENDPOINT_UNSAFE_013: {
      message: 'Provider地址未通过安全检查。',
      retryable: false,
      userAction: '使用回环/受信局域网地址，或使用HTTPS外部端点。',
    },
  };
  const resolved = semantics[code] ?? {
    message: 'Provider操作未完成。',
    retryable: code === 'COMMON_INTERNAL_999' || code === 'COMMON_TIMEOUT_005',
  };
  return failure(requestId, code, resolved.message, resolved.retryable, resolved.userAction);
}

function supportsProviderOwnership(broker: CredentialBroker): boolean {
  const candidate = broker as CredentialBroker & {
    hasForProvider?: unknown;
    removeForProvider?: unknown;
    resolveForProvider?: unknown;
  };
  return (
    typeof candidate.hasForProvider === 'function' &&
    typeof candidate.removeForProvider === 'function' &&
    typeof candidate.resolveForProvider === 'function'
  );
}

function supportsAtomicCredentialReplacement(broker: CredentialBroker): boolean {
  return (
    typeof (broker as CredentialBroker & { replaceForProvider?: unknown }).replaceForProvider ===
    'function'
  );
}

/** Compatibility is limited to legacy test doubles; the concrete broker always uses owner checks. */
async function hasCredentialForProvider(
  broker: CredentialBroker,
  providerId: string,
  credentialRef: string,
): Promise<boolean> {
  const candidate = broker as CredentialBroker & {
    hasForProvider?: (owner: string, reference: string) => Promise<boolean>;
    has?: (reference: string) => Promise<boolean>;
  };
  if (candidate.hasForProvider) {
    return candidate.hasForProvider.call(broker, providerId, credentialRef);
  }
  return candidate.has ? candidate.has.call(broker, credentialRef) : true;
}

async function removeCredentialForProvider(
  broker: CredentialBroker,
  providerId: string,
  credentialRef: string,
): Promise<boolean> {
  const owned = (
    broker as CredentialBroker & {
      removeForProvider?: (owner: string, reference: string) => Promise<boolean>;
    }
  ).removeForProvider;
  return owned ? owned.call(broker, providerId, credentialRef) : broker.remove(credentialRef);
}

async function replaceCredentialForProvider(
  broker: CredentialBroker,
  providerId: string,
  credentialRef: string,
  credential: string,
): Promise<void> {
  const owned = (
    broker as CredentialBroker & {
      replaceForProvider?: (owner: string, reference: string, replacement: string) => Promise<void>;
    }
  ).replaceForProvider;
  if (!owned) throw new Error('CREDENTIAL_REPLACE_UNAVAILABLE');
  await owned.call(broker, providerId, credentialRef, credential);
}

async function resolveCredentialForProvider(
  broker: CredentialBroker,
  providerId: string,
  credentialRef: string,
): Promise<string | null> {
  const owned = (
    broker as CredentialBroker & {
      resolveForProvider?: (owner: string, reference: string) => Promise<string | null>;
    }
  ).resolveForProvider;
  return owned ? owned.call(broker, providerId, credentialRef) : broker.resolve(credentialRef);
}

function normalizedProviderAddress(value: string): string {
  const url = new URL(value);
  url.search = '';
  url.hash = '';
  return url.href.replace(/\/+$/u, '');
}

function providerConfigInput(config: ProviderConfig) {
  return ProviderConfigInputSchema.parse({
    id: config.id,
    name: config.name,
    protocol: config.protocol,
    baseUrl: config.baseUrl,
    model: config.model,
    credentialRef: config.credentialRef,
    timeoutMs: config.timeoutMs,
    options: config.options,
  });
}

async function restoreProviderConfig(
  options: ProviderIpcHandlerOptions,
  config: ProviderConfig,
): Promise<boolean> {
  const restored = await options.supervisor.invokeProviderOperation(randomUUID(), {
    operation: PROVIDER_CORE_OPERATIONS.upsert,
    config: providerConfigInput(config),
  });
  if (restored.ok && restored.operation === PROVIDER_CORE_OPERATIONS.upsert) return true;
  await options.logger.log('error', 'provider.config.rollback.failed', {
    providerId: config.id,
    errorCode: restored.ok ? 'COMMON_INTERNAL_999' : restored.errorCode,
  });
  return false;
}

interface SignInAttempt {
  readonly providerId: string;
  readonly controller: AbortController;
  committing: boolean;
}

/** Discard a late read-only model directory response when its sign-in was cancelled. */
async function waitForSignInRead<T>(read: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return read;
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new Error('CHATGPT_SIGNIN_CANCELLED'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([read, cancelled]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

async function changeChatGptPlan(
  options: ProviderIpcHandlerOptions,
  requestId: string,
  input: ProviderSaveInput,
  existing: ProviderConfig | null,
  attempt?: SignInAttempt,
): Promise<unknown> {
  const config = input.config;
  const manager = options.chatgptPlanSessions;
  const invalid = () =>
    failure(requestId, 'COMMON_INVALID_INPUT_001', '请使用独立的 ChatGPT 套餐连接。', false);
  if (
    !manager ||
    config.protocol !== 'openai_compatible' ||
    config.baseUrl !== CHATGPT_PLAN_ENDPOINT ||
    !config.options.chatgptPlan ||
    (existing && !isChatGptPlan(existing))
  )
    return invalid();
  const previousRef = existing?.credentialRef ?? null;
  if (input.credential.action === 'chatgpt_sign_out') {
    if (!previousRef || !existing) return invalid();
    try {
      const outcome = await manager.signOutLocked(config.id, previousRef);
      const saved = await options.supervisor.invokeProviderOperation(requestId, {
        operation: PROVIDER_CORE_OPERATIONS.upsert,
        config: {
          ...config,
          credentialRef: previousRef,
          options: { ...config.options, chatgptPlan: 'disconnected' },
        },
      });
      if (!saved.ok || saved.operation !== PROVIDER_CORE_OPERATIONS.upsert)
        return providerFailure(requestId, saved.ok ? 'COMMON_INTERNAL_999' : saved.errorCode);
      return success(requestId, {
        ...saved.data,
        endpoint: {
          ...saved.data.endpoint,
          warnings: [
            ...saved.data.endpoint.warnings,
            ...(outcome.revoked ? [] : ['本机已退出；远端撤销未确认，请到 ChatGPT 设置解除连接。']),
          ],
        },
      });
    } catch {
      return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
    }
  }
  if (input.credential.action !== 'chatgpt_sign_in') return invalid();
  let createdRef: string | null = null;
  let previousValue: string | null = null;
  try {
    const profile = await manager.signInLocked(config.id, previousRef, attempt?.controller.signal);
    attempt?.controller.signal.throwIfAborted();
    const now = new Date().toISOString();
    let model = existing ? config.model : 'chatgpt-model-pending';
    const catalogWarnings: string[] = [];
    if (profile.status === 'enabled') {
      const catalog = await waitForSignInRead(
        options.supervisor.invokeProviderOperation(randomUUID(), {
          operation: PROVIDER_CORE_OPERATIONS.listModels,
          config: {
            ...config,
            credentialRef: previousRef,
            options: { ...config.options, chatgptPlan: 'enabled' },
            createdAt: now,
            updatedAt: now,
          },
          credential: profile.accessToken,
        }),
        attempt?.controller.signal,
      );
      if (
        catalog.ok &&
        catalog.operation === PROVIDER_CORE_OPERATIONS.listModels &&
        catalog.data.models.length
      ) {
        if (!existing)
          model = catalog.data.models.includes(config.model)
            ? config.model
            : catalog.data.models[0]!;
        else if (!catalog.data.models.includes(model))
          catalogWarnings.push('原模型不在当前账号列表，请重新选择模型。');
      } else {
        // A temporary directory failure does not discard a successful grant.
        catalogWarnings.push('模型列表暂不可用，请刷新并选择账号模型。');
      }
    }
    attempt?.controller.signal.throwIfAborted();
    if (attempt) attempt.committing = true;
    const encoded = JSON.stringify(profile);
    let credentialRef = previousRef;
    if (previousRef) {
      previousValue = await options.credentialBroker.resolveForProvider(config.id, previousRef);
      if (!previousValue) return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
      await options.credentialBroker.replaceForProvider(config.id, previousRef, encoded);
    } else {
      createdRef = await options.credentialBroker.store(config.id, encoded);
      credentialRef = createdRef;
    }
    const saved = await options.supervisor.invokeProviderOperation(requestId, {
      operation: PROVIDER_CORE_OPERATIONS.upsert,
      config: {
        ...config,
        name:
          existing?.name ??
          (profile.email ? `${config.name} · ${profile.email}`.slice(0, 240) : config.name),
        model,
        credentialRef,
        options: { ...config.options, chatgptPlan: profile.status },
      },
    });
    if (saved.ok && saved.operation === PROVIDER_CORE_OPERATIONS.upsert)
      return success(requestId, {
        ...saved.data,
        endpoint: {
          ...saved.data.endpoint,
          warnings: [...saved.data.endpoint.warnings, ...catalogWarnings],
        },
      });
    if (previousRef && previousValue)
      await options.credentialBroker.replaceForProvider(config.id, previousRef, previousValue);
    if (createdRef) await options.credentialBroker.removeForProvider(config.id, createdRef);
    return providerFailure(requestId, saved.ok ? 'COMMON_INTERNAL_999' : saved.errorCode);
  } catch {
    // Do not return remote diagnostics containing credentials or browser URLs.
    if (attempt?.controller.signal.aborted && !attempt.committing)
      return failure(requestId, 'COMMON_CANCELLED_004', '已取消 ChatGPT 登录。', false);
    if (createdRef)
      await options.credentialBroker.removeForProvider(config.id, createdRef).catch(() => false);
    if (previousRef && previousValue)
      await options.credentialBroker
        .replaceForProvider(config.id, previousRef, previousValue)
        .catch(() => undefined);
    return failure(
      requestId,
      'AI_AUTH_FAILED_004',
      'ChatGPT 登录未完成，请确认浏览器授权或重新登录。',
      false,
    );
  }
}

export function registerProviderIpcHandlers(options: ProviderIpcHandlerOptions): () => void {
  const coordinator = options.coordinator ?? new ProviderOperationCoordinator();
  const modelCatalogCache = new ProviderModelCatalogCache();
  const signInAttempts = new Map<string, SignInAttempt>();
  const rejectUntrusted = (event: IpcMainInvokeEvent, raw: unknown): CommandFailure | null => {
    if (event.senderFrame?.url === options.rendererUrl) return null;
    return failure(
      requestIdFrom(raw),
      'COMMON_INVALID_INPUT_001',
      'The request origin is not trusted.',
      false,
    );
  };
  const invalidRequest = (raw: unknown): CommandFailure =>
    failure(requestIdFrom(raw), 'COMMON_INVALID_INPUT_001', 'The request was invalid.', false);

  options.ipcMain.handle(IPC_CHANNELS.providerList, async (event, raw) => {
    const rejected = rejectUntrusted(event, raw);
    if (rejected) return rejected;
    const parsed = ProviderListCommandSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest(raw);
    const result = await options.supervisor.invokeProviderOperation(parsed.data.requestId, {
      operation: PROVIDER_CORE_OPERATIONS.list,
    });
    if (!result.ok) return providerFailure(parsed.data.requestId, result.errorCode);
    if (result.operation !== PROVIDER_CORE_OPERATIONS.list)
      return providerFailure(parsed.data.requestId, 'COMMON_INTERNAL_999');
    const manager = options.chatgptPlanSessions;
    if (!manager) return success(parsed.data.requestId, result.data);
    const providers = await Promise.all(
      result.data.providers.map(async (provider) => {
        if (provider.protocol !== 'openai_compatible' || !provider.options.chatgptPlan)
          return provider;
        let state: 'enabled' | 'disconnected' | 'consent_required' = 'disconnected';
        try {
          const saved = await options.supervisor.invokeProviderOperation(randomUUID(), {
            operation: PROVIDER_CORE_OPERATIONS.get,
            providerId: provider.id,
          });
          if (
            saved.ok &&
            saved.operation === PROVIDER_CORE_OPERATIONS.get &&
            saved.data.provider?.credentialRef
          )
            state = await manager.status(provider.id, saved.data.provider.credentialRef);
        } catch {
          /* Unreadable protected storage is not a connected account. */
        }
        return {
          ...provider,
          credentialConfigured: state === 'enabled',
          options: { ...provider.options, chatgptPlan: state },
        };
      }),
    );
    return success(parsed.data.requestId, { providers });
  });

  options.ipcMain.handle(IPC_CHANNELS.providerCancelSignIn, async (event, raw) => {
    const rejected = rejectUntrusted(event, raw);
    if (rejected) return rejected;
    const parsed = ProviderCancelSignInCommandSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest(raw);
    const { providerId, attemptId } = parsed.data.payload;
    const attempt = signInAttempts.get(attemptId);
    if (!attempt || attempt.providerId !== providerId || attempt.committing)
      return success(parsed.data.requestId, { cancelled: false });
    attempt.controller.abort();
    return success(parsed.data.requestId, { cancelled: true });
  });

  options.ipcMain.handle(IPC_CHANNELS.providerSave, async (event, raw) => {
    const rejected = rejectUntrusted(event, raw);
    if (rejected) return rejected;
    const parsed = ProviderSaveCommandSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest(raw);
    const requestId = parsed.data.requestId;
    const providerId = parsed.data.payload.config.id;
    const credential = parsed.data.payload.credential;
    const attemptId =
      credential.action === 'chatgpt_sign_in' ? (credential.attemptId ?? requestId) : null;
    const attempt = attemptId
      ? { providerId, controller: new AbortController(), committing: false }
      : undefined;
    if (attemptId && attempt) {
      if (signInAttempts.has(attemptId))
        return failure(requestId, 'COMMON_CONFLICT_003', '登录已在进行。', false);
      signInAttempts.set(attemptId, attempt);
    }
    const mutation = coordinator.runMutation(providerId, requestId, 'save', async () => {
      const existingResult = await options.supervisor.invokeProviderOperation(requestId, {
        operation: PROVIDER_CORE_OPERATIONS.get,
        providerId,
      });
      if (!existingResult.ok) return providerFailure(requestId, existingResult.errorCode);
      if (existingResult.operation !== PROVIDER_CORE_OPERATIONS.get) {
        return providerFailure(requestId, 'COMMON_INTERNAL_999');
      }
      if (attempt?.controller.signal.aborted)
        return failure(requestId, 'COMMON_CANCELLED_004', '已取消 ChatGPT 登录。', false);
      const existing = existingResult.data.provider;
      const action = parsed.data.payload.credential.action;
      const next = parsed.data.payload.config;
      if (action === 'chatgpt_sign_in' || action === 'chatgpt_sign_out') {
        modelCatalogCache.invalidate(providerId);
        return options.chatgptPlanSessions
          ? options.chatgptPlanSessions.runExclusive(providerId, () =>
              changeChatGptPlan(options, requestId, parsed.data.payload, existing, attempt),
            )
          : failure(requestId, 'AI_CREDENTIAL_MISSING_002', 'ChatGPT 登录服务不可用。', false);
      }
      if (isChatGptPlan(next) || (existing && isChatGptPlan(existing))) {
        if (
          !existing ||
          !isChatGptPlan(existing) ||
          !isChatGptPlan(next) ||
          action !== 'preserve' ||
          next.baseUrl !== CHATGPT_PLAN_ENDPOINT ||
          existing.protocol !== 'openai_compatible' ||
          next.protocol !== 'openai_compatible' ||
          next.options.chatgptPlan !== existing.options.chatgptPlan
        ) {
          return failure(
            requestId,
            'COMMON_INVALID_INPUT_001',
            'ChatGPT 套餐连接不能更换计费方式或地址。',
            false,
          );
        }
      }
      // A preserved credential belongs to the saved endpoint as well as the
      // provider ID. A new address or protocol requires a fresh author choice.
      if (
        existing?.credentialRef &&
        parsed.data.payload.credential.action === 'preserve' &&
        (existing.protocol !== parsed.data.payload.config.protocol ||
          normalizedProviderAddress(existing.baseUrl) !==
            normalizedProviderAddress(parsed.data.payload.config.baseUrl))
      ) {
        return failure(
          requestId,
          'AI_CREDENTIAL_MISSING_002',
          '服务地址或接口已更换，请重新填写密钥或清除旧密钥。',
          false,
        );
      }
      modelCatalogCache.invalidate(providerId);
      if (parsed.data.payload.credential.action === 'preserve' && existing?.credentialRef) {
        try {
          if (
            !(await hasCredentialForProvider(
              options.credentialBroker,
              providerId,
              existing.credentialRef,
            ))
          ) {
            return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
          }
        } catch {
          return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
        }
      }

      let credentialRef = existing?.credentialRef ?? null;
      let createdCredentialRef: string | null = null;
      let replacedCredential: string | null = null;
      try {
        if (parsed.data.payload.credential.action === 'replace') {
          if (
            existing?.credentialRef &&
            supportsAtomicCredentialReplacement(options.credentialBroker)
          ) {
            replacedCredential = await resolveCredentialForProvider(
              options.credentialBroker,
              providerId,
              existing.credentialRef,
            );
            if (!replacedCredential) {
              return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
            }
            await replaceCredentialForProvider(
              options.credentialBroker,
              providerId,
              existing.credentialRef,
              parsed.data.payload.credential.credential,
            );
          } else {
            createdCredentialRef = await options.credentialBroker.store(
              providerId,
              parsed.data.payload.credential.credential,
            );
            credentialRef = createdCredentialRef;
          }
        } else if (parsed.data.payload.credential.action === 'remove') {
          credentialRef = null;
        }
      } catch {
        return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
      }

      const saved = await options.supervisor.invokeProviderOperation(requestId, {
        operation: PROVIDER_CORE_OPERATIONS.upsert,
        config: { ...parsed.data.payload.config, credentialRef },
      });
      if (!saved.ok || saved.operation !== PROVIDER_CORE_OPERATIONS.upsert) {
        if (existing?.credentialRef && replacedCredential) {
          try {
            await replaceCredentialForProvider(
              options.credentialBroker,
              providerId,
              existing.credentialRef,
              replacedCredential,
            );
          } catch {
            await options.logger.log('error', 'credential.rollback.failed', {
              providerId,
              errorCode: 'AI_CREDENTIAL_MISSING_002',
            });
          }
        }
        if (createdCredentialRef) {
          try {
            await removeCredentialForProvider(
              options.credentialBroker,
              providerId,
              createdCredentialRef,
            );
          } catch {
            await options.logger.log('warn', 'credential.rollback.failed', {
              providerId,
              errorCode: 'AI_CREDENTIAL_MISSING_002',
            });
          }
        }
        return providerFailure(requestId, saved.ok ? 'COMMON_INTERNAL_999' : saved.errorCode);
      }

      if (parsed.data.payload.credential.action === 'remove' && existing?.credentialRef) {
        try {
          const removed = await removeCredentialForProvider(
            options.credentialBroker,
            providerId,
            existing.credentialRef,
          );
          if (!removed) throw new Error('CREDENTIAL_NOT_FOUND');
        } catch {
          if (!supportsProviderOwnership(options.credentialBroker)) {
            await options.logger.log('warn', 'credential.cleanup.failed', {
              providerId,
              errorCode: 'AI_CREDENTIAL_MISSING_002',
            });
            return success(requestId, saved.data);
          }
          const restored = await restoreProviderConfig(options, existing);
          await options.logger.log('error', 'credential.cleanup.failed', {
            providerId,
            errorCode: 'AI_CREDENTIAL_MISSING_002',
          });
          return providerFailure(
            requestId,
            restored ? 'AI_CREDENTIAL_MISSING_002' : 'COMMON_INTERNAL_999',
          );
        }
      }
      return success(requestId, saved.data);
    });
    return mutation.finally(() => {
      if (attemptId && signInAttempts.get(attemptId) === attempt) signInAttempts.delete(attemptId);
    });
  });

  options.ipcMain.handle(IPC_CHANNELS.providerRemove, async (event, raw) => {
    const rejected = rejectUntrusted(event, raw);
    if (rejected) return rejected;
    const parsed = ProviderRemoveCommandSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest(raw);
    const requestId = parsed.data.requestId;
    const providerId = parsed.data.payload.providerId;
    return coordinator.runMutation(providerId, requestId, 'remove', async () => {
      const existingResult = await options.supervisor.invokeProviderOperation(requestId, {
        operation: PROVIDER_CORE_OPERATIONS.get,
        providerId,
      });
      if (!existingResult.ok) return providerFailure(requestId, existingResult.errorCode);
      if (existingResult.operation !== PROVIDER_CORE_OPERATIONS.get) {
        return providerFailure(requestId, 'COMMON_INTERNAL_999');
      }
      const existing = existingResult.data.provider;
      if (existing && isChatGptPlan(existing) && existing.credentialRef) {
        try {
          if (
            (await options.chatgptPlanSessions?.status(providerId, existing.credentialRef)) !==
            'disconnected'
          )
            return failure(
              requestId,
              'COMMON_INVALID_INPUT_001',
              '请先退出 ChatGPT 账号再删除连接。',
              false,
            );
        } catch {
          return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
        }
      }
      modelCatalogCache.invalidate(providerId);
      if (existing?.credentialRef) {
        try {
          if (
            !(await hasCredentialForProvider(
              options.credentialBroker,
              providerId,
              existing.credentialRef,
            ))
          ) {
            return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
          }
        } catch {
          return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
        }
      }
      const removed = await options.supervisor.invokeProviderOperation(requestId, {
        operation: PROVIDER_CORE_OPERATIONS.remove,
        providerId,
      });
      if (!removed.ok) return providerFailure(requestId, removed.errorCode);
      if (removed.operation !== PROVIDER_CORE_OPERATIONS.remove) {
        return providerFailure(requestId, 'COMMON_INTERNAL_999');
      }
      if (removed.data.removed && existing?.credentialRef) {
        try {
          const credentialRemoved = await removeCredentialForProvider(
            options.credentialBroker,
            providerId,
            existing.credentialRef,
          );
          if (!credentialRemoved) throw new Error('CREDENTIAL_NOT_FOUND');
        } catch {
          if (!supportsProviderOwnership(options.credentialBroker)) {
            await options.logger.log('warn', 'credential.cleanup.failed', {
              providerId,
              errorCode: 'AI_CREDENTIAL_MISSING_002',
            });
            return success(requestId, removed.data);
          }
          const restored = await restoreProviderConfig(options, existing);
          await options.logger.log('error', 'credential.cleanup.failed', {
            providerId,
            errorCode: 'AI_CREDENTIAL_MISSING_002',
          });
          return providerFailure(
            requestId,
            restored ? 'AI_CREDENTIAL_MISSING_002' : 'COMMON_INTERNAL_999',
          );
        }
      }
      return success(requestId, removed.data);
    });
  });

  // Both read operations resolve the saved configuration and its credential
  // inside the same per-provider serialization boundary. Renderer supplies an
  // ID only; it cannot select an address or credential for a read request.
  const withSavedProvider = async (
    requestId: string,
    providerId: string,
    operation: (config: ProviderConfig, credential: string | null) => Promise<unknown>,
  ) =>
    coordinator.runExclusive(providerId, async () => {
      const existingResult = await options.supervisor.invokeProviderOperation(requestId, {
        operation: PROVIDER_CORE_OPERATIONS.get,
        providerId,
      });
      if (!existingResult.ok) return providerFailure(requestId, existingResult.errorCode);
      if (existingResult.operation !== PROVIDER_CORE_OPERATIONS.get) {
        return providerFailure(requestId, 'COMMON_INTERNAL_999');
      }
      const config = existingResult.data.provider;
      if (!config) return providerFailure(requestId, 'AI_PROVIDER_NOT_CONFIGURED_001');
      let credential: string | null = null;
      if (config.credentialRef) {
        try {
          credential = options.chatgptPlanSessions
            ? await options.chatgptPlanSessions.resolve(config)
            : isChatGptPlan(config)
              ? null
              : await resolveCredentialForProvider(
                  options.credentialBroker,
                  providerId,
                  config.credentialRef,
                );
        } catch {
          return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
        }
        if (!credential) return providerFailure(requestId, 'AI_CREDENTIAL_MISSING_002');
      }
      return operation(config, credential);
    });

  options.ipcMain.handle(IPC_CHANNELS.providerTestConnection, async (event, raw) => {
    const rejected = rejectUntrusted(event, raw);
    if (rejected) return rejected;
    const parsed = ProviderTestConnectionCommandSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest(raw);
    const requestId = parsed.data.requestId;
    return withSavedProvider(
      requestId,
      parsed.data.payload.providerId,
      async (config, credential) => {
        const result = await options.supervisor.invokeProviderOperation(requestId, {
          operation: PROVIDER_CORE_OPERATIONS.testConnection,
          config,
          credential,
        });
        if (!result.ok) return providerFailure(requestId, result.errorCode);
        if (result.operation !== PROVIDER_CORE_OPERATIONS.testConnection) {
          return providerFailure(requestId, 'COMMON_INTERNAL_999');
        }
        return success(requestId, result.data);
      },
    );
  });

  options.ipcMain.handle(IPC_CHANNELS.providerListModels, async (event, raw) => {
    const rejected = rejectUntrusted(event, raw);
    if (rejected) return rejected;
    const parsed = ProviderListModelsCommandSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest(raw);
    const requestId = parsed.data.requestId;
    return withSavedProvider(
      requestId,
      parsed.data.payload.providerId,
      async (config, credential) => {
        const cached = modelCatalogCache.get(config, parsed.data.payload.force);
        const result =
          cached ??
          (await options.supervisor.invokeProviderOperation(requestId, {
            operation: PROVIDER_CORE_OPERATIONS.listModels,
            config,
            credential,
          }));
        if (result.operation !== PROVIDER_CORE_OPERATIONS.listModels) {
          return providerFailure(requestId, 'COMMON_INTERNAL_999');
        }
        if (
          result.ok &&
          (result.data.providerId !== config.id || result.data.configUpdatedAt !== config.updatedAt)
        ) {
          return providerFailure(requestId, 'COMMON_CONFLICT_003');
        }
        if (!cached) modelCatalogCache.store(config, result);
        if (!result.ok) return providerFailure(requestId, result.errorCode);
        return success(requestId, result.data);
      },
    );
  });

  return () => {
    for (const attempt of signInAttempts.values())
      if (!attempt.committing) attempt.controller.abort();
    signInAttempts.clear();
    for (const channel of PROVIDER_CHANNELS) options.ipcMain.removeHandler(channel);
  };
}
