import { useEffect, useRef, useState } from 'react';

import type { ProviderModelCatalogResult, ProviderSummary } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';

const REFRESH_INTERVAL_MS = 5 * 60_000;

interface CatalogState {
  readonly key: string;
  readonly result: ProviderModelCatalogResult | null;
  readonly loading: boolean;
  readonly message: string | null;
}

/** Only a saved, selected endpoint may be refreshed. Never edits the draft. */
export function useProviderModelCatalog(
  bridge: RendererBridgeAdapter,
  provider: ProviderSummary | null,
): {
  readonly result: ProviderModelCatalogResult | null;
  readonly loading: boolean;
  readonly message: string | null;
  readonly refresh: () => void;
} {
  const [state, setState] = useState<CatalogState | null>(null);
  const refreshRef = useRef<(() => void) | null>(null);
  const id = provider?.id;
  const updatedAt = provider?.updatedAt;
  const baseUrl = provider?.baseUrl;
  const protocol = provider?.protocol;
  const auto = Boolean(
    provider && (provider.credentialConfigured || provider.endpoint.scope !== 'external'),
  );
  const key =
    id && updatedAt && baseUrl && protocol !== 'custom'
      ? JSON.stringify([id, updatedAt, baseUrl, protocol])
      : null;

  useEffect(() => {
    if (!key || !id || !updatedAt) return;
    let active = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load(force: boolean) {
      if (!active || inFlight) return;
      inFlight = true;
      if (timer !== undefined) clearTimeout(timer);
      setState((previous) => ({
        key: key!,
        result: previous?.key === key ? previous.result : null,
        loading: true,
        message: null,
      }));
      try {
        const outcome = await bridge.providers.listModels(
          { providerId: id!, force },
          { mode: 'replace' },
        );
        if (!active) return;
        if (
          outcome.state === 'success' &&
          outcome.data.providerId === id &&
          outcome.data.configUpdatedAt === updatedAt
        ) {
          setState({ key: key!, result: outcome.data, loading: false, message: null });
        } else {
          setState((previous) => ({
            key: key!,
            result: previous?.key === key ? previous.result : null,
            loading: false,
            message:
              outcome.state === 'failure'
                ? authorErrorSummary(outcome.error)
                : '模型列表尚未更新。',
          }));
        }
      } catch {
        if (active)
          setState((previous) => ({
            key: key!,
            result: previous?.key === key ? previous.result : null,
            loading: false,
            message: '模型列表更新未完成，可继续手动填写。',
          }));
      } finally {
        inFlight = false;
        if (auto && active) timer = setTimeout(() => void load(false), REFRESH_INTERVAL_MS);
      }
    }
    const refresh = () => void load(true);
    refreshRef.current = refresh;
    if (auto) void load(false);
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [bridge, key, id, updatedAt, auto]);

  const current = state?.key === key ? state : null;
  return {
    result: current?.result ?? null,
    loading: current?.loading ?? false,
    message: current?.message ?? null,
    refresh: () => refreshRef.current?.(),
  };
}
