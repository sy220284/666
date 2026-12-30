/** Native vendor parameters only apply to the canonical HTTPS default-port host. */
export function officialProviderHost(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password
      ? url.hostname
      : '';
  } catch {
    return '';
  }
}

/** One capability policy shared by task settings and the outbound request boundary.
 * Official host and wire protocol are required; a copied model name is not evidence.
 */
export function modelParameterSupport(provider: {
  readonly protocol: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly options?: Readonly<Record<string, unknown>>;
}): {
  readonly temperatureMax: number | null;
  readonly reasoningEfforts: readonly ('low' | 'medium' | 'high')[];
  readonly outputBudget: 'remote' | 'local_estimate';
} {
  const host = officialProviderHost(provider.baseUrl);
  const plan =
    provider.protocol === 'openai_compatible' && Boolean(provider.options?.['chatgptPlan']);
  const openAi =
    provider.protocol === 'openai_compatible' &&
    host === 'api.openai.com' &&
    /^gpt-6(?:[.-]|$)/u.test(provider.model);
  const kimi =
    provider.protocol === 'openai_compatible' &&
    host === 'api.moonshot.cn' &&
    /^kimi-k3(?:[.-]|$)/u.test(provider.model);
  const claude =
    provider.protocol === 'anthropic' &&
    host === 'api.anthropic.com' &&
    /^claude-(?:fable|opus|sonnet|haiku)-5(?:-|$)/u.test(provider.model);
  return {
    temperatureMax:
      plan || openAi || kimi || claude || provider.protocol === 'custom'
        ? null
        : provider.protocol === 'anthropic'
          ? 1
          : 2,
    // Only document-verified effort controls are exposed. Other protocols keep
    // their existing automatic setting; no probe/model call is made here.
    reasoningEfforts: openAi || claude ? ['low', 'medium', 'high'] : [],
    outputBudget: plan ? 'local_estimate' : 'remote',
  };
}
