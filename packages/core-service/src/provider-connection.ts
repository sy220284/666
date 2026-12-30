import { performance } from 'node:perf_hooks';

import {
  ProviderConnectionTestResultSchema,
  ProviderModelCatalogResultSchema,
  type ProviderModelCatalogResult,
  ProviderSummarySchema,
  type ProviderConfig,
  type ProviderConnectionTestResult,
  type ProviderSummary,
} from '@worldforge/contracts';

import { createProviderAdapter } from './provider-adapter-runtime.js';
import type { ProviderAdapterDependencies } from './provider-adapters.js';
import { createReplayableAbortBoundary } from './provider-abort-signal.js';
import { ProviderRuntimeError } from './provider-errors.js';
import {
  resolveProviderEndpoint,
  validateProviderEndpoint,
  type ProviderDnsLookup,
} from './provider-endpoint.js';

export interface ProviderConnectionServiceOptions extends ProviderAdapterDependencies {
  readonly lookup?: ProviderDnsLookup;
  readonly clock?: { now(): Date };
}

export function summarizeProviderConfig(config: ProviderConfig): ProviderSummary {
  return ProviderSummarySchema.parse({
    id: config.id,
    name: config.name,
    protocol: config.protocol,
    baseUrl: config.baseUrl,
    model: config.model,
    timeoutMs: config.timeoutMs,
    options: config.options,
    credentialConfigured:
      config.credentialRef !== null &&
      (config.protocol !== 'openai_compatible' ||
        !config.options.chatgptPlan ||
        config.options.chatgptPlan === 'enabled'),
    endpoint: validateProviderEndpoint(config.baseUrl),
    createdAt: config.createdAt,
    updatedAt: config.updatedAt,
  });
}

export class ProviderConnectionService {
  readonly #options: ProviderConnectionServiceOptions;

  constructor(options: ProviderConnectionServiceOptions = {}) {
    this.#options = options;
  }

  async listModels(
    config: ProviderConfig,
    credential: string | null,
    signal?: AbortSignal,
  ): Promise<ProviderModelCatalogResult> {
    // Include DNS resolution in the catalog deadline. A lookup finishing after
    // cancellation never starts a network request.
    const deadline = AbortSignal.timeout(Math.min(config.timeoutMs, 12_000));
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const aborted = () =>
      new ProviderRuntimeError(
        signal?.aborted ? 'COMMON_CANCELLED_004' : 'AI_REQUEST_TIMEOUT_006',
        'Model catalog request was interrupted.',
        !signal?.aborted,
      );
    if (combined.aborted) throw aborted();
    let onAbort: (() => void) | undefined;
    const interrupted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(aborted());
      combined.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const binding = await Promise.race([
        this.#options.lookup
          ? resolveProviderEndpoint(config.baseUrl, this.#options.lookup)
          : resolveProviderEndpoint(config.baseUrl),
        interrupted,
      ]);
      if (combined.aborted) throw aborted();
      const provider = createProviderAdapter(config, credential, {
        binding,
        ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      });
      const catalog = await Promise.race([provider.listModels(combined), interrupted]);
      return ProviderModelCatalogResultSchema.parse({
        ...catalog,
        providerId: config.id,
        configUpdatedAt: config.updatedAt,
        checkedAt: (this.#options.clock?.now() ?? new Date()).toISOString(),
      });
    } catch (error) {
      if (combined.aborted) throw aborted();
      throw error;
    } finally {
      if (onAbort) combined.removeEventListener('abort', onAbort);
    }
  }

  async test(
    config: ProviderConfig,
    credential: string | null,
    signal?: AbortSignal,
  ): Promise<ProviderConnectionTestResult> {
    signal?.throwIfAborted();
    const binding = this.#options.lookup
      ? await resolveProviderEndpoint(config.baseUrl, this.#options.lookup)
      : await resolveProviderEndpoint(config.baseUrl);
    signal?.throwIfAborted();
    const provider = createProviderAdapter(config, credential, {
      binding,
      ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
    });
    const abortBoundary = createReplayableAbortBoundary(signal);
    const started = performance.now();
    try {
      const probe = await provider.testConnection(abortBoundary.signal);
      return ProviderConnectionTestResultSchema.parse({
        providerId: config.id,
        protocol: config.protocol,
        endpoint: binding.endpoint,
        reachable: true,
        authentication: credential ? 'verified' : 'not-required',
        modelList: probe.modelList,
        actualModel: probe.actualModel,
        streaming: probe.streaming,
        structuredOutput: probe.structuredOutput,
        tokenUsageAvailable: probe.tokenUsageAvailable,
        latencyMs: Math.max(0, Math.round(performance.now() - started)),
        checkedAt: (this.#options.clock?.now() ?? new Date()).toISOString(),
        warnings: [...binding.endpoint.warnings, ...probe.warnings],
      });
    } finally {
      abortBoundary.dispose();
    }
  }
}
