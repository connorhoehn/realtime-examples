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
// caller in server.ts via `requireServiceAuthRawHttp`, exactly like the
// /internal/postmortem route — this handler assumes the request is already
// authenticated and focuses on body validation + dispatch.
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

    const input: NotificationInput = {
        type: typeof notification.type === 'string' ? notification.type : 'system',
        title: notification.title,
        ...(typeof notification.id === 'string' ? { id: notification.id } : {}),
        ...(typeof notification.body === 'string' ? { body: notification.body } : {}),
        ...(typeof notification.timestamp === 'string' ? { timestamp: notification.timestamp } : {}),
        ...(typeof notification.channel === 'string' ? { channel: notification.channel } : {}),
        ...(notification.payload && typeof notification.payload === 'object' ? { payload: notification.payload } : {}),
        ...(notification.action && typeof notification.action === 'object' ? { action: notification.action } : {}),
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
