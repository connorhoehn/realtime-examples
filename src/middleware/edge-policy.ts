// src/middleware/edge-policy.ts
//
// Security review 2026-11-07, package 17: what the gateway trusts about the
// network edge.
//
// Origin. ALLOWED_ORIGINS defaulted to `*` and was never checked on the
// websocket upgrade, and every /api/* response echoed any Origin with
// Access-Control-Allow-Credentials. Now:
//   - ALLOWED_ORIGINS (comma-separated, exact `scheme://host[:port]`) is the
//     browser allowlist; `*` allows any origin, never with credentials;
//   - unset allows no browser origin, except http(s)://localhost and
//     127.0.0.1 on any port when INSECURE_DEV_MODE=true;
//   - a request with no Origin header is not a browser and passes this check
//     (it still has to authenticate) — the check exists to stop a page on
//     another site from opening a socket with the victim's credentials.
//
// Client IP. Behind a load balancer `socket.remoteAddress` is the balancer,
// so the per-IP connection cap counted every client as one. With
// TRUSTED_PROXY_HOPS=N the client is the address the outermost trusted proxy
// appended to X-Forwarded-For (N entries from the right); anything to its left
// is client-supplied and ignored. Unset or 0: the header is ignored.

import { insecureDevMode } from './skip-auth-guard';

export type OriginPolicy =
    | { kind: 'any' }
    | { kind: 'list'; origins: Set<string>; devLocalhost: boolean };

const DEV_LOCALHOST = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

export function resolveOriginPolicy(env: Record<string, string | undefined> = process.env): OriginPolicy {
    const entries = (env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
    if (entries.includes('*') && insecureDevMode(env as NodeJS.ProcessEnv)) return { kind: 'any' };
    return {
        kind: 'list',
        origins: new Set(entries.map((o) => o.replace(/\/+$/, '').toLowerCase())),
        devLocalhost: entries.length === 0 && insecureDevMode(env as NodeJS.ProcessEnv),
    };
}

export function isOriginAllowed(origin: string | undefined | null, policy: OriginPolicy): boolean {
    if (origin === undefined || origin === null || origin === '') return true;
    if (policy.kind === 'any') return true;
    const o = origin.trim().replace(/\/+$/, '').toLowerCase();
    if (policy.origins.has(o)) return true;
    return policy.devLocalhost && DEV_LOCALHOST.test(o);
}

function originOf(req: { headers?: Record<string, any> }): string | undefined {
    const h = req.headers ?? {};
    const v = h.origin ?? h.Origin;
    return typeof v === 'string' ? v : undefined;
}

/**
 * CORS headers for a browser-facing route. An allowed origin is echoed (with
 * credentials when it is explicitly listed); a disallowed one gets no
 * Access-Control-Allow-Origin at all, so the browser withholds the response.
 */
export function corsHeadersFor(
    origin: string | undefined,
    policy: OriginPolicy,
    methods: string,
    allowHeaders: string,
): Record<string, string> {
    const headers: Record<string, string> = {
        'Access-Control-Allow-Methods': methods,
        'Access-Control-Allow-Headers': allowHeaders,
        'Vary': 'Origin',
    };
    if (!origin) return headers;
    if (policy.kind === 'any') {
        headers['Access-Control-Allow-Origin'] = '*';
    } else if (isOriginAllowed(origin, policy)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Credentials'] = 'true';
    }
    return headers;
}

/** corsHeadersFor, read off the request. */
export function corsHeadersForRequest(req: { headers?: Record<string, any> }, policy: OriginPolicy, methods: string, allowHeaders: string): Record<string, string> {
    return corsHeadersFor(originOf(req), policy, methods, allowHeaders);
}

/**
 * On a websocket upgrade from a disallowed Origin, answer 403 and destroy the
 * socket. Returns true when it refused (the caller stops there).
 */
export function rejectDisallowedOriginUpgrade(
    req: { headers?: Record<string, any> },
    socket: { write(data: string): unknown; destroy(): unknown },
    policy: OriginPolicy,
    logger?: { warn?(...a: any[]): void },
): boolean {
    const origin = originOf(req);
    if (isOriginAllowed(origin, policy)) return false;
    logger?.warn?.('WebSocket upgrade refused - origin not allowed', { origin });
    const body = JSON.stringify({ code: 'ORIGIN_NOT_ALLOWED', message: 'Origin not allowed' });
    try {
        socket.write([
            'HTTP/1.1 403 Forbidden',
            'Content-Type: application/json',
            `Content-Length: ${Buffer.byteLength(body)}`,
            'Connection: close',
            '',
            body,
        ].join('\r\n'));
    } finally {
        socket.destroy();
    }
    return true;
}

export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
    const n = parseInt(env.TRUSTED_PROXY_HOPS ?? '', 10);
    return Number.isFinite(n) && n > 0 ? Math.min(n, 10) : 0;
}

/** The client's address: the trusted proxy's X-Forwarded-For entry, else the socket peer. */
export function clientIpOf(
    req: { socket?: { remoteAddress?: string | null }; headers?: Record<string, any> },
    env: Record<string, string | undefined> = process.env,
): string {
    const peer = req.socket?.remoteAddress ?? 'unknown';
    const hops = trustedProxyHops(env);
    if (hops === 0) return peer;
    const raw = req.headers?.['x-forwarded-for'];
    const header = Array.isArray(raw) ? raw.join(',') : typeof raw === 'string' ? raw : '';
    const entries = header.split(',').map((e) => e.trim()).filter(Boolean);
    if (entries.length < hops) return peer;
    return entries[entries.length - hops] || peer;
}
