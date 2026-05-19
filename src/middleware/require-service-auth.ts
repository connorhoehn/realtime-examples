// src/middleware/require-service-auth.ts
//
// Service-auth gate for the gateway's internal HTTP surface (today: only
// /internal/postmortem). Wraps `@connorhoehn/service-runtime#verifyEnvelope`
// in a raw-http-compatible helper — the gateway is plain `http.createServer`,
// not Express, so we expose a single async `requireServiceAuth(req, res, opts)`
// that returns `true` on accept (caller proceeds with the handler) and `false`
// on reject (this helper has already written the 401 / 503 response).
//
// Posture matrix:
//   - SERVICE_AUTH_SECRET unset + NODE_ENV !== 'production'  → log warning,
//     allow through (matches the previous open-by-default posture).
//   - SERVICE_AUTH_SECRET unset + NODE_ENV === 'production'  → 503; the route
//     refuses to mount. Production must opt in explicitly.
//   - SERVICE_AUTH_SECRET set                                → verify the
//     `X-Service-Auth` header against the request body (raw if present, '' for
//     bodyless GET). Reject malformed / stale / unknown-service / bad-MAC with
//     401 `{ error: 'unauthorized', code: 'AUTH_FAILED' }`.
//
// On success we stash `{ service, signedAt }` on `req.serviceContext` so the
// downstream handler (and access logs) can attribute the call.

import * as http from 'http';
import { verifyEnvelope, SERVICE_AUTH_HEADER } from '@connorhoehn/service-runtime';

export interface ServiceAuthEnv {
    SERVICE_AUTH_SECRET?: string;
    SERVICE_AUTH_ALLOWED_SERVICES?: string;
    NODE_ENV?: string;
}

export interface ServiceAuthOpts {
    env?: ServiceAuthEnv;
    logger?: { warn?: (...args: any[]) => void; error?: (...args: any[]) => void; info?: (...args: any[]) => void } | null;
    /** Inject a body reader (tests). Default reads the raw request stream. */
    readBody?: (req: http.IncomingMessage) => Promise<string>;
    /** Override clock (tests). */
    nowMs?: number;
}

const DEFAULT_ALLOWED = ['orchestrator', 'oncall-cli'];

function writeJson(res: http.ServerResponse, status: number, body: any): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

async function readRequestBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

/**
 * Gate an inbound request behind a service-auth envelope.
 *
 * @returns true if the caller should continue to the underlying handler,
 *          false if this helper has already written a 401 or 503 response.
 */
export async function requireServiceAuth(
    req: http.IncomingMessage & { serviceContext?: { service: string; signedAt: number } },
    res: http.ServerResponse,
    opts: ServiceAuthOpts = {},
): Promise<boolean> {
    const env = opts.env ?? (process.env as ServiceAuthEnv);
    const logger = opts.logger || null;
    const secret = env.SERVICE_AUTH_SECRET?.trim();
    const isProd = env.NODE_ENV === 'production';

    if (!secret) {
        if (isProd) {
            // Refuse to mount the route at all in prod when unconfigured.
            writeJson(res, 503, {
                error: 'service_unavailable',
                code: 'AUTH_NOT_CONFIGURED',
                message: 'SERVICE_AUTH_SECRET unset in production',
            });
            return false;
        }
        if (logger?.warn) {
            logger.warn('[service-auth] SERVICE_AUTH_SECRET unset — allowing dev request through unauthenticated', {
                path: req.url,
            });
        }
        return true;
    }

    const allowedRaw = env.SERVICE_AUTH_ALLOWED_SERVICES?.trim();
    const allowedServices = allowedRaw
        ? allowedRaw.split(',').map((s) => s.trim()).filter(Boolean)
        : DEFAULT_ALLOWED;
    if (allowedServices.length === 0) {
        writeJson(res, 503, {
            error: 'service_unavailable',
            code: 'AUTH_NOT_CONFIGURED',
            message: 'SERVICE_AUTH_ALLOWED_SERVICES is empty',
        });
        return false;
    }

    // Header names are case-insensitive over the wire; node lowercases them
    // on `req.headers`.
    const header = req.headers[SERVICE_AUTH_HEADER.toLowerCase()];
    const headerValue = Array.isArray(header) ? header[0] : header;
    if (!headerValue) {
        writeJson(res, 401, { error: 'unauthorized', code: 'AUTH_FAILED', reason: 'missing-header' });
        return false;
    }

    let body = '';
    try {
        body = await (opts.readBody ?? readRequestBody)(req);
    } catch (err: any) {
        if (logger?.warn) {
            logger.warn('[service-auth] failed to read request body for signature', {
                error: err && err.message,
            });
        }
        writeJson(res, 400, { error: 'bad_request', code: 'BODY_READ_FAILED' });
        return false;
    }

    const verdict = verifyEnvelope(headerValue, {
        secret,
        allowedServices,
        payload: body,
        ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
    });
    if (!verdict.ok) {
        // Narrow the result so the `reason` field is accessible.
        const reason = verdict.reason;
        if (logger?.warn) {
            logger.warn('[service-auth] envelope verification failed', {
                reason,
                path: req.url,
            });
        }
        writeJson(res, 401, { error: 'unauthorized', code: 'AUTH_FAILED', reason });
        return false;
    }

    // Parse `signedAt` out of the wire format (`v1.<svc>.<unixSec>.<mac>`)
    // so handlers / access logs can attribute the call. The verifier already
    // confirmed the format, so this split is safe.
    const parts = headerValue.split('.');
    const signedAt = Number(parts[2]) * 1000;
    req.serviceContext = { service: verdict.serviceId, signedAt };
    return true;
}

// Re-export the canonical header name so server.ts has one place to import from.
export { SERVICE_AUTH_HEADER };
