import type { CoreProviderResult, ProviderConfig } from '@worldforge/contracts';

export const MODEL_CATALOG_TTL_MS = 5 * 60_000;
const FAILED_CATALOG_TTL_MS = 60_000;
const MAX_CACHED_CATALOGS = 64;
const MANUAL_REFRESH_INTERVAL_MS = 2_000;

interface Entry {
  readonly key: string;
  readonly fetchedAt: number;
  readonly result: CoreProviderResult;
}

/** Cache contains catalog metadata only; settings and selected models are never written here. */
export class ProviderModelCatalogCache {
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  invalidate(providerId: string): void {
    this.#entries.delete(providerId);
  }

  #key(config: ProviderConfig): string {
    return JSON.stringify([config.baseUrl, config.protocol, config.updatedAt, config.createdAt]);
  }

  get(config: ProviderConfig, force: boolean): CoreProviderResult | null {
    const entry = this.#entries.get(config.id);
    if (!entry || entry.key !== this.#key(config)) return null;
    const age = this.#now() - entry.fetchedAt;
    const ttl = force
      ? MANUAL_REFRESH_INTERVAL_MS
      : entry.result.ok
        ? MODEL_CATALOG_TTL_MS
        : FAILED_CATALOG_TTL_MS;
    return age >= 0 && age < ttl ? entry.result : null;
  }

  store(config: ProviderConfig, result: CoreProviderResult): void {
    if (result.operation !== 'provider.models.list') return;
    this.#entries.delete(config.id);
    this.#entries.set(config.id, { key: this.#key(config), fetchedAt: this.#now(), result });
    while (this.#entries.size > MAX_CACHED_CATALOGS) {
      const first = this.#entries.keys().next();
      if (!first.done) this.#entries.delete(first.value);
    }
  }
}
