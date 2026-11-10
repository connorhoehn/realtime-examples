// frontend/src/lib/stageTokenProvider.ts
//
// The `getAuthToken` a call surface hands lvs-client (through useLVSHangout's
// `getAuthToken` option). lvs-client calls it before every WHIP, WHEP and
// stage-socket (re)connect, and — for the first WHIP after the local
// participant is granted publishing — with `{ forceRefresh: true, reason:
// 'publish-granted' }`, which must be answered with a token minted after the
// grant: LVS records the grant against the session participant, so only a
// refreshed token carries the publisher role.
//
// Why the app builds its own rather than passing lvs-react's
// `refreshStageToken`: App.tsx mounts <LVSProvider getAuthToken={() => ''}>,
// and useLVSHangout prefers a provider's getAuthToken over its own
// refreshStageToken wrapper, so that option never runs in this app. Every
// call surface therefore passes `getAuthToken` explicitly (hub#1287), and
// this is that function.
//
// Behaviour:
//   - Serves the current token while it has more than `thresholdSeconds` left.
//   - Within that window, refreshes once (concurrent callers share it).
//   - `forceRefresh` refreshes regardless and rejects on failure, so a publish
//     after a grant fails rather than going out with the old role.
//   - platform-api's refusals that a retry cannot fix — 409 (the recorded
//     role is fixed) and 403 `publish_revoked` — latch: they are reported
//     once through `onRefusal`, and ordinary requests stop asking until a new
//     join token arrives or a forced refresh (a later grant) succeeds.
//   - 404 / 410 / 400 (participant or session gone, bad request) stop
//     refreshing silently; the call is ending on its own.
//   - Anything else (an outage, an expired sign-in) backs off: 5 s, doubling,
//     at most 60 s. The current token keeps being served meanwhile.

import { jwtSecondsRemaining } from '@connorhoehn/lvs-react';
import { VideoSessionApiError } from '../components/hangout/lvs-port/gatewayApi';

export interface StageTokenRefusal {
  code: 'role-locked' | 'publish-revoked';
  message: string;
}

/** What lvs-client passes on the first WHIP after a publish grant. */
export interface StageTokenRequest {
  forceRefresh?: boolean;
  reason?: string;
}

export interface StageTokenProviderOptions {
  initialToken: string;
  /** Mint a fresh stage token for the same participant. */
  refresh: () => Promise<string>;
  /** False while the ids a refresh needs (session, lobby, participant) are missing. */
  canRefresh: () => boolean;
  /** A refusal latched (or, with null, cleared). */
  onRefusal?: (refusal: StageTokenRefusal | null) => void;
  thresholdSeconds?: number;
  now?: () => number;
}

export interface StageTokenProvider {
  getAuthToken: (request?: StageTokenRequest) => Promise<string>;
  /** A new join token: replaces the current one and clears every failure. */
  setToken: (token: string) => void;
  refusal: () => StageTokenRefusal | null;
}

export const STAGE_TOKEN_REFRESH_THRESHOLD_SECONDS = 90;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 60_000;

function refusalOf(err: unknown): StageTokenRefusal | null {
  if (err instanceof VideoSessionApiError && (err.code === 'role-locked' || err.code === 'publish-revoked')) {
    return { code: err.code, message: err.message };
  }
  return null;
}

function isFinal(err: unknown): boolean {
  return err instanceof VideoSessionApiError && err.final;
}

export function createStageTokenProvider(opts: StageTokenProviderOptions): StageTokenProvider {
  const threshold = opts.thresholdSeconds ?? STAGE_TOKEN_REFRESH_THRESHOLD_SECONDS;
  const now = opts.now ?? Date.now;
  let current = opts.initialToken;
  let inFlight: Promise<string> | null = null;
  let refusal: StageTokenRefusal | null = null;
  let stopped = false;
  let failures = 0;
  let retryAt = 0;

  const setRefusal = (next: StageTokenRefusal | null) => {
    if (refusal === next || (refusal && next && refusal.code === next.code && refusal.message === next.message)) return;
    refusal = next;
    opts.onRefusal?.(next);
  };

  const run = (forced: boolean): Promise<string> => {
    const p = (async () => {
      try {
        const next = await opts.refresh();
        if (typeof next === 'string' && next) current = next;
        stopped = false;
        failures = 0;
        retryAt = 0;
        setRefusal(null);
        return current;
      } catch (err) {
        const r = refusalOf(err);
        if (r) setRefusal(r);
        else if (isFinal(err)) stopped = true;
        else {
          failures += 1;
          retryAt = now() + Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS);
        }
        if (forced) throw err;
        return current;
      } finally {
        inFlight = null;
      }
    })();
    inFlight = p;
    return p;
  };

  return {
    async getAuthToken(request) {
      if (!current) throw new Error('stage token not yet available; the call has not joined');
      if (request?.forceRefresh) {
        if (!opts.canRefresh()) return current;
        if (inFlight) await inFlight.catch(() => undefined);
        return run(true);
      }
      if (!opts.canRefresh() || refusal || stopped) return current;
      const left = jwtSecondsRemaining(current, new Date(now()));
      // An opaque (non-JWT) token has no expiry to watch.
      if (left === null || left > threshold) return current;
      if (inFlight) return inFlight;
      if (now() < retryAt) return current;
      return run(false);
    },
    setToken(token) {
      if (!token || token === current) return;
      current = token;
      stopped = false;
      failures = 0;
      retryAt = 0;
      setRefusal(null);
    },
    refusal: () => refusal,
  };
}
