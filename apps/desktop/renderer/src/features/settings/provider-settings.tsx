import { ModelEvaluationPanel } from './model-evaluation-panel.js';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import type {
  ProviderConnectionTestResult,
  ProviderEditableConfig,
  ProviderSummary,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { authorConfirm } from '../../runtime/author-dialog.js';
import { RendererCommandCoordinator } from '../../runtime/command-coordinator.js';
import {
  confirmRegisteredUnsavedChanges,
  useUnsavedChangesGuard,
} from '../../runtime/unsaved-changes.js';
import {
  providerScopeLabel,
  refreshProviderSettings,
  runProviderSettingsCommand,
} from '../provider/provider-settings-controller.js';
import {
  applyProviderPreset,
  DEFAULT_PROVIDER_PRESET,
  mergeModelOptions,
  presetForAddress,
  uniqueProviderId,
  changeProviderModel,
  editableProviderConfig,
  PROVIDER_PRESETS,
  providerPreset,
  providerProtocolLabel,
  type ProviderPresetId,
} from './provider-presets.js';
import { useProviderModelCatalog } from './use-provider-model-catalog.js';

export interface ProviderSettingsProps {
  readonly projectId?: string | null;
  readonly bridge: RendererBridgeAdapter;
  readonly onProvidersChanged: (providers: readonly ProviderSummary[]) => void;
  readonly onProviderConnectionVerified: (result: ProviderConnectionTestResult) => void;
  readonly onProviderInvalidated: (providerId: string) => void;
}

const EMPTY_CONFIG = applyProviderPreset(DEFAULT_PROVIDER_PRESET);

export function ProviderSettings({
  projectId = null,
  bridge,
  onProvidersChanged,
  onProviderConnectionVerified,
  onProviderInvalidated,
}: ProviderSettingsProps) {
  const [providers, setProviders] = useState<readonly ProviderSummary[]>([]);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [draft, setDraft] = useState<ProviderEditableConfig>(EMPTY_CONFIG);
  const [activePreset, setActivePreset] = useState<ProviderPresetId | null>(
    DEFAULT_PROVIDER_PRESET,
  );
  const [credential, setCredential] = useState('');
  const [removeCredential, setRemoveCredential] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState('正在读取本机智能连接…');
  const [deleteArmed, setDeleteArmed] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ProviderConnectionTestResult | null>(null);
  const { dirty, markDirty, clearDirty, confirmDiscard } = useUnsavedChangesGuard('智能连接设置');
  const commandCoordinator = useRef(new RendererCommandCoordinator()).current;
  const loaded = useRef(false);
  const pendingChatGptId = useRef<string | null>(null);
  const [activeSignIn, setActiveSignIn] = useState<{
    providerId: string;
    attemptId: string;
  } | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const signInRef = useRef<typeof activeSignIn>(null);
  useEffect(
    () => () => {
      const attempt = signInRef.current;
      if (attempt)
        void bridge.providers
          .cancelSignIn(attempt.providerId, attempt.attemptId)
          .catch(() => undefined);
    },
    [bridge],
  );
  const [editingSaved, setEditingSaved] = useState(false);
  const savedProvider = editingSaved
    ? (providers.find(
        (provider) =>
          provider.id === draft.id &&
          provider.baseUrl === draft.baseUrl &&
          provider.protocol === draft.protocol,
      ) ?? null)
    : null;
  const catalog = useProviderModelCatalog(
    bridge,
    credential || removeCredential ? null : savedProvider,
  );
  const planDraft = draft.protocol === 'openai_compatible' && Boolean(draft.options.chatgptPlan);
  const matchingPreset = planDraft ? undefined : presetForAddress(draft);
  const modelChoices = mergeModelOptions(
    matchingPreset?.models ?? [],
    catalog.result?.models ?? [],
  ).map((model) => ({ ...model, label: catalog.result?.displayNames?.[model.id] ?? model.label }));
  const recommendedModel = matchingPreset?.models.find((model) => model.id === draft.model);

  const refreshInput = useMemo(
    () => ({
      bridge,
      setProviders: (next: readonly ProviderSummary[]) => {
        setProviders(next);
        setProvidersLoaded(true);
        if (!loaded.current) {
          loaded.current = true;
          const first = next.find((provider) => provider.protocol !== 'custom');
          if (first) {
            setDraft(editableProviderConfig(first));
            setEditingSaved(true);
            setActivePreset(presetForAddress(first)?.id ?? null);
          }
        }
      },
      onProvidersChanged,
      setMessage,
    }),
    [bridge, onProvidersChanged],
  );

  useEffect(() => {
    void runProviderSettingsCommand({
      coordinator: commandCoordinator,
      pendingKey: 'load',
      setPending,
      setMessage,
      operation: (scope) => refreshProviderSettings(refreshInput, scope),
    });
    return () => {
      commandCoordinator.invalidateAll();
    };
  }, [commandCoordinator, refreshInput]);

  const applyPreset = (presetId: ProviderPresetId): void => {
    const config = applyProviderPreset(presetId);
    setDraft({ ...config, id: uniqueProviderId(config.id, providers) });
    setEditingSaved(false);
    setActivePreset(presetId);
    setCredential('');
    setRemoveCredential(false);
    setDeleteArmed(null);
    setTestResult(null);
    setMessage(`${providerPreset(presetId).label}预设已填入，请确认模型名称后保存。`);
  };

  const choosePreset = async (presetId: ProviderPresetId): Promise<void> => {
    if (dirty && !(await confirmDiscard('切换智能连接预设'))) return;
    applyPreset(presetId);
    markDirty();
  };

  const edit = async (provider: ProviderSummary): Promise<void> => {
    if (dirty && !(await confirmDiscard('编辑其他智能连接'))) return;
    setDraft(editableProviderConfig(provider));
    setActivePreset(presetForAddress(provider)?.id ?? null);
    setEditingSaved(true);
    setCredential('');
    setRemoveCredential(false);
    setTestResult(null);
    setMessage(`正在编辑“${provider.name}”；密钥不会回显。`);
  };

  const reset = async (): Promise<void> => {
    if (dirty && !(await confirmDiscard('新建连接'))) return;
    applyPreset(DEFAULT_PROVIDER_PRESET);
    markDirty();
  };

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await runProviderSettingsCommand({
      coordinator: commandCoordinator,
      pendingKey: 'save',
      setPending,
      setMessage,
      operation: async (scope) => {
        setTestResult(null);
        const outcome = await bridge.providers.save({
          config: draft,
          credential: credential
            ? { action: 'replace', credential }
            : removeCredential
              ? { action: 'remove' }
              : { action: 'preserve' },
        });
        if (!scope.isCurrent()) return;
        setCredential('');
        setRemoveCredential(false);
        if (outcome.state === 'success') {
          clearDirty();
          onProviderInvalidated(outcome.data.id);
          setDraft(editableProviderConfig(outcome.data));
          setEditingSaved(true);
          setActivePreset(presetForAddress(outcome.data)?.id ?? null);
          await refreshProviderSettings(refreshInput, scope);
          if (scope.isCurrent())
            setMessage(`已保存“${outcome.data.name}”。实际密钥仅保存在系统安全存储。`);
        } else if (outcome.state === 'failure') {
          setMessage(authorErrorSummary(outcome.error));
        }
      },
    });
  };

  const chatgptAccount = async (provider?: ProviderSummary, signOut = false): Promise<void> => {
    if (dirty && !(await confirmDiscard(signOut ? '退出 ChatGPT' : '连接 ChatGPT'))) return;
    if (!provider && pendingChatGptId.current === null)
      pendingChatGptId.current = 'chatgpt-plan-' + crypto.randomUUID();
    const accountCount = providers.filter(
      (item) => item.protocol === 'openai_compatible' && item.options.chatgptPlan,
    ).length;
    const config: ProviderEditableConfig = provider
      ? editableProviderConfig(provider)
      : {
          id: pendingChatGptId.current!,
          name: `ChatGPT 套餐 ${accountCount + 1}`,
          protocol: 'openai_compatible',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-6.2-sol',
          timeoutMs: 120_000,
          options: { chatgptPlan: 'disconnected' },
        };
    await runProviderSettingsCommand({
      coordinator: commandCoordinator,
      pendingKey: signOut ? 'chatgpt-signout' : 'chatgpt-signin',
      setPending,
      setMessage,
      operation: async (scope) => {
        setMessage(signOut ? '正在退出 ChatGPT…' : '请在打开的浏览器中登录并授权套餐用量。');
        const attempt = signOut ? null : { providerId: config.id, attemptId: crypto.randomUUID() };
        signInRef.current = attempt;
        setActiveSignIn(attempt);
        let outcome;
        try {
          outcome = await bridge.providers.save({
            config,
            credential: attempt
              ? { action: 'chatgpt_sign_in', attemptId: attempt.attemptId }
              : { action: 'chatgpt_sign_out' },
          });
        } finally {
          if (signInRef.current === attempt) {
            signInRef.current = null;
            setActiveSignIn(null);
            setCancelPending(false);
          }
        }
        if (!scope.isCurrent()) return;
        if (outcome.state === 'failure') {
          setMessage(
            outcome.error.code === 'COMMON_CANCELLED_004'
              ? '已取消登录。'
              : 'ChatGPT 连接未完成。请确认授权、网络或套餐权限。',
          );
          return;
        }
        if (outcome.state !== 'success') return;
        clearDirty();
        if (!provider) pendingChatGptId.current = null;
        setCredential('');
        setRemoveCredential(false);
        setTestResult(null);
        setDraft(editableProviderConfig(outcome.data));
        setEditingSaved(true);
        setActivePreset(null);
        onProviderInvalidated(outcome.data.id);
        await refreshProviderSettings(refreshInput, scope);
        if (!scope.isCurrent()) return;
        const enabled =
          outcome.data.protocol === 'openai_compatible' &&
          outcome.data.options.chatgptPlan === 'enabled';
        setMessage(
          signOut
            ? outcome.data.endpoint.warnings.join(' ') || '已退出 ChatGPT。'
            : enabled
              ? '已连接 ChatGPT 套餐。'
              : '账号已登录，请授权套餐用量后使用。',
        );
        if (enabled && !provider) {
          void authorConfirm({
            title: '正在使用 ChatGPT 套餐',
            message: '符合条件的创作请求将使用你的 ChatGPT 套餐额度，可在 ChatGPT 设置中管理用量。',
            confirmLabel: '知道了',
            cancelLabel: '关闭',
          });
        }
      },
    });
  };

  const cancelChatGptSignIn = async (): Promise<void> => {
    const attempt = signInRef.current;
    if (!attempt || cancelPending) return;
    setCancelPending(true);
    try {
      const result = await bridge.providers.cancelSignIn(attempt.providerId, attempt.attemptId);
      if (signInRef.current !== attempt) return;
      setMessage(
        result.state === 'success'
          ? result.data.cancelled
            ? '正在取消登录…'
            : '正在完成连接…'
          : '取消未完成，请重试。',
      );
    } catch {
      if (signInRef.current === attempt) setMessage('取消未完成，请重试。');
    } finally {
      if (signInRef.current === attempt) setCancelPending(false);
    }
  };

  const remove = async (provider: ProviderSummary): Promise<void> => {
    if (deleteArmed !== provider.id) {
      setDeleteArmed(provider.id);
      setMessage(`再次点击删除“${provider.name}”以确认。`);
      return;
    }
    if (
      draft.id === provider.id &&
      dirty &&
      !(await confirmRegisteredUnsavedChanges('删除正在编辑的智能连接'))
    ) {
      setMessage('已保留当前智能连接的未保存修改。');
      return;
    }
    await runProviderSettingsCommand({
      coordinator: commandCoordinator,
      pendingKey: `remove:${provider.id}`,
      setPending,
      setMessage,
      operation: async (scope) => {
        const outcome = await bridge.providers.remove(provider.id);
        if (!scope.isCurrent()) return;
        setDeleteArmed(null);
        if (outcome.state === 'success') {
          onProviderInvalidated(provider.id);
          if (draft.id === provider.id) {
            clearDirty();
            applyPreset(DEFAULT_PROVIDER_PRESET);
          }
          await refreshProviderSettings(refreshInput, scope);
          if (scope.isCurrent())
            setMessage(
              outcome.data.removed
                ? `已删除“${provider.name}”及其密钥引用。`
                : '该智能连接已不存在。',
            );
        } else if (outcome.state === 'failure') {
          setMessage(authorErrorSummary(outcome.error));
        }
      },
    });
  };

  const test = async (provider: ProviderSummary): Promise<void> => {
    await runProviderSettingsCommand({
      coordinator: commandCoordinator,
      pendingKey: `test:${provider.id}`,
      setPending,
      setMessage,
      operation: async (scope) => {
        setTestResult(null);
        setMessage(`正在测试“${provider.name}”…`);
        const outcome = await bridge.providers.testConnection(provider.id, { mode: 'replace' });
        if (!scope.isCurrent()) return;
        if (outcome.state === 'success') {
          setTestResult(outcome.data);
          onProviderConnectionVerified(outcome.data);
          setMessage(`连接成功：${outcome.data.actualModel}，${outcome.data.latencyMs}毫秒。`);
        } else if (outcome.state === 'failure') {
          setMessage(authorErrorSummary(outcome.error));
        }
      },
    });
  };

  const presetHint = matchingPreset
    ? matchingPreset.credentialHint
    : '编辑已有智能连接时，留空密钥即可保持原值。';

  return (
    <section
      className="react-settings-form provider-settings"
      data-provider-settings
      data-settings-section="providers"
      data-unsaved={dirty ? 'true' : 'false'}
    >
      <header>
        <h2>智能服务与连接</h2>
        <p>使用账号套餐，或连接自己的模型服务。</p>
      </header>
      <p className="feature-status" aria-live="polite" data-provider-status role="status">
        {message}
      </p>
      <div className="feature-card" data-chatgpt-plan-entry>
        <div className="feature-card__heading">
          <h3>使用 ChatGPT 套餐</h3>
          <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">
            管理用量
          </a>
        </div>
        <p>使用套餐额度创作，无需 API 密钥。</p>
        <button
          data-oai-siwc-button
          data-chatgpt-sign-in
          className="primary-button"
          disabled={Boolean(pending)}
          type="button"
          onClick={() => void chatgptAccount()}
        >
          {pending === 'chatgpt-signin' ? '等待浏览器授权…' : '使用 ChatGPT 登录'}
        </button>
        {activeSignIn ? (
          <button
            type="button"
            disabled={cancelPending}
            data-chatgpt-cancel-sign-in
            onClick={() => void cancelChatGptSignIn()}
          >
            取消登录
          </button>
        ) : null}
      </div>
      <div className="provider-preset-grid" data-provider-presets>
        {PROVIDER_PRESETS.map((preset) => (
          <button
            aria-pressed={activePreset === preset.id}
            className="provider-preset-card"
            data-provider-preset={preset.id}
            disabled={Boolean(pending)}
            key={preset.id}
            type="button"
            onClick={() => choosePreset(preset.id)}
          >
            <strong>{preset.label}</strong>
            <span>{preset.description}</span>
          </button>
        ))}
      </div>
      <div className="provider-settings-grid">
        <form data-provider-form onSubmit={(event) => void save(event)}>
          <div className="provider-section-heading">
            <p className="eyebrow">连接配置</p>
            <h3>
              {providers.some((provider) => provider.id === draft.id)
                ? '编辑现有连接'
                : '新建智能连接'}
            </h3>
            <p>远程生成会发送所需内容。刷新列表不发送作品，连接测试会进行短文本生成。</p>
          </div>
          <label>
            <span>连接名称</span>
            <input
              required
              data-provider-name
              value={draft.name}
              onChange={(event) => {
                markDirty();
                setDraft({ ...draft, name: event.target.value });
              }}
            />
          </label>
          <label>
            <span>模型名称</span>
            <input
              readOnly={planDraft}
              required
              data-provider-model
              placeholder="选择或填写模型名称"
              value={planDraft && draft.model === 'chatgpt-model-pending' ? '' : draft.model}
              onChange={(event) => {
                markDirty();
                setDraft(changeProviderModel(draft, event.target.value));
              }}
            />
          </label>
          {modelChoices.length ? (
            <label>
              <span>可选模型</span>
              <select
                data-provider-model-choice
                value={modelChoices.some((model) => model.id === draft.model) ? draft.model : ''}
                onChange={(event) => {
                  if (!event.target.value) return;
                  markDirty();
                  setDraft(changeProviderModel(draft, event.target.value));
                }}
              >
                <option value="">保持当前模型</option>
                {modelChoices.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.id} · {model.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {recommendedModel ? <small>推荐用途：{recommendedModel.purpose}</small> : null}
          {savedProvider ? (
            <div className="provider-section-heading" data-model-catalog>
              <p role="status" aria-live="polite">
                {catalog.loading
                  ? '正在更新模型列表…'
                  : (catalog.message ??
                    (catalog.result?.status === 'available'
                      ? `服务列表：${catalog.result.models.length} 个${catalog.result.complete ? '' : '（部分）'}`
                      : catalog.result?.status === 'unsupported'
                        ? '该服务不提供模型列表，可手动填写。'
                        : '保存密钥后自动更新模型列表。'))}
              </p>
              {catalog.result ? (
                <small>
                  {catalog.message ? '上次读取：' : '更新：'}
                  {new Date(catalog.result.checkedAt).toLocaleString('zh-CN', {
                    month: 'numeric',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </small>
              ) : null}
              <button
                className="quiet-button"
                type="button"
                data-refresh-model-catalog
                disabled={
                  catalog.loading || Boolean(pending) || Boolean(credential) || removeCredential
                }
                onClick={catalog.refresh}
              >
                刷新模型
              </button>
            </div>
          ) : null}
          {planDraft ? (
            <p className="feature-status">
              使用 ChatGPT 套餐 ·{' '}
              <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">
                管理用量
              </a>
            </p>
          ) : null}
          <label>
            <span>服务地址</span>
            <input
              required
              data-provider-base-url
              readOnly={planDraft}
              type="url"
              value={draft.baseUrl}
              onChange={(event) => {
                markDirty();
                setDraft({ ...draft, baseUrl: event.target.value });
              }}
            />
          </label>
          {editingSaved &&
          providers.some(
            (provider) =>
              provider.id === draft.id &&
              provider.credentialConfigured &&
              (provider.baseUrl !== draft.baseUrl || provider.protocol !== draft.protocol),
          ) ? (
            <p className="feature-status">更换服务地址或接口后，请重新填写密钥或清除旧密钥。</p>
          ) : null}
          {!planDraft ? (
            <label>
              <span>API密钥</span>
              <input
                autoComplete="new-password"
                data-provider-credential
                placeholder="本机无密钥服务可留空"
                type="password"
                value={credential}
                onChange={(event) => {
                  markDirty();
                  setCredential(event.target.value);
                }}
              />
              <small>{presetHint}</small>
            </label>
          ) : null}
          <details className="provider-advanced-settings">
            <summary>高级连接设置</summary>
            <label>
              <span>内部名称</span>
              <input
                required
                data-provider-id
                disabled={providers.some((provider) => provider.id === draft.id)}
                pattern="[A-Za-z0-9][A-Za-z0-9._-]*"
                value={draft.id}
                onChange={(event) => {
                  markDirty();
                  setDraft({ ...draft, id: event.target.value });
                }}
              />
            </label>
            <label>
              <span>接口类型</span>
              <select
                data-provider-protocol
                disabled={planDraft}
                value={draft.protocol}
                onChange={(event) => {
                  markDirty();
                  const protocol = event.target.value as 'openai_compatible' | 'anthropic';
                  setDraft(
                    protocol === 'anthropic'
                      ? {
                          ...draft,
                          protocol,
                          options: { anthropicVersion: '2023-06-01' },
                        }
                      : { ...draft, protocol, options: {} },
                  );
                }}
              >
                <option value="openai_compatible">OpenAI兼容接口</option>
                <option value="anthropic">Anthropic原生接口</option>
              </select>
            </label>
            <label>
              <span>单次请求等待时间（毫秒）</span>
              <input
                data-provider-timeout
                max={300_000}
                min={1_000}
                step={1_000}
                type="number"
                value={draft.timeoutMs}
                onChange={(event) => {
                  markDirty();
                  setDraft({ ...draft, timeoutMs: Number(event.target.value) });
                }}
              />
            </label>
            {draft.protocol !== 'custom' ? (
              <label>
                <span>模型上下文容量（词元，可选）</span>
                <input
                  data-provider-context-window
                  max={4_194_304}
                  min={4_096}
                  step={1}
                  type="number"
                  placeholder="未知时留空"
                  value={draft.options.contextWindowTokens ?? ''}
                  onChange={(event) => {
                    markDirty();
                    const value = event.target.value;
                    const contextWindowTokens = value === '' ? undefined : Number(value);
                    if (draft.protocol === 'anthropic') {
                      setDraft({
                        ...draft,
                        options: { ...draft.options, contextWindowTokens },
                      });
                    } else {
                      setDraft({ ...draft, options: { ...draft.options, contextWindowTokens } });
                    }
                  }}
                />
                <small>按模型实际容量配置；生成时优先压缩可选参考，保留作者约束。</small>
              </label>
            ) : null}
            {!planDraft ? (
              <label className="react-switch-row">
                <input
                  checked={removeCredential}
                  data-provider-remove-credential
                  type="checkbox"
                  onChange={(event) => {
                    markDirty();
                    setRemoveCredential(event.target.checked);
                  }}
                />
                <span>保存时清除已有密钥</span>
              </label>
            ) : null}
          </details>
          <footer>
            <button
              className="quiet-button"
              disabled={Boolean(pending)}
              type="button"
              onClick={reset}
            >
              新建连接
            </button>
            <button
              className="primary-button"
              data-provider-save
              disabled={
                Boolean(pending) ||
                (draft.protocol === 'openai_compatible' &&
                  Boolean(draft.options.chatgptPlan) &&
                  draft.options.chatgptPlan !== 'enabled')
              }
              type="submit"
            >
              {pending === 'save' ? '正在保存…' : '保存智能连接'}
            </button>
          </footer>
        </form>
        <div data-provider-list>
          <div className="feature-card__heading">
            <h3>已保存连接</h3>
            {providersLoaded ? <span className="feature-count">{providers.length} 个</span> : null}
          </div>
          {providersLoaded && providers.length === 0 ? (
            <div className="workbench-empty workbench-empty--compact">
              <h4>暂无智能连接。</h4>
              <p>选择一种服务并填写实际模型名称，保存后测试。手动写作和本地资料始终可用。</p>
            </div>
          ) : null}
          {providers.map((provider) => (
            <article className="feature-card" data-provider-card={provider.id} key={provider.id}>
              <h3>{provider.name}</h3>
              <p>
                {provider.protocol === 'openai_compatible' && provider.options.chatgptPlan
                  ? 'ChatGPT 套餐'
                  : providerProtocolLabel(provider.protocol)}{' '}
                · {provider.model}
              </p>
              <p>
                {providerScopeLabel(provider.endpoint.scope)} ·{' '}
                {provider.endpoint.secureTransport ? '加密连接' : '未加密连接'}
              </p>
              <p className="provider-credential-state">
                {provider.protocol === 'openai_compatible' && provider.options.chatgptPlan
                  ? provider.credentialConfigured
                    ? '已登录 · 使用套餐额度'
                    : provider.options.chatgptPlan === 'consent_required'
                      ? '待授权套餐'
                      : '未登录'
                  : provider.credentialConfigured
                    ? '已配置密钥'
                    : '未配置密钥'}
              </p>
              {provider.endpoint.warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
              <details>
                <summary>连接详情</summary>
                <p>{provider.baseUrl}</p>
              </details>
              <footer>
                {provider.protocol === 'openai_compatible' && provider.options.chatgptPlan ? (
                  <>
                    <button
                      className="quiet-button"
                      type="button"
                      disabled={Boolean(pending)}
                      onClick={() => void chatgptAccount(provider, false)}
                      data-chatgpt-reauthorize
                    >
                      重新授权
                    </button>
                    {provider.options.chatgptPlan !== 'disconnected' ? (
                      <button
                        className="quiet-button"
                        type="button"
                        disabled={Boolean(pending)}
                        onClick={() => void chatgptAccount(provider, true)}
                        data-chatgpt-sign-out
                      >
                        退出登录
                      </button>
                    ) : null}
                  </>
                ) : null}
                <button
                  className="quiet-button"
                  disabled={Boolean(pending) || provider.protocol === 'custom'}
                  type="button"
                  onClick={() => edit(provider)}
                >
                  {provider.protocol === 'custom' ? '历史配置只读' : '编辑'}
                </button>
                <button
                  className="primary-button"
                  data-provider-test={provider.id}
                  disabled={
                    Boolean(pending) ||
                    provider.protocol === 'custom' ||
                    (provider.protocol === 'openai_compatible' &&
                      Boolean(provider.options.chatgptPlan) &&
                      !provider.credentialConfigured)
                  }
                  type="button"
                  onClick={() => void test(provider)}
                >
                  {pending === `test:${provider.id}` ? '正在测试…' : '测试连接'}
                </button>
                <button
                  className="quiet-button"
                  data-provider-remove={provider.id}
                  disabled={
                    Boolean(pending) ||
                    (provider.protocol === 'openai_compatible' &&
                      Boolean(provider.options.chatgptPlan) &&
                      provider.options.chatgptPlan !== 'disconnected')
                  }
                  type="button"
                  onClick={() => void remove(provider)}
                >
                  {deleteArmed === provider.id ? '确认删除' : '删除'}
                </button>
              </footer>
            </article>
          ))}
        </div>
      </div>
      {savedProvider && savedProvider.protocol !== 'custom' ? (
        <ModelEvaluationPanel
          bridge={bridge}
          projectId={projectId}
          provider={savedProvider}
          disabled={dirty || Boolean(pending)}
        />
      ) : null}
      {testResult ? (
        <dl className="react-diagnostic-list provider-test-result" data-provider-test-result>
          <div>
            <dt>连接范围</dt>
            <dd>{providerScopeLabel(testResult.endpoint.scope)}</dd>
          </div>
          <div>
            <dt>模型列表</dt>
            <dd>{testResult.modelList === 'verified' ? '已验证' : '服务未提供'}</dd>
          </div>
          <div>
            <dt>流式输出</dt>
            <dd>{testResult.streaming ? '通过' : '未通过'}</dd>
          </div>
          <div>
            <dt>结构化输出</dt>
            <dd>{testResult.structuredOutput ? '通过' : '未通过'}</dd>
          </div>
          <div>
            <dt>用量统计</dt>
            <dd>{testResult.tokenUsageAvailable ? '服务返回' : '使用本地估算'}</dd>
          </div>
          {testResult.warnings.map((warning) => (
            <div key={warning}>
              <dt>提示</dt>
              <dd>{warning}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}
