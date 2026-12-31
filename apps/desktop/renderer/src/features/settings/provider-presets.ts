import type { ProviderEditableConfig, ProviderSummary } from '@worldforge/contracts';

export type ProviderPresetId =
  'openai-compatible' | 'anthropic' | 'google' | 'deepseek' | 'qwen' | 'kimi' | 'glm' | 'custom';

export interface ModelPreset {
  readonly id: string;
  readonly purpose: string;
}

export interface ProviderPreset {
  readonly id: ProviderPresetId;
  readonly label: string;
  readonly description: string;
  readonly credentialHint: string;
  readonly models: readonly ModelPreset[];
  readonly config: ProviderEditableConfig;
}

export const DEFAULT_PROVIDER_PRESET: ProviderPresetId = 'openai-compatible';

/**
 * Offline recommendations reviewed 2026-12-30 against vendor API model lists.
 * Purpose labels are suggested uses, not comparative writing-quality scores.
 */
function compatible(
  id: ProviderPresetId,
  label: string,
  description: string,
  baseUrl: string,
  models: readonly ModelPreset[],
): ProviderPreset {
  return {
    id,
    label,
    description,
    models,
    credentialHint: '填写该服务的 API 密钥。',
    config: {
      id,
      name: label,
      protocol: 'openai_compatible',
      baseUrl,
      model: models[0]?.id ?? '',
      timeoutMs: 120_000,
      options: {},
    },
  };
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  compatible('openai-compatible', 'OpenAI', '正文 · 情节 · 润色', 'https://api.openai.com/v1', [
    { id: 'gpt-6.1-terra', purpose: '正文、润色' },
    { id: 'gpt-6.2-sol', purpose: '情节推演、长篇分析' },
    { id: 'gpt-6.3-astra', purpose: '复杂规划、逻辑审查' },
    { id: 'gpt-6-luna', purpose: '摘要、信息提取' },
  ]),
  {
    id: 'anthropic',
    label: 'Anthropic',
    description: '长篇正文 · 人物 · 剧情',
    credentialHint: '填写 Claude API 密钥。',
    models: [
      { id: 'claude-sonnet-5-6', purpose: '正文、人物对话' },
      { id: 'claude-opus-5-6', purpose: '复杂剧情、精修' },
      { id: 'claude-fable-5-2', purpose: '复杂因果、长篇分析' },
      { id: 'claude-haiku-5-5', purpose: '摘要、信息提取' },
    ],
    config: {
      id: 'anthropic',
      name: 'Claude',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-sonnet-5-6',
      timeoutMs: 120_000,
      options: { anthropicVersion: '2023-06-01' },
    },
  },
  compatible(
    'google',
    'Google Gemini',
    '长篇资料 · 世界设定',
    'https://generativelanguage.googleapis.com/v1beta/openai/',
    [
      { id: 'gemini-4-carbon', purpose: '长篇资料、复杂情节' },
      { id: 'gemini-4-neon', purpose: '日常创作、润色' },
      { id: 'gemini-helium', purpose: '摘要、信息提取' },
    ],
  ),
  compatible('deepseek', 'DeepSeek', '中文正文 · 推演', 'https://api.deepseek.com', [
    { id: 'deepseek-flash', purpose: '日常正文、摘要' },
    { id: 'deepseek-v4-pro', purpose: '复杂情节、逻辑审查' },
  ]),
  compatible(
    'qwen',
    '通义千问',
    '中文创作 · 结构整理',
    'https://dashscope.aliyuncs.com/compatible-mode/v1',
    [
      { id: 'qwen4-max', purpose: '正文、复杂剧情' },
      { id: 'qwen3.7-plus', purpose: '日常创作、润色' },
      { id: 'qwen3.8-flash', purpose: '资料整理、摘要' },
    ],
  ),
  compatible('kimi', 'Kimi', '长篇阅读 · 情节分析', 'https://api.moonshot.cn/v1', [
    { id: 'kimi-k3.1-pro', purpose: '长篇分析、精修' },
    { id: 'kimi-k3.2-flash', purpose: '日常创作、摘要' },
  ]),
  compatible('glm', '智谱 GLM', '中文创作 · 故事规划', 'https://open.bigmodel.cn/api/paas/v4', [
    { id: 'glm-5.4', purpose: '正文、剧情规划' },
  ]),
  {
    ...compatible('custom', '自定义服务', '其他远程或本机服务', 'https://', []),
    credentialHint: '按服务说明填写地址和模型；无密钥服务可留空。',
  },
];

export function presetForAddress(
  config: Pick<ProviderEditableConfig, 'baseUrl' | 'protocol'>,
): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find(
    (preset) =>
      preset.id !== 'custom' &&
      preset.config.protocol === config.protocol &&
      preset.config.baseUrl.replace(/\/+$/u, '') === config.baseUrl.replace(/\/+$/u, ''),
  );
}

export function uniqueProviderId(
  id: string,
  providers: readonly Pick<ProviderSummary, 'id'>[],
): string {
  const ids = new Set(providers.map((provider) => provider.id));
  if (!ids.has(id)) return id;
  let number = 2;
  while (ids.has(`${id}-${number}`)) number += 1;
  return `${id}-${number}`;
}

export function changeProviderModel(
  config: ProviderEditableConfig,
  model: string,
): ProviderEditableConfig {
  if (model === config.model) return config;
  return config.protocol === 'anthropic'
    ? { ...config, model, options: { anthropicVersion: config.options.anthropicVersion } }
    : config.protocol === 'openai_compatible' && config.options.chatgptPlan
      ? { ...config, model, options: { chatgptPlan: config.options.chatgptPlan } }
      : { ...config, model, options: {} };
}

export function mergeModelOptions(
  recommended: readonly ModelPreset[],
  serviceModels: readonly string[],
): readonly { readonly id: string; readonly label: string }[] {
  const live = new Set(serviceModels);
  const known = new Set(recommended.map((model) => model.id));
  return [
    ...recommended.map(({ id, purpose }) => ({
      id,
      label: `${purpose} · ${live.has(id) ? '服务列表' : '推荐'}`,
    })),
    ...serviceModels.filter((id) => !known.has(id)).map((id) => ({ id, label: '服务列表' })),
  ];
}

export function providerPreset(id: ProviderPresetId): ProviderPreset {
  const preset = PROVIDER_PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error('未知的AI连接预设。');
  return preset;
}

export function applyProviderPreset(id: ProviderPresetId): ProviderEditableConfig {
  return editableProviderConfig(providerPreset(id).config);
}

export function editableProviderConfig(
  config: ProviderEditableConfig | ProviderSummary,
): ProviderEditableConfig {
  const common = {
    id: config.id,
    name: config.name,
    baseUrl: config.baseUrl,
    model: config.model,
    timeoutMs: config.timeoutMs,
  };
  if (config.protocol === 'anthropic') {
    return { ...common, protocol: 'anthropic', options: { ...config.options } };
  }
  if (config.protocol === 'custom') {
    return { ...common, protocol: 'custom', options: {} };
  }
  return { ...common, protocol: 'openai_compatible', options: { ...config.options } };
}

export function providerProtocolLabel(protocol: ProviderEditableConfig['protocol']): string {
  if (protocol === 'anthropic') return 'Anthropic原生接口';
  if (protocol === 'custom') return '历史自定义接口（只读）';
  return 'OpenAI兼容接口';
}
