// frontend/src/hooks/useCellDiscovery.ts
//
// React hook wrapping resolveCell() (client-side cell discovery, cell phase-2
// GATE #1). It runs discovery ONCE per session, exposes a brief "resolving"
// status while the cell-router answers, and returns the wsUrl to hand to the
// socket provider (GatewaySocketProvider / WebSocketProvider) via its existing
// `url` prop — no library change needed.
//
// Behaviour:
//   - resolver UNSET (no VITE_CELL_RESOLVER_URL) -> status goes straight to
//     'ready' with wsUrl === the static VITE_WS_URL (byte-identical to today,
//     no fetch). Back-compat is mandatory.
//   - resolver set -> status is 'resolving' until the cell-router answers; on
//     success wsUrl is the resolved cell url, on error it falls back to the
//     static url (resolveCell console.warns).
//
// The resolution is cached in a module-level session cache keyed by
// (cellResolverUrl, staticWsUrl, org) so navigating / remounting does not
// re-hit the router within a page session.

import { useEffect, useRef, useState } from 'react';
import { resolveCell, extractOrgFromToken } from '../config/resolveCell';
import type { ResolveCellResult } from '../config/resolveCell';

export type CellDiscoveryStatus = 'resolving' | 'ready';

export interface UseCellDiscoveryArgs {
  /** Cell-router base URL (config.cellResolverUrl). Undefined => single-cell. */
  cellResolverUrl?: string;
  /** The static fallback WebSocket url (config.wsUrl). */
  staticWsUrl: string;
  /** The auth token; the org shard key is derived from its claims. */
  idToken?: string | null;
}

export interface UseCellDiscoveryResult {
  /** The url to pass to the socket provider's `url` prop. */
  wsUrl: string;
  /** 'resolving' while the router is being queried; 'ready' once a url is known. */
  status: CellDiscoveryStatus;
  /** The resolved cell id, when discovery succeeded. */
  cellId?: string;
  /** True when discovery fell back to the static url (router blip / unset). */
  fellBack: boolean;
}

// Module-level per-session cache. Keyed by the inputs that determine the
// answer; survives component remounts within a single page load.
const sessionCache = new Map<string, Promise<ResolveCellResult>>();

function cacheKey(resolver: string | undefined, staticUrl: string, org: string | undefined): string {
  return `${resolver ?? ''}|${staticUrl}|${org ?? ''}`;
}

/** Test-only: clear the per-session discovery cache. */
export function __clearCellDiscoveryCache(): void {
  sessionCache.clear();
}

export function useCellDiscovery(args: UseCellDiscoveryArgs): UseCellDiscoveryResult {
  const { cellResolverUrl, staticWsUrl, idToken } = args;
  const org = extractOrgFromToken(idToken);

  // Synchronous initial state: when there's no resolver we're already 'ready'
  // on the static url, so single-cell renders never flash a connecting state.
  const [result, setResult] = useState<UseCellDiscoveryResult>(() =>
    cellResolverUrl
      ? { wsUrl: staticWsUrl, status: 'resolving', fellBack: false }
      : { wsUrl: staticWsUrl, status: 'ready', fellBack: false },
  );

  // Guard against setState after unmount.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!cellResolverUrl) {
      // No resolver: stay on the static url, ready immediately.
      setResult({ wsUrl: staticWsUrl, status: 'ready', fellBack: false });
      return;
    }

    setResult((prev) =>
      prev.status === 'resolving' && prev.wsUrl === staticWsUrl
        ? prev
        : { wsUrl: staticWsUrl, status: 'resolving', fellBack: false },
    );

    const key = cacheKey(cellResolverUrl, staticWsUrl, org);
    let promise = sessionCache.get(key);
    if (!promise) {
      promise = resolveCell({ cellResolverUrl, staticWsUrl, org, idToken });
      sessionCache.set(key, promise);
    }

    let cancelled = false;
    void promise.then((r) => {
      if (cancelled || !mountedRef.current) return;
      setResult({
        wsUrl: r.wsUrl,
        status: 'ready',
        cellId: r.cellId,
        fellBack: r.fellBack,
      });
    });

    return () => {
      cancelled = true;
    };
    // idToken intentionally excluded from deps: org (derived from it) is the
    // routing key, and re-resolving on every silent token refresh would churn
    // the cache. A token refresh that changes the org would change `org` and
    // re-trigger via the cache key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cellResolverUrl, staticWsUrl, org]);

  return result;
}
