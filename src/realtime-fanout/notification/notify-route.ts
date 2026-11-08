// src/realtime-fanout/notification/notify-route.ts
//
// Authed HTTP producer surface for the notification service:
//
//   POST /api/notify
//   Body: { userId: string, notification: NotificationInput }
//      or { userIds: string[], notification: NotificationInput }  (fan-out)
//
// This is the FIRST real producer so the service isn't dead code: it lets
// platform-api / operators push notifications without an in-process import.
// Service-to-service auth (X-Service-Auth HMAC envelope) is applied by the
// caller in server.ts via `guardServiceAuthRawHttp`, exactly like the
// /internal/postmortem route — this handler assumes the request is already
// authenticated and focuses on body validation + dispatch. Callers sign a
// request-bound envelope (service-runtime 0.7 `createServiceRequestHeaders`,
// audience 'realtime-gateway', bound to POST /api/notify and the exact body);
// a body-only envelope is refused since gateway 0.2.8.
//
// FOLLOW-UP (noted, not built this wave): wire concrete producers — chat
// @-mention detection, approval-requested/-resolved transitions, file-scan
// results — to call NotificationService.notifyUser directly in-process. The
// HTTP route is the cross-service escape hatch; in-process callers should
// prefer the direct method (no auth round-trip, no JSON re-encode).

import type * as http from 'http';
import type { NotificationInput } from './types';

const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;
const MAX_BODY_BYTES = 64 * 1024; // 64KB — same bound as the WS payload cap.

// Field bounds for the notification surfaced to a user's device.
const MAX_TITLE_LEN = 200;
const MAX_BODY_TEXT_LEN = 2000;
const MAX_LABEL_LEN = 80;
const MAX_HREF_LEN = 2048;
const MAX_EVENT_LEN = 128;
// Payload is opaque to the gateway — cap its serialized size + nesting so a
// caller can't push a multi-MB / deeply-nested blob through to clients.
const MAX_PAYLOAD_BYTES = 8 * 1024;
const MAX_PAYLOAD_DEPTH = 5;

/**
 * Sanitize the optional CTA. action.href is rendered as a clickable link, so it
 * is the phishing/redirect vector — we allow ONLY http(s) absolute URLs or
 * app-relative paths and DROP anything else (javascript:, data:, vbscript:,
 * mailto:-with-tricks, protocol-relative //evil, etc.). Labels + event names
 * are length-bounded plain strings. Returns undefined when nothing usable
 * remains (so we don't emit an empty action object).
 */
function sanitizeAction(
    raw: unknown,
): { label: string; href?: string; onClickEvent?: string } | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const a = raw as Record<string, unknown>;
    const label = typeof a.label === 'string' ? a.label.slice(0, MAX_LABEL_LEN) : '';
    if (!label) return undefined; // a CTA with no label is not renderable

    const out: { label: string; href?: string; onClickEvent?: string } = { label };

    if (typeof a.href === 'string' && a.href.length <= MAX_HREF_LEN) {
        const href = a.href.trim();
        if (isSafeHref(href)) out.href = href;
        // unsafe scheme → dropped (action still renders as a no-link button)
    }
    if (typeof a.onClickEvent === 'string' && a.onClickEvent) {
        out.onClickEvent = a.onClickEvent.slice(0, MAX_EVENT_LEN);
    }
    return out;
}

/** Allow http(s) absolute URLs and same-app relative paths only. */
function isSafeHref(href: string): boolean {
    if (!href) return false;
    // Protocol-relative (//host) escapes the origin — reject.
    if (href.startsWith('//')) return false;
    // App-relative path (single leading slash) is safe.
    if (href.startsWith('/')) return true;
    // Anything with a scheme: only http/https.
    const schemeMatch = href.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    if (schemeMatch) {
        const scheme = schemeMatch[1]!.toLowerCase();
        return scheme === 'http' || scheme === 'https';
    }
    // No scheme, no leading slash (e.g. "foo/bar" or "#anchor") — treat as a
    // relative reference, which is safe.
    return true;
}

/**
 * Bound the opaque payload: reject (drop) when it serializes over the byte cap
 * or nests deeper than the depth cap. Returns the original object when within
 * bounds, else undefined (the notification is still delivered, just without the
 * oversized payload).
 */
function sanitizePayload(raw: unknown): Record<string, unknown> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    if (depthOf(raw) > MAX_PAYLOAD_DEPTH) return undefined;
    let bytes: number;
    try {
        bytes = Buffer.byteLength(JSON.stringify(raw));
    } catch {
        return undefined; // unserializable (cycles etc.)
    }
    if (bytes > MAX_PAYLOAD_BYTES) return undefined;
    return raw as Record<string, unknown>;
}

/** Max nesting depth of a JSON-ish value. */
function depthOf(value: unknown, seen: Set<unknown> = new Set()): number {
    if (!value || typeof value !== 'object') return 0;
    if (seen.has(value)) return Infinity; // cycle
    seen.add(value);
    let max = 0;
    for (const v of Object.values(value as Record<string, unknown>)) {
        const d = depthOf(v, seen);
        if (d > max) max = d;
    }
    seen.delete(value);
    return max + 1;
}

/** The slice of NotificationService this route needs. */
export interface NotifyRouteService {
    notifyUser(
        userId: string,
        input: NotificationInput,
    ): Promise<{ record: { id: string }; delivered: number }>;
}

export interface NotifyRouteLogger {
    warn(message: string, meta?: Record<string, unknown>): void;
    error(message: string, meta?: Record<string, unknown>): void;
}

export interface NotifyRouteDeps {
    service: NotifyRouteService | null;
    logger: NotifyRouteLogger;
}

