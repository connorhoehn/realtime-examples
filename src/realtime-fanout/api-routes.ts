// src/realtime-fanout/api-routes.ts
//
// HTTP REST surface that mirrors realtime-modules' GatewayProxyClient
// (v0.2.0). Without these routes the proxy-client's publishToChannel /
// getPresence / getChatHistory / getActivityHistory methods 404 against
// a real gateway. See realtime-modules/src/proxy-client/GatewayProxyClient.ts
// for the URL contracts these handlers must honour.
//
// Wire-format contracts (PINNED — clients depend on these shapes):
//
//   POST /api/channels/:id/messages   body { payload: unknown }
//     200 → { delivered: number }   (local WS subscriber count)
//     400 → missing/empty channel id, malformed JSON body, missing payload
//     401 → service-auth failure
//     500 → router error
//
//   GET  /api/presence/:channel
//     200 → { users: PresenceEntry[] }
//     400 → missing/empty channel id
//     401 → service-auth failure
//     500 → presence service error
//
//   GET  /api/chat/:channel/history?limit=N&before=ISO
//     200 → ChatMessage[]
//     400 → missing/empty channel id, invalid limit, invalid before
//     401 → service-auth failure
//     500 → chat service error
//
//   GET  /api/activity/:channel/history?limit=N
//     200 → ActivityEvent[]
//     400 → missing/empty channel id, invalid limit
//     401 → service-auth failure
//     500 → activity service error
//
// Auth: every route is gated behind requireServiceAuth (HMAC envelope via
// X-Service-Auth) — these are server-to-server endpoints, NOT user-facing.
// In dev with SERVICE_AUTH_SECRET unset the gate logs a warning and lets
// the request through (matches /internal/postmortem). In production an
// unset secret 503s before the handler runs.
//
// The handlers are extracted as standalone functions taking an explicit
// `Deps` so test/server/api-routes.test.js can exercise them with stubbed
// services — same hermetic-test pattern as handlePipelineWebhook and
// handlePostmortem. server.ts dispatches by URL shape and provides Deps
// from `this.messageRouter` + `this.services.get(...)`.

import * as http from 'http';
import {
    requireServiceAuthRawHttp,
    writeJson as srWriteJson,
} from '@connorhoehn/service-runtime';
import { withSpan } from 'distributed-core';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB — matches /hooks/pipeline cap

// Preserve the existing `Content-Type: application/json` exactly (no charset
// suffix). The library `writeJson` default is `application/json; charset=utf-8`;
// pinned by tests in adjacent surfaces (see test/postmortem.test.js) so we
// keep the legacy header here too rather than churn the wire format.
const JSON_HEADERS = { 'Content-Type': 'application/json' };

interface ApiRoutesLogger {
    debug?: (...args: any[]) => void;
    info?: (...args: any[]) => void;
    warn?: (...args: any[]) => void;
    error?: (...args: any[]) => void;
}

interface MessageRouterLike {
    sendToChannel(channel: string, message: any, excludeClientId?: string | null): Promise<void> | void;
    getChannelClients(channel: string): string[];
}

interface PresenceServiceLike {
    getChannelPresence(channel: string): any[];
}

interface ChatServiceLike {
    getChannelHistory(channel: string, limit?: number): Promise<any[]>;
}

interface ActivityServiceLike {
    historyStore: { list(channelId: string, limit: number): Promise<any[]> };
}

interface ApiRoutesDeps {
    messageRouter: MessageRouterLike | null;
    presenceService: PresenceServiceLike | null;
    chatService: ChatServiceLike | null;
    activityService: ActivityServiceLike | null;
    logger: ApiRoutesLogger;
}

const DEFAULT_HISTORY_LIMIT = 50;
const MAX_HISTORY_LIMIT = 500;

// Thin wrappers around service-runtime v0.1.29 `writeJson`. We keep these so
// (a) the nested `{ error: { code, message } }` shape pinned by
// test/server/api-routes.test.js stays intact (library `writeError` writes a
// flat `{ error, code, details }`), and (b) every call site stays one-liner
// readable.
function writeJson(res: http.ServerResponse, status: number, body: any): void {
    srWriteJson(res, status, body, { headers: JSON_HEADERS });
}

