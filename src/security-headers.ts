// Response security headers for the gateway's HTTP surface (fix package 20).
// Hand-set (no helmet dependency): the surface is JSON plus the legacy static
// demo, so the set is small. Uses setHeader so later writeHead calls merge.

import type { IncomingMessage, ServerResponse } from 'http';

/** JSON/API responses: nothing may load or frame. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

/** The static demo pages the gateway still serves from `public/`. */
export const STATIC_HTML_CSP =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self' blob:; " +
    "connect-src 'self' ws: wss:; frame-ancestors 'none'";

export function applySecurityHeaders(
    req: Pick<IncomingMessage, 'headers'> & { socket?: { encrypted?: boolean } },
    res: Pick<ServerResponse, 'setHeader'> & Partial<Pick<ServerResponse, 'removeHeader'>>,
): void {
    res.removeHeader?.('X-Powered-By');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', API_CSP);
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const trusted = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY ?? '');
    const fwd = String(req.headers?.['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
    if (req.socket?.encrypted || (trusted && fwd === 'https')) {
        res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
}