/** True when this request is the notify route (method + path). */
export function isNotifyRoute(method: string | undefined, pathOnly: string): boolean {
    return (method === 'POST' || method === 'OPTIONS') && pathOnly === '/api/notify';
}

/**
 * Handle `POST /api/notify`. Assumes service-auth has already passed. Reads
 * the JSON body, validates it, and fans the notification out to one or more
 * users via `service.notifyUser`. Always responds; never throws.
 */
export async function handleNotifyRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    deps: NotifyRouteDeps,
): Promise<void> {
    // CORS/preflight parity with the other browser-adjacent routes. The
    // route is service-auth gated so this is mostly for symmetry.
    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-Service-Auth, Authorization',
        });
        res.end();
        return;
    }

    if (!deps.service) {
        writeJson(res, 503, { error: { code: 'SERVICE_UNAVAILABLE', message: 'notification service not enabled' } });
        return;
    }

    let bodyRaw: string;
    let tooLarge = false;
    try {
        const r = await readJsonBody(req);
        bodyRaw = r.raw;
        tooLarge = r.tooLarge;
    } catch (err: any) {
        deps.logger.warn('[notify-route] body read failed', { errorMessage: err?.message ?? String(err) });
        writeJson(res, 400, { error: { code: 'BAD_REQUEST', message: 'failed to read request body' } });
        return;
    }
    if (tooLarge) {
        writeJson(res, 413, { error: { code: 'PAYLOAD_TOO_LARGE', message: `body exceeds ${MAX_BODY_BYTES} bytes` } });
        return;
    }

    let body: any;
    try {
        body = bodyRaw.length > 0 ? JSON.parse(bodyRaw) : null;
    } catch {
        writeJson(res, 400, { error: { code: 'INVALID_JSON', message: 'request body is not valid JSON' } });
        return;
    }
    if (!body || typeof body !== 'object') {
        writeJson(res, 400, { error: { code: 'INVALID_BODY', message: 'expected a JSON object body' } });
        return;
    }

    // Resolve target users: `userId` (single) or `userIds` (array).
    const userIds = resolveUserIds(body);
    if (userIds.length === 0) {
        writeJson(res, 400, { error: { code: 'MISSING_USER', message: 'userId or non-empty userIds[] is required' } });
        return;
    }

    const notification = body.notification;
    if (!notification || typeof notification !== 'object' || typeof notification.title !== 'string' || !notification.title) {
        writeJson(res, 400, { error: { code: 'INVALID_NOTIFICATION', message: 'notification.title is required' } });
        return;
    }

    // A notification carries a client-side `action` (a CTA the recipient's app
    // renders as a button/link) + an arbitrary `payload`. The HTTP producer is
    // a cross-service escape hatch, so a compromised/over-broad caller could
    // push a notification whose action.href points at a phishing site, whose
    // onClickEvent triggers an arbitrary in-app event, or whose payload is
    // huge. We BOUND + SANITIZE both before they reach a user's device. (The
    // recipient set is already constrained: only the explicitly-listed userIds
    // are notified — no broadcast/wildcard — and the route is service-auth
    // gated.)
    const sanitizedAction = sanitizeAction(notification.action);
    const sanitizedPayload = sanitizePayload(notification.payload);

    const input: NotificationInput = {
        type: typeof notification.type === 'string' ? notification.type.slice(0, 64) : 'system',
        title: String(notification.title).slice(0, MAX_TITLE_LEN),
        ...(typeof notification.id === 'string' ? { id: notification.id.slice(0, 128) } : {}),
        ...(typeof notification.body === 'string' ? { body: notification.body.slice(0, MAX_BODY_TEXT_LEN) } : {}),
        ...(typeof notification.timestamp === 'string' ? { timestamp: notification.timestamp.slice(0, 64) } : {}),
        ...(typeof notification.channel === 'string' ? { channel: notification.channel.slice(0, 128) } : {}),
        ...(sanitizedPayload !== undefined ? { payload: sanitizedPayload } : {}),
        ...(sanitizedAction !== undefined ? { action: sanitizedAction } : {}),
    };

    const results: Array<{ userId: string; id: string; delivered: number }> = [];
    for (const userId of userIds) {
        try {
            const { record, delivered } = await deps.service.notifyUser(userId, input);
            results.push({ userId, id: record.id, delivered });
        } catch (err: any) {
            deps.logger.error('[notify-route] notifyUser failed', {
                userId,
                errorMessage: err?.message ?? String(err),
            });
            // Continue fanning out to the rest; report partial below.
        }
    }

    if (results.length === 0) {
        writeJson(res, 500, { error: { code: 'DELIVERY_FAILED', message: 'no notifications were delivered' } });
        return;
    }

    writeJson(res, 202, {
        accepted: results.length,
        requested: userIds.length,
        results,
    });
}

function resolveUserIds(body: any): string[] {
    if (typeof body.userId === 'string' && body.userId) return [body.userId];
    if (Array.isArray(body.userIds)) {
        return body.userIds.filter((u: unknown): u is string => typeof u === 'string' && u.length > 0);
    }
    return [];
}

function writeJson(res: http.ServerResponse, status: number, payload: unknown): void {
    try {
        res.writeHead(status, JSON_HEADERS);
        res.end(JSON.stringify(payload));
    } catch {
        /* connection already closed */
    }
}

function readJsonBody(req: http.IncomingMessage): Promise<{ raw: string; tooLarge: boolean }> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let received = 0;
        let tooLarge = false;
        req.on('data', (chunk: Buffer) => {
            if (tooLarge) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            received += buf.length;
            if (received > MAX_BODY_BYTES) {
                tooLarge = true;
                return;
            }
            chunks.push(buf);
        });
        req.on('end', () => resolve({ raw: Buffer.concat(chunks).toString('utf8'), tooLarge }));
        req.on('error', reject);
    });
}