function writeError(res: http.ServerResponse, status: number, code: string, message: string): void {
    srWriteJson(res, status, { error: { code, message } }, { headers: JSON_HEADERS });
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

/**
 * Parse a positive integer query param. Returns the parsed number, or
 * `null` if absent, or the string `'invalid'` sentinel when present but
 * not a positive integer ≤ MAX_HISTORY_LIMIT. Caller is responsible for
 * 400-ing on `'invalid'`.
 */
function parseLimit(raw: string | undefined): number | null | 'invalid' {
    if (raw === undefined || raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0 || n > MAX_HISTORY_LIMIT) {
        return 'invalid';
    }
    return n;
}

/**
 * Validate a `before` query param as ISO-8601. Returns the original
 * string when valid, `null` when absent, or `'invalid'` sentinel.
 */
function parseBefore(raw: string | undefined): string | null | 'invalid' {
    if (raw === undefined || raw === '') return null;
    const ts = Date.parse(raw);
    if (!Number.isFinite(ts)) return 'invalid';
    return raw;
}

/**
 * Extract the path-parameter segment from `/api/<resource>/<id>/...`.
 * Returns the decoded segment, or `null` if missing/empty. Mirrors the
 * proxy-client which encodeURIComponent's the channel id.
 */
function extractPathParam(urlPathOnly: string, prefix: string, suffix = ''): string | null {
    if (!urlPathOnly.startsWith(prefix)) return null;
    let remainder = urlPathOnly.slice(prefix.length);
    if (suffix) {
        if (!remainder.endsWith(suffix)) return null;
        remainder = remainder.slice(0, -suffix.length);
    }
    if (!remainder) return null;
    let decoded: string;
    try {
        decoded = decodeURIComponent(remainder);
    } catch (_) {
        return null;
    }
    if (!decoded) return null;
    return decoded;
}

/**
 * Route matcher — returns the kind of api-route the URL+method
 * corresponds to, or `null` if no match. server.ts uses this to
 * decide whether to dispatch into this module at all.
 */
export function matchApiRoute(method: string, urlPathOnly: string):
    | { kind: 'channel-publish'; channel: string }
    | { kind: 'presence-query'; channel: string }
    | { kind: 'chat-history'; channel: string }
    | { kind: 'activity-history'; channel: string }
    | { kind: 'malformed' }
    | null {
    if (!urlPathOnly.startsWith('/api/')) return null;

    if (method === 'POST' && urlPathOnly.startsWith('/api/channels/') && urlPathOnly.endsWith('/messages')) {
        const channel = extractPathParam(urlPathOnly, '/api/channels/', '/messages');
        if (!channel) return { kind: 'malformed' };
        return { kind: 'channel-publish', channel };
    }

    if (method === 'GET' && urlPathOnly.startsWith('/api/presence/')) {
        const channel = extractPathParam(urlPathOnly, '/api/presence/');
        if (!channel) return { kind: 'malformed' };
        return { kind: 'presence-query', channel };
    }

    if (method === 'GET' && urlPathOnly.startsWith('/api/chat/') && urlPathOnly.endsWith('/history')) {
        const channel = extractPathParam(urlPathOnly, '/api/chat/', '/history');
        if (!channel) return { kind: 'malformed' };
        return { kind: 'chat-history', channel };
    }

    if (method === 'GET' && urlPathOnly.startsWith('/api/activity/') && urlPathOnly.endsWith('/history')) {
        const channel = extractPathParam(urlPathOnly, '/api/activity/', '/history');
        if (!channel) return { kind: 'malformed' };
        return { kind: 'activity-history', channel };
    }

    return null;
}

// ─── Channel publish: POST /api/channels/:id/messages ─────────────────

export async function handleChannelPublish(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    channel: string,
    deps: ApiRoutesDeps,
    preReadBody?: string | null,
): Promise<void> {
    return withSpan(
        'channel.publish',
        {
            'rpc.method': 'POST /api/channels/:id/messages',
            'channel.id': channel || '',
        },
        async (span) => {
            if (!channel) {
                writeError(res, 400, 'BAD_REQUEST', 'channel id is required');
                return;
            }
            if (!deps.messageRouter) {
                writeError(res, 500, 'SERVICE_UNAVAILABLE', 'message router not available');
                return;
            }

            let raw: string;
            if (typeof preReadBody === 'string') {
                // Body already consumed upstream (e.g. by service-auth). Trust it.
                raw = preReadBody;
            } else {
                let body: { raw: string; tooLarge: boolean };
                try {
                    body = await readJsonBody(req);
                } catch (err: any) {
                    deps.logger.warn?.('[api-routes] channel-publish body read failed', { channel, error: err && err.message });
                    writeError(res, 400, 'BAD_REQUEST', 'failed to read request body');
                    return;
                }
                if (body.tooLarge) {
                    writeJson(res, 413, { error: { code: 'PAYLOAD_TOO_LARGE', message: 'payload exceeds 1 MiB cap' } });
                    return;
                }
                raw = body.raw;
            }

            let parsed: any;
            try {
                parsed = raw.length > 0 ? JSON.parse(raw) : null;
            } catch (_) {
                writeError(res, 400, 'BAD_REQUEST', 'invalid JSON body');
                return;
            }
            if (!parsed || typeof parsed !== 'object' || !('payload' in parsed)) {
                writeError(res, 400, 'BAD_REQUEST', 'body must be { payload: ... }');
                return;
            }

            // Snapshot subscribers BEFORE fan-out. sendToChannel is async and
            // multi-node; the honest count we can return synchronously is the
            // local WS subscriber count. In a multi-node deployment the real
            // delivered count is ≥ this; we choose under-reporting over the
            // expensive cluster-wide aggregation a future cluster-aware
            // implementation would do.
            let delivered = 0;
            try {
                const clients = deps.messageRouter.getChannelClients(channel);
                delivered = Array.isArray(clients) ? clients.length : 0;
            } catch (err: any) {
                deps.logger.warn?.('[api-routes] channel-publish enumerate failed', { channel, error: err && err.message });
            }

            try {
                await Promise.resolve(deps.messageRouter.sendToChannel(channel, parsed.payload));
            } catch (err: any) {
                deps.logger.error?.('[api-routes] channel-publish send failed', { channel, error: err && err.message });
                writeError(res, 500, 'INTERNAL_ERROR', 'failed to publish to channel');
                return;
            }

            span.setAttribute('channel.delivered', delivered);
            writeJson(res, 200, { delivered });
        },
        { tracerName: 'gateway' },
    );
}

// ─── Presence query: GET /api/presence/:channel ───────────────────────

export async function handlePresenceQuery(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
    channel: string,
    deps: ApiRoutesDeps,
): Promise<void> {
    return withSpan(
        'presence.listMembers',
        {
            'rpc.method': 'GET /api/presence/:channel',
            'channel.id': channel || '',
        },
        (span) => {
            if (!channel) {
                writeError(res, 400, 'BAD_REQUEST', 'channel id is required');
                return;
            }
            if (!deps.presenceService) {
                writeError(res, 500, 'SERVICE_UNAVAILABLE', 'presence service not available');
                return;
            }
            let users: any[];
            try {
                users = deps.presenceService.getChannelPresence(channel) ?? [];
            } catch (err: any) {
                deps.logger.error?.('[api-routes] presence-query failed', { channel, error: err && err.message });
                writeError(res, 500, 'INTERNAL_ERROR', 'failed to read presence');
                return;
            }
            span.setAttribute('presence.users.count', users.length);
            writeJson(res, 200, { users });
        },
        { tracerName: 'gateway' },
    );
}

// ─── Chat history: GET /api/chat/:channel/history?limit=N&before=ISO ─

export async function handleChatHistory(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    channel: string,
    deps: ApiRoutesDeps,
): Promise<void> {
    return withSpan(
        'chat.getHistory',
        {
            'rpc.method': 'GET /api/chat/:channel/history',
            'channel.id': channel || '',
        },
        async (span) => {
            if (!channel) {
                writeError(res, 400, 'BAD_REQUEST', 'channel id is required');
                return;
            }
            if (!deps.chatService) {
                writeError(res, 500, 'SERVICE_UNAVAILABLE', 'chat service not available');
                return;
            }

            const url = new URL(req.url || '/', 'http://localhost');
            const limitRaw = url.searchParams.get('limit') ?? undefined;
            const beforeRaw = url.searchParams.get('before') ?? undefined;

            const limitParsed = parseLimit(limitRaw);
            if (limitParsed === 'invalid') {
                writeError(res, 400, 'BAD_REQUEST', `limit must be a positive integer ≤ ${MAX_HISTORY_LIMIT}`);
                return;
            }
            const beforeParsed = parseBefore(beforeRaw);
            if (beforeParsed === 'invalid') {
                writeError(res, 400, 'BAD_REQUEST', 'before must be ISO-8601');
                return;
            }
            const limit = limitParsed ?? DEFAULT_HISTORY_LIMIT;
            span.setAttribute('chat.limit', limit);

            let history: any[];
            try {
                // When `before` is in play we need a wider window to filter from
                // — request up to MAX_HISTORY_LIMIT then post-filter and trim.
                // ChatService.getChannelHistory currently has no native cursor
                // support; client-side filter keeps the wire contract stable.
                const fetchLimit = beforeParsed ? MAX_HISTORY_LIMIT : limit;
                history = await deps.chatService.getChannelHistory(channel, fetchLimit);
            } catch (err: any) {
                deps.logger.error?.('[api-routes] chat-history failed', { channel, error: err && err.message });
                writeError(res, 500, 'INTERNAL_ERROR', 'failed to read chat history');
                return;
            }

            let filtered = Array.isArray(history) ? history : [];
            if (beforeParsed) {
                const cutoff = Date.parse(beforeParsed);
                filtered = filtered.filter((m: any) => {
                    const t = m && m.timestamp ? Date.parse(m.timestamp) : NaN;
                    return Number.isFinite(t) && t < cutoff;
                });
                // Keep the last `limit` (chronological-oldest-first → take tail).
                if (filtered.length > limit) {
                    filtered = filtered.slice(-limit);
                }
            }
            span.setAttribute('chat.returned.count', filtered.length);
            writeJson(res, 200, filtered);
        },
        { tracerName: 'gateway' },
    );
}

// ─── Activity history: GET /api/activity/:channel/history?limit=N ────

export async function handleActivityHistory(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    channel: string,
    deps: ApiRoutesDeps,
): Promise<void> {
    return withSpan(
        'activity.getHistory',
        {
            'rpc.method': 'GET /api/activity/:channel/history',
            'channel.id': channel || '',
        },
        async (span) => {
            if (!channel) {
                writeError(res, 400, 'BAD_REQUEST', 'channel id is required');
                return;
            }
            if (!deps.activityService || !deps.activityService.historyStore) {
                writeError(res, 500, 'SERVICE_UNAVAILABLE', 'activity service not available');
                return;
            }

            const url = new URL(req.url || '/', 'http://localhost');
            const limitRaw = url.searchParams.get('limit') ?? undefined;
            const limitParsed = parseLimit(limitRaw);
            if (limitParsed === 'invalid') {
                writeError(res, 400, 'BAD_REQUEST', `limit must be a positive integer ≤ ${MAX_HISTORY_LIMIT}`);
                return;
            }
            const limit = limitParsed ?? DEFAULT_HISTORY_LIMIT;
            span.setAttribute('activity.limit', limit);

            let events: any[];
            try {
                events = await deps.activityService.historyStore.list(channel, limit);
            } catch (err: any) {
                deps.logger.error?.('[api-routes] activity-history failed', { channel, error: err && err.message });
                writeError(res, 500, 'INTERNAL_ERROR', 'failed to read activity history');
                return;
            }
            const out = Array.isArray(events) ? events : [];
            span.setAttribute('activity.returned.count', out.length);
            writeJson(res, 200, out);
        },
        { tracerName: 'gateway' },
    );
}

// ─── Dispatcher: invoked by server.ts after matchApiRoute hits ───────

export async function dispatchApiRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    match: NonNullable<ReturnType<typeof matchApiRoute>>,
    deps: ApiRoutesDeps,
): Promise<void> {
    if (match.kind === 'malformed') {
        writeError(res, 400, 'BAD_REQUEST', 'malformed api route — channel id is required');
        return;
    }

    // For POST /api/channels/:id/messages we must read the body up
    // front so we can both (a) verify the HMAC envelope when
    // service-auth is configured and (b) hand the same bytes to the
    // publish handler (the request stream is single-pass). For GET
    // routes there is no body — skip the read.
    let cachedBody: string | null = null;
    let bodyTooLarge = false;
    if (match.kind === 'channel-publish') {
        try {
            const { raw, tooLarge } = await readJsonBody(req);
            cachedBody = raw;
            bodyTooLarge = tooLarge;
        } catch (err: any) {
            deps.logger.warn?.('[api-routes] body read failed', { kind: match.kind, error: err && err.message });
            writeError(res, 400, 'BAD_REQUEST', 'failed to read request body');
            return;
        }
    }

    // All 4 routes are server-to-server — gate behind service-auth.
    // requireServiceAuthRawHttp handles the dev / prod posture matrix and
    // writes its own 401/503 on reject. For POST we hand it the
    // already-buffered body via readBody; for GET it reads '' from a
    // (no-op) drain of the stream. Secret + allow-list are read from
    // process.env per-request so ops can flip them without restart
    // (matches the old in-file behavior).
    const allowedRaw = process.env.SERVICE_AUTH_ALLOWED_SERVICES?.trim();
    const allowedServices = allowedRaw
        ? allowedRaw.split(',').map((s) => s.trim()).filter(Boolean)
        : ['orchestrator', 'oncall-cli'];

    // The continuation runs only on auth-accept. The body-size cap is
    // checked AFTER auth — a 1MiB+ POST from a valid signer still hits
    // 413, but unauthenticated 1MiB+ traffic gets 401'd first (the MAC
    // verify sees an empty body, mismatch).
    const onAuthed = async (authedReq: http.IncomingMessage, authedRes: http.ServerResponse): Promise<void> => {
        if (bodyTooLarge) {
            writeJson(authedRes, 413, { error: { code: 'PAYLOAD_TOO_LARGE', message: 'payload exceeds 1 MiB cap' } });
            return;
        }
        switch (match.kind) {
            case 'channel-publish':
                return handleChannelPublish(authedReq, authedRes, match.channel, deps, cachedBody ?? '');
            case 'presence-query':
                return handlePresenceQuery(authedReq, authedRes, match.channel, deps);
            case 'chat-history':
                return handleChatHistory(authedReq, authedRes, match.channel, deps);
            case 'activity-history':
                return handleActivityHistory(authedReq, authedRes, match.channel, deps);
            default: {
                // Exhaustiveness — TS will error if a new kind is added
                // without a case here.
                const _exhaustive: never = match;
                void _exhaustive;
                writeError(authedRes, 500, 'INTERNAL_ERROR', 'unhandled route kind');
                return;
            }
        }
    };

    const guarded = requireServiceAuthRawHttp(onAuthed, {
        ...(process.env.SERVICE_AUTH_SECRET ? { secret: process.env.SERVICE_AUTH_SECRET } : {}),
        allowedServices,
        logger: {
            warn: deps.logger.warn ?? (() => {}),
            error: deps.logger.error ?? (() => {}),
            ...(deps.logger.info ? { info: deps.logger.info } : {}),
        },
        readBody: async () => (cachedBody !== null ? cachedBody : ''),
    });
    guarded(req, res);
}

// Internal exports for testing.
export const _internal = {
    parseLimit,
    parseBefore,
    extractPathParam,
    readJsonBody,
    MAX_HISTORY_LIMIT,
    DEFAULT_HISTORY_LIMIT,
};
