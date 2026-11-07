// src/core/token-expiry.ts
//
// A socket lives no longer than its token. The upgrade verifies the token
// once (jwt.verify refuses one already expired); after that only a heartbeat
// followed, so a socket opened a minute before expiry stayed authenticated
// for as long as it stayed open, and token lifetime is the only revocation a
// live socket has (aws-agentcore next-steps section 8, decision 2d).
//
// The gateway's ws handler closes the socket with 4001 once the token's
// `exp` plus a grace (default 30 s, WS_TOKEN_EXPIRY_GRACE_MS) has passed,
// after an AUTH_TOKEN_EXPIRED error frame the frontend already answers with a
// token refresh and reconnect. A context with no numeric `exp` (SKIP_AUTH
// dev identities) is never closed this way.

export const TOKEN_EXPIRED_CLOSE_CODE = 4001;
export const DEFAULT_TOKEN_EXPIRY_GRACE_MS = 30_000;
/** setTimeout's ceiling; a longer wait is re-armed when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** WS_TOKEN_EXPIRY_GRACE_MS, a non-negative integer; anything else is the default. */
export function tokenExpiryGraceMs(env: Record<string, string | undefined> = process.env): number {
    const raw = env.WS_TOKEN_EXPIRY_GRACE_MS;
    if (raw === undefined || raw.trim() === '') return DEFAULT_TOKEN_EXPIRY_GRACE_MS;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : DEFAULT_TOKEN_EXPIRY_GRACE_MS;
}

/** The token's expiry in epoch ms, from the JWT `exp` claim (seconds). Null without one. */
export function tokenExpiresAtMs(userContext: { exp?: unknown } | null | undefined): number | null {
    const exp = userContext?.exp;
    return typeof exp === 'number' && Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
}

interface ClosableSocket {
    readyState: number;
    send(data: string): void;
    close(code?: number, reason?: string): void;
}

export interface TokenExpiryOptions {
    graceMs?: number;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => any;
    clearTimer?: (handle: any) => void;
    onExpire?: (info: { expiresAt: number; closedAt: number }) => void;
}

/**
 * Close `ws` with 4001 when the token's exp + grace passes. Returns a cancel
 * function for the socket's close path. A token already past exp + grace
 * closes the socket now.
 */
export function scheduleTokenExpiryClose(
    ws: ClosableSocket,
    userContext: { exp?: unknown } | null | undefined,
    opts: TokenExpiryOptions = {},
): () => void {
    const expiresAt = tokenExpiresAtMs(userContext);
    if (expiresAt === null) return () => {};
    const graceMs = opts.graceMs ?? DEFAULT_TOKEN_EXPIRY_GRACE_MS;
    const now = opts.now ?? Date.now;
    const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => {
        const t = setTimeout(fn, ms);
        if (typeof (t as any)?.unref === 'function') (t as any).unref();
        return t;
    });
    const clearTimer = opts.clearTimer ?? ((h: any) => clearTimeout(h));
    const deadline = expiresAt + graceMs;
    let handle: any = null;
    let done = false;

    const fire = () => {
        handle = null;
        if (done) return;
        const remaining = deadline - now();
        if (remaining > 0) { arm(remaining); return; }
        done = true;
        opts.onExpire?.({ expiresAt, closedAt: now() });
        if (ws.readyState !== 1) return;
        const message = 'Your token expired; reconnect with a fresh one';
        try {
            ws.send(JSON.stringify({
                type: 'error',
                code: 'AUTH_TOKEN_EXPIRED',
                message,
                error: { code: 'AUTH_TOKEN_EXPIRED', message, timestamp: new Date(now()).toISOString() },
            }));
        } catch { /* closing anyway */ }
        try { ws.close(TOKEN_EXPIRED_CLOSE_CODE, 'TOKEN_EXPIRED'); } catch { /* already closing */ }
    };
    const arm = (ms: number) => { handle = setTimer(fire, Math.min(ms, MAX_TIMER_MS)); };

    if (deadline - now() <= 0) fire();
    else arm(deadline - now());

    return () => {
        done = true;
        if (handle !== null) { clearTimer(handle); handle = null; }
    };
}
