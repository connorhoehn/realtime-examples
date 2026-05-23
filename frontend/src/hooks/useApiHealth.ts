// frontend/src/hooks/useApiHealth.ts
//
// Polls platform-api's GET /health endpoint and exposes the rollup status so
// the UI can show a "Backend services degraded" banner when dependencies
// (Dynamo/Redis/etc.) are unavailable. Distinct from the WebSocket gateway
// "Disconnected" indicator — the WS path can be healthy while REST is not.
//
// /health response shape (per platform-api):
//   200 { status: 'ok',       service, checks: { [name]: { status, ... } } }
//   503 { status: 'degraded', service, checks: { [name]: { status, error } } }

import { useEffect, useRef, useState } from 'react';

export type ApiHealthStatus = 'ok' | 'degraded' | 'unknown';

export interface ApiHealthCheck {
  status: 'ok' | 'error' | string;
  latencyMs?: number;
  error?: string;
}

export interface ApiHealthSnapshot {
  status: ApiHealthStatus;
  checks: Record<string, ApiHealthCheck>;
  /** Names of failing dependencies (status !== 'ok'). Empty when healthy or unknown. */
  failing: string[];
}

const DEFAULT_POLL_MS = 30_000;

// Platform-api's /health shape has drifted over time. We tolerate both:
//
//   v1 (legacy, documented):
//     { status: 'ok'|'degraded', checks: { name: { status: 'ok'|'error' } } }
//
//   v2 (current platform-api):
//     { status: 'healthy'|'degraded', checks: [{ name, ok: boolean, durationMs }] }
//
// `normalizeHealth` collapses both into the v1 shape so the rest of the hook
// (+ the banner) only sees one schema. Without this the banner permanently
// reads "Affected: unknown" because the v2 payload doesn't match v1 and the
// hook falls into the unparseable branch.
interface HealthResponse {
  status?: string;
  service?: string;
  // v1: object map; v2: array of {name, ok}
  checks?: Record<string, ApiHealthCheck> | Array<{ name: string; ok?: boolean; status?: string; durationMs?: number; error?: string }>;
}

function normalizeHealth(body: HealthResponse | null): { status: ApiHealthStatus; checks: Record<string, ApiHealthCheck> } | null {
  if (!body || typeof body !== 'object') return null;
  // Status: 'healthy' is a v2-ism; 'ok' is v1. Both indicate healthy.
  let status: ApiHealthStatus;
  if (body.status === 'ok' || body.status === 'healthy') status = 'ok';
  else if (body.status === 'degraded' || body.status === 'unhealthy') status = 'degraded';
  else return null;
  // Checks: normalize to object map keyed by name.
  let checks: Record<string, ApiHealthCheck> = {};
  if (Array.isArray(body.checks)) {
    for (const c of body.checks) {
      if (!c || typeof c.name !== 'string') continue;
      checks[c.name] = {
        status: c.ok === true || c.status === 'ok' ? 'ok' : 'error',
        latencyMs: c.durationMs,
        error: c.error,
      };
    }
  } else if (body.checks && typeof body.checks === 'object') {
    checks = body.checks as Record<string, ApiHealthCheck>;
  }
  return { status, checks };
}

function deriveFailing(checks: Record<string, ApiHealthCheck> | undefined): string[] {
  if (!checks) return [];
  return Object.entries(checks)
    .filter(([, v]) => v && v.status !== 'ok')
    .map(([k]) => k);
}

/**
 * Polls /health every `pollMs`. The first sample lands as soon as the network
 * round-trip completes; the hook starts in `unknown` so callers don't flash
 * "degraded" before the first response.
 */
export function useApiHealth(pollMs: number = DEFAULT_POLL_MS): ApiHealthSnapshot {
  const baseUrl = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';
  const [snapshot, setSnapshot] = useState<ApiHealthSnapshot>({
    status: 'unknown',
    checks: {},
    failing: [],
  });
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (!baseUrl) return;
    cancelledRef.current = false;

    const tick = async () => {
      try {
        // /health returns 200 when ok, 503 when degraded — both ship a JSON body.
        const res = await fetch(`${baseUrl}/health`);
        const body = (await res.json().catch(() => null)) as HealthResponse | null;
        if (cancelledRef.current) return;
        const normalized = normalizeHealth(body);
        if (normalized) {
          setSnapshot({
            status: normalized.status,
            checks: normalized.checks,
            failing: deriveFailing(normalized.checks),
          });
        } else {
          // Network reached the server but the body is unparseable — treat as
          // degraded so operators still see something is wrong.
          setSnapshot({ status: 'degraded', checks: {}, failing: ['unknown'] });
        }
      } catch {
        if (cancelledRef.current) return;
        // Network/CORS failure — distinct from a degraded backend, but for
        // banner purposes "we can't reach REST" is functionally the same.
        setSnapshot({ status: 'degraded', checks: {}, failing: ['network'] });
      }
    };

    void tick();
    const handle = setInterval(() => { void tick(); }, pollMs);

    // Tab returns from background / network comes back → poll immediately
    // instead of waiting up to pollMs for the next interval tick. Without
    // this, a user who returns to a backgrounded tab mid-call sees up to
    // 30s of stale "ok" status even if platform-api crashed while away,
    // hiding the real reason their next call action fails.
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void tick();
      }
    };
    const onOnline = () => { void tick(); };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }

    return () => {
      cancelledRef.current = true;
      clearInterval(handle);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    };
  }, [baseUrl, pollMs]);

  return snapshot;
}
