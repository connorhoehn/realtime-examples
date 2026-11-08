// src/middleware/service-auth-guard.ts
//
// Gateway-side FAIL-CLOSED wrapper around service-runtime's
// `requireServiceAuthRawHttp`.
//
// THE BLAST RADIUS WE'RE CLOSING
// ------------------------------
// `requireServiceAuthRawHttp` (in @connorhoehn/service-runtime, a node_modules
// dep we don't edit) implements a dev-convenience posture: when
// SERVICE_AUTH_SECRET is unset AND NODE_ENV !== 'production', it logs a warning
// and PASSES THE REQUEST THROUGH unauthenticated. Every gateway server-to-server
// route is gated by it:
//
//   POST /api/channels/:id/messages   (channel publish — write)
//   POST /api/notify                  (push arbitrary notifications to users)
//   GET  /internal/postmortem         (incident dump)
//   GET  /api/capabilities | /api/feature-flags | history reads
//
// So a single missing env var silently opens all of them — in any non-prod
// posture (staging, CI, a misconfigured prod that reports NODE_ENV!=production,
// a laptop bound to a routable interface). That's a config-omission →
// full-unauth blast radius.
//
// THE MITIGATION
// --------------
// The gateway must NOT silently inherit the open pass-through. This wrapper
// makes the open posture an EXPLICIT, LOUD opt-in:
//
//   - SERVICE_AUTH_SECRET set                  → normal HMAC verification (lib).
//   - secret unset + SERVICE_AUTH_DEV_OPEN=true → open pass-through, with a
//                                                 one-time loud warning. This is
//                                                 the only way to get the
//                                                 unauthenticated dev behavior.
//   - secret unset + opt-in NOT set            → FAIL CLOSED: every request
//                                                 503s before the handler runs.
//
// i.e. you can no longer get an unauthenticated gateway by FORGETTING to set a
// secret — you have to deliberately set SERVICE_AUTH_DEV_OPEN=true. Local-dev
// (Tilt/SKIP_AUTH) sets it explicitly; everything else fails closed.

import type { IncomingMessage, ServerResponse } from 'http';
import { requireServiceAuthRawHttp } from '@connorhoehn/service-runtime';
import { serviceAuthDevOpen } from './skip-auth-guard';

type RawHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

interface GuardLogger {
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    info?: (...args: unknown[]) => void;
}

export interface ServiceAuthGuardOptions {
    /** Allow-list of accepted service IDs (passed straight to the lib). */
    allowedServices?: string[];
    logger?: GuardLogger;
    /** Inject a body reader (tests + the api-routes buffered-body path). */
    readBody?: (req: IncomingMessage) => Promise<string>;
    /** Env override for tests. Defaults to process.env. */
    env?: NodeJS.ProcessEnv;
}

// One-time warning de-dupe so the open-posture log doesn't spam every request.
let _warnedOpen = false;
/** Test-only: reset the one-time warning latch. */
export function _resetServiceAuthGuardWarning(): void {
    _warnedOpen = false;
}

/**
 * True when the gateway is allowed to serve service-auth routes WITHOUT a
 * secret (the explicit dev-open opt-in). Pure function so call sites + tests
 * can reason about posture without constructing a handler.
 */
export function isServiceAuthDevOpen(env: NodeJS.ProcessEnv = process.env): boolean {
    return serviceAuthDevOpen(env);
}

function write503(res: ServerResponse): void {
    try {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        // Top-level `code` mirrors the lib's error envelope shape
        // (`{ error, code }`) so callers see a consistent contract.
        res.end(JSON.stringify({
            error: 'service_unavailable',
            code: 'SERVICE_AUTH_NOT_CONFIGURED',
            message: 'service authentication is not configured (set SERVICE_AUTH_SECRET, '
                + 'or SERVICE_AUTH_DEV_OPEN=true to explicitly allow unauthenticated dev access)',
        }));
    } catch {
        /* connection already gone */
    }
}

/**
 * Wrap a raw-http handler in the fail-closed service-auth gate. Drop-in
 * replacement for `requireServiceAuthRawHttp(handler, { secret, ... })` at the
 * gateway's call sites — but reads the secret + opt-in itself so the open
 * pass-through can never be entered silently.
 *
 * The returned wrapper is cheap to construct, so (matching the existing call
 * sites) it may be built per-request to pick up live env changes.
 */
export function guardServiceAuthRawHttp(
    handler: RawHandler,
    opts: ServiceAuthGuardOptions = {},
): (req: IncomingMessage, res: ServerResponse) => void {
    const env = opts.env ?? process.env;
    const secret = (env.SERVICE_AUTH_SECRET || '').trim() || undefined;
    const logger = opts.logger;

    // No secret: only proceed if the operator explicitly opted into the open
    // dev posture. Otherwise refuse every request before the lib (and thus the
    // handler) is ever reached.
    if (!secret && !isServiceAuthDevOpen(env)) {
        return (_req: IncomingMessage, res: ServerResponse): void => {
            logger?.error?.(
                '[service-auth-guard] refusing request: SERVICE_AUTH_SECRET is unset and '
                + 'SERVICE_AUTH_DEV_OPEN is not "true" — failing closed (503). Set a secret '
                + 'for real auth, or SERVICE_AUTH_DEV_OPEN=true for local-dev open access.',
            );
            write503(res);
        };
    }

    if (!secret && !_warnedOpen) {
        _warnedOpen = true;
        logger?.warn?.(
            '[service-auth-guard] SERVICE_AUTH_DEV_OPEN=true with no SERVICE_AUTH_SECRET — '
            + 'service-to-service routes (channel publish, /api/notify, /internal/postmortem, '
            + 'capability/feature-flag reads) are UNAUTHENTICATED. Dev-only; never in shared/prod.',
        );
    }

    // Hand off to the lib with the (possibly undefined) secret. When the secret
    // IS set this is normal HMAC verification; when it's unset we've already
    // confirmed the explicit opt-in above, so the lib's open pass-through is now
    // a deliberate posture rather than a silent default.
    return requireServiceAuthRawHttp(handler, {
        // service-runtime 0.7.x: the MAC covers the audience, the method, the
        // exact path-and-query and the body (`createServiceRequestHeaders` /
        // `signServiceRequest` with audience 'realtime-gateway'). Body-only
        // envelopes are refused since gateway 0.2.8: `legacyBodyOnly` is off.
        audience: 'realtime-gateway',
        legacyBodyOnly: false,
        // The explicit dev-open posture (INSECURE_DEV_MODE + SERVICE_AUTH_DEV_OPEN)
        // is the lib's `disabled`; it only matters when there is no secret.
        ...(!secret ? { disabled: true } : {}),
        ...(secret ? { secret } : {}),
        ...(opts.allowedServices ? { allowedServices: opts.allowedServices } : {}),
        ...(logger ? { logger } : {}),
        ...(opts.readBody ? { readBody: opts.readBody } : {}),
    });
}
