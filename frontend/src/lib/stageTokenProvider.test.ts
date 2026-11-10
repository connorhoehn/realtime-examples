// frontend/src/lib/stageTokenProvider.test.ts
//
// The token provider every call surface hands lvs-client. Three jobs:
// keep a long call alive past the 1-hour stage-token expiry, honour
// lvs-client's `{ forceRefresh: true }` after a publish grant (the grant only
// takes effect through a freshly minted token), and treat platform-api's
// "never" answers (409 role-locked, 403 publish_revoked) as a state the user
// is told about rather than something to retry on every request.

import { describe, it, expect, vi } from 'vitest';
import { createStageTokenProvider, type StageTokenRefusal } from './stageTokenProvider';
import { VideoSessionApiError } from '../components/hangout/lvs-port/gatewayApi';

/** An unsigned JWT whose `exp` is `secondsFromNow` after `nowMs`. */
function jwt(nowMs: number, secondsFromNow: number, tag = 'x'): string {
  const enc = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${enc({ alg: 'none' })}.${enc({ exp: Math.floor(nowMs / 1000) + secondsFromNow, tag })}.sig`;
}

const NOW = 1_800_000_000_000;

function refusal(status: number, body: { code: 'role-locked' | 'publish-revoked'; message: string }) {
  return new VideoSessionApiError({ status, code: body.code, message: body.message, ...(body.code === 'publish-revoked' ? { reason: 'publish_revoked' } : {}) });
}

function setup(initial: string, refresh = vi.fn<() => Promise<string>>()) {
  const refusals: Array<StageTokenRefusal | null> = [];
  let now = NOW;
  const provider = createStageTokenProvider({
    initialToken: initial,
    refresh,
    canRefresh: () => true,
    onRefusal: (r) => refusals.push(r),
    now: () => now,
  });
  return { provider, refresh, refusals, advance: (ms: number) => { now += ms; } };
}

describe('createStageTokenProvider', () => {
  it('serves the join token while it has life left', async () => {
    const tok = jwt(NOW, 3600);
    const { provider, refresh } = setup(tok);
    expect(await provider.getAuthToken()).toBe(tok);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes once a token is close to expiry, and shares one refresh between callers', async () => {
    const old = jwt(NOW, 30);
    const fresh = jwt(NOW, 3600, 'fresh');
    let resolve!: (t: string) => void;
    const refresh = vi.fn(() => new Promise<string>((r) => { resolve = r; }));
    const { provider } = setup(old, refresh);
    const a = provider.getAuthToken();
    const b = provider.getAuthToken();
    resolve(fresh);
    expect(await a).toBe(fresh);
    expect(await b).toBe(fresh);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(await provider.getAuthToken()).toBe(fresh);
  });

  it('forceRefresh refreshes whatever the token has left — the grant path', async () => {
    const tok = jwt(NOW, 3600);
    const promoted = jwt(NOW, 3600, 'publisher');
    const { provider, refresh } = setup(tok, vi.fn().mockResolvedValue(promoted));
    expect(await provider.getAuthToken({ forceRefresh: true, reason: 'publish-granted' })).toBe(promoted);
    expect(refresh).toHaveBeenCalledTimes(1);
    // Every later transport uses the promoted token too.
    expect(await provider.getAuthToken()).toBe(promoted);
  });

  it('a failed forced refresh rejects, so the publish fails instead of using a stale token', async () => {
    const { provider } = setup(jwt(NOW, 3600), vi.fn().mockRejectedValue(new VideoSessionApiError({ status: 502, code: 'unavailable', message: 'down' })));
    await expect(provider.getAuthToken({ forceRefresh: true, reason: 'publish-granted' })).rejects.toThrow('down');
  });

  it('409 role-locked: reported once, never retried, the current token keeps serving', async () => {
    const old = jwt(NOW, 30);
    const err = refusal(409, { code: 'role-locked', message: 'Your role in this call is subscriber; only the host can change it' });
    const { provider, refresh, refusals, advance } = setup(old, vi.fn().mockRejectedValue(err));
    expect(await provider.getAuthToken()).toBe(old);
    advance(120_000);
    expect(await provider.getAuthToken()).toBe(old);
    expect(await provider.getAuthToken()).toBe(old);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refusals).toEqual([{ code: 'role-locked', message: err.message }]);
    expect(provider.refusal()).toEqual({ code: 'role-locked', message: err.message });
  });

  it('403 publish_revoked on a forced refresh: rejects and latches without a retry loop', async () => {
    const err = refusal(403, { code: 'publish-revoked', message: 'Publishing was revoked for this participant' });
    const tok = jwt(NOW, 30);
    const { provider, refresh, refusals } = setup(tok, vi.fn().mockRejectedValue(err));
    await expect(provider.getAuthToken({ forceRefresh: true, reason: 'publish-granted' })).rejects.toBe(err);
    // Ordinary requests (WHEP, stage socket) keep the current token and do not ask again.
    expect(await provider.getAuthToken()).toBe(tok);
    expect(await provider.getAuthToken()).toBe(tok);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refusals).toEqual([{ code: 'publish-revoked', message: err.message }]);
  });

  it('a later grant (forced refresh) clears the refusal when it succeeds', async () => {
    const err = refusal(403, { code: 'publish-revoked', message: 'revoked' });
    const fresh = jwt(NOW, 3600, 'granted');
    const refresh = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce(fresh);
    const { provider, refusals } = setup(jwt(NOW, 30), refresh);
    await expect(provider.getAuthToken({ forceRefresh: true, reason: 'publish-granted' })).rejects.toBe(err);
    expect(await provider.getAuthToken({ forceRefresh: true, reason: 'publish-granted' })).toBe(fresh);
    expect(refusals).toEqual([{ code: 'publish-revoked', message: 'revoked' }, null]);
    expect(provider.refusal()).toBeNull();
  });

  it('an outage backs off instead of hammering platform-api on every request', async () => {
    const old = jwt(NOW, 30);
    const { provider, refresh, advance } = setup(old, vi.fn().mockRejectedValue(new VideoSessionApiError({ status: 503, code: 'unavailable', message: 'down' })));
    expect(await provider.getAuthToken()).toBe(old);
    expect(await provider.getAuthToken()).toBe(old);
    expect(refresh).toHaveBeenCalledTimes(1);
    advance(5_000);
    expect(await provider.getAuthToken()).toBe(old);
    expect(refresh).toHaveBeenCalledTimes(2);
    // Doubled: 10 s now.
    advance(5_000);
    expect(await provider.getAuthToken()).toBe(old);
    expect(refresh).toHaveBeenCalledTimes(2);
    advance(5_000);
    await provider.getAuthToken();
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('a session that is gone (410) stops refreshing silently', async () => {
    const old = jwt(NOW, 30);
    const { provider, refresh, refusals, advance } = setup(old, vi.fn().mockRejectedValue(new VideoSessionApiError({ status: 410, code: 'call-ended', message: 'session ended' })));
    await provider.getAuthToken();
    advance(600_000);
    await provider.getAuthToken();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refusals).toEqual([]);
  });

  it('a new join token resets everything', async () => {
    const err = refusal(409, { code: 'role-locked', message: 'fixed' });
    const { provider, refresh, refusals } = setup(jwt(NOW, 30), vi.fn().mockRejectedValue(err));
    await provider.getAuthToken();
    const rejoined = jwt(NOW, 3600, 'rejoined');
    provider.setToken(rejoined);
    expect(provider.refusal()).toBeNull();
    expect(refusals).toEqual([{ code: 'role-locked', message: 'fixed' }, null]);
    expect(await provider.getAuthToken()).toBe(rejoined);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('without the ids a refresh needs it serves the token as is, even when forced', async () => {
    const tok = jwt(NOW, 10);
    const refresh = vi.fn();
    const provider = createStageTokenProvider({ initialToken: tok, refresh, canRefresh: () => false, now: () => NOW });
    expect(await provider.getAuthToken()).toBe(tok);
    expect(await provider.getAuthToken({ forceRefresh: true, reason: 'publish-granted' })).toBe(tok);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('throws while there is no token at all, rather than handing the SDK an empty one', async () => {
    const provider = createStageTokenProvider({ initialToken: '', refresh: vi.fn(), canRefresh: () => true });
    await expect(provider.getAuthToken()).rejects.toThrow(/not yet available/);
  });
});
