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
//     400 → missing/empty channel id, malformed JSON body, missing payload,
//           missing/non-JSON Content-Type
//     401 → service-auth failure
//     413 → body > 1 MiB
//     429 → rate limit exceeded
//     500 → router error
//
//   GET  /api/presence/:channel
//     200 → { users: PresenceEntry[] }
//     400 → missing/empty channel id
//     401 → service-auth failure
//     429 → rate limit exceeded
//     500 → presence service error
//
//   GET  /api/chat/:channel/history?limit=N&before=ISO
//     200 → ChatMessage[]
//     400 → missing/empty channel id, invalid limit, invalid before
//     401 → service-auth failure
//     429 → rate limit exceeded
//     500 → chat service error
//
//   GET  /api/activity/:channel/history?limit=N
//     200 → ActivityEvent[]
//     400 → missing/empty channel id, invalid limit
//     401 → service-auth failure
//     429 → rate limit exceeded
//     500 → activity service error
//
// Wave 8 Phase 3 — runtime hardening of the 4 routes adds five
// orthogonal concerns on top of the original handlers:
//   1. AuditLog.append(...) per route — observational, swallows errors.
//   2. RateLimiter.checkLimit(serviceId, action) — denies with 429 + structured body.
//   3. Prometheus counter + histogram per (route, outcome).
//   4. Content-Type validation on POST — reject non-JSON before reading body.
//   5. Idempotency-Key dedup on POST — in-memory LRU, 24h TTL.
//
// Every new dependency is OPTIONAL. Tests inject minimal deps (no
// auditLog, no rateLimiter, no metrics, no idempotency) and the
// handlers still behave identically to the pre-Phase-3 baseline. This
// keeps the existing 69 unit tests passing unchanged.
//
// Auth: proxy routes use the gateway's fail-closed service-auth guard
// (HMAC envelope via X-Service-Auth). Capability discovery alone also accepts
// a browser JWT through an injected verifier, with DM membership enforcement
// and no ACL metadata in the response. When SERVICE_AUTH_SECRET is unset the gate
// FAILS CLOSED (503) unless SERVICE_AUTH_DEV_OPEN=true is explicitly set —
// a missing secret can no longer silently open these routes. See
// middleware/service-auth-guard.ts.
//
// The handlers are extracted as standalone functions taking an explicit
// `Deps` so test/server/api-routes.test.js can exercise them with stubbed
// services — same hermetic-test pattern as handlePipelineWebhook and
// handlePostmortem. server.ts dispatches by URL shape and provides Deps
// from `this.messageRouter` + `this.services.get(...)`.

import { applySecurityHeaders } from '../security-headers';
import * as http from 'http';
import {
    writeJson as srWriteJson,
    runWithRequestContext,
    getCorrelationId,
} from '@connorhoehn/service-runtime';
import { guardServiceAuthRawHttp } from '../middleware/service-auth-guard';
import { withSpan } from 'distributed-core';
import { recordApiRequest, classifyApiOutcome } from '../observability/metrics';
import type { GatewayActivityService } from './activity/GatewayActivityService';
import type { FeatureFlagStore } from '../feature-flags/types';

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
    getChannelConfig?(channel: string): { enabled: boolean; permissions?: { publishers?: string[]; subscribers?: string[] }; eventBundle?: string } | null;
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

/**
 * Audit-log adapter. Duck-typed so api-routes does NOT depend on the
 * concrete AuditAction union in src/services/audit-log.ts — that file
 * is owned by another agent and we don't want to widen its types
 * cross-cutting from here. The real `AuditLog.append` accepts our
 * api.* actions just fine at runtime (the union is a TS-only narrowing).
 */
interface AuditLogLike {
    append(entry: {
        actorUserId: string;
        action: string;
        resourceId: string;
        timestamp?: number;
        metadata?: Record<string, unknown>;
    }): Promise<void> | void;
}

interface RateLimitResultLike {
    allowed: boolean;
    code?: string;
    limit?: number;
    remaining?: number;
    resetIn?: number;
}

interface RateLimiterLike {
    checkLimit(
        clientId: string,
        messageType: string,
        context?: { userId?: string | null },
    ): RateLimitResultLike | Promise<RateLimitResultLike>;
}

interface IdempotencyCacheLike {
    get(key: string): { status: number; body: string } | null | Promise<{ status: number; body: string } | null>;
    set(key: string, status: number, body: string): void | Promise<void>;
    /** True when the caller may do the work; false when another request is doing it. */
    reserve?(key: string): boolean | Promise<boolean>;
    release?(key: string): void | Promise<void>;
}

/** How long a duplicate waits for the first request's answer. */
const IDEMPOTENCY_WAIT_MS = 2_000;
const IDEMPOTENCY_POLL_MS = 50;

/** The first request's stored answer, or null if it did not finish in time. */
async function awaitIdempotentAnswer(cache: IdempotencyCacheLike, key: string): Promise<{ status: number; body: string } | null> {
    const deadline = Date.now() + IDEMPOTENCY_WAIT_MS;
    for (;;) {
        const cached = await cache.get(key);
        if (cached || Date.now() >= deadline) return cached;
        await new Promise((resolve) => setTimeout(resolve, IDEMPOTENCY_POLL_MS));
    }
}

interface ApiRoutesDeps {
    messageRouter: MessageRouterLike | null;
    presenceService: PresenceServiceLike | null;
    chatService: ChatServiceLike | null;
    activityService: ActivityServiceLike | null;
    logger: ApiRoutesLogger;
    // Wave 8 Phase 3 — all optional; absent deps = feature disabled.
    auditLog?: AuditLogLike | null;
    rateLimiter?: RateLimiterLike | null;
    idempotency?: IdempotencyCacheLike | null;
    // Feature flag store — optional; absent = all flags implicitly disabled.
    // May additionally expose `list()` (InMemoryFeatureFlagStore does) which
    // powers GET /api/feature-flags. Duck-typed at the call site so non-listable
    // stores degrade to an empty snapshot.
    featureFlags?: FeatureFlagStore | null;
    // Statically-enabled services (from ENABLED_SERVICES). Used by
    // handleCapabilityQuery as the baseline capability set when a CRD channel
    // config isn't registered for the queried name. Optional — absent falls
    // back to the legacy CRD-only behaviour.
    enabledServices?: string[] | null;
    /**
     * Is this service actually running on this node?
     *
     * ENABLED_SERVICES lists only the WS services an operator can switch off
     * (chat, presence, cursor, reaction, crdt, subscribe). Call, notification
     * and file upload are registered unconditionally and appear in NEITHER
     * that list nor a CRD — so a capability answered from ENABLED_SERVICES
     * alone reports three working features as absent. The service registry is
     * the truthful signal; this is the read-only view of it.
     */
    hasService?: (name: string) => boolean;
    /** Validates a browser JWT for capability reads only; writes rejection on failure. */
    authenticateCapabilityReader?: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<string | null>;
}

/** A feature-flag store that can enumerate its full flag set. */
interface ListableFeatureFlagStore {
    list(): Array<{ name: string; enabled: boolean; variant?: string; metadata?: Record<string, unknown> }>;
}

function isListableStore(store: unknown): store is ListableFeatureFlagStore {
    return !!store && typeof (store as ListableFeatureFlagStore).list === 'function';
}

const DEFAULT_HISTORY_LIMIT = 50;
const MAX_HISTORY_LIMIT = 500;

// Bounded route-id labels — kept in sync with metrics.ALLOWED_API_ROUTES
// so a typo here surfaces as a missing metric, not a silent label drift.
const ROUTE_CHANNEL_PUBLISH = 'channel_publish';
const ROUTE_PRESENCE_QUERY = 'presence_query';
const ROUTE_CHAT_HISTORY = 'chat_history';
const ROUTE_ACTIVITY_HISTORY = 'activity_history';

// Rate-limit action names — fed straight into the limiter's messageType
// dimension. Falls back to the 'general' bucket since these aren't in
// RATE_LIMITS (which is sized for per-frame WS traffic, not REST calls).
const RL_CHANNEL_PUBLISH = 'api.channel.publish';
const RL_PRESENCE_READ = 'api.presence.read';
const RL_CHAT_READ = 'api.chat.read';
const RL_ACTIVITY_READ = 'api.activity.read';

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
 * Lift the verified service id off `req.serviceContext.service` (set by
 * requireServiceAuthRawHttp). Falls back to `'anonymous'` when no auth
 * context is present (dev / tests that bypass the gate); callers that
 * surface this on the wire (audit, rate-limit, idempotency) get a
 * deterministic, non-empty key in every code path.
 */
function getServiceId(req: http.IncomingMessage): string {
    const ctx = (req as any).serviceContext;
    if (ctx && typeof ctx.service === 'string' && ctx.service.length > 0) {
        return ctx.service;
    }
    return 'anonymous';
}

/**
 * Normalize a Content-Type header to its base media type, stripping
 * optional `; charset=...` parameters and lowercasing for case-insensitive
 * comparison. `application/json` and `application/json; charset=utf-8`
 * both pass; `text/plain`, missing header, and `application/xml` all
 * fail.
 */
function isJsonContentType(raw: string | string[] | undefined): boolean {
    if (raw === undefined) return false;
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string' || value.length === 0) return false;
    const base = value.split(';')[0]!.trim().toLowerCase();
    return base === 'application/json';
}

/**
 * Pull the `Idempotency-Key` header in a case-insensitive way. Returns
 * `null` when absent or empty. We deliberately do NOT cap the key's
 * length here — the LRU cache evicts oldest entries past `maxEntries`,
 * so an attacker pumping unique keys can at worst churn the cache, not
 * grow memory unbounded.
 */
function getIdempotencyKey(req: http.IncomingMessage): string | null {
    const raw = req.headers['idempotency-key'];
    if (!raw) return null;
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string' || value.length === 0) return null;
    return value;
}

/**
 * Best-effort fire-and-forget audit-log append. Swallows errors so the
 * route handler is never gated on observability storage. When
 * `deps.auditLog` is absent the call is a no-op.
 */
function safeAudit(
    deps: ApiRoutesDeps,
    entry: {
        action: string;
        resourceId: string;
        actorUserId: string;
        metadata?: Record<string, unknown>;
    },
): void {
    if (!deps.auditLog) return;
    try {
        const p = deps.auditLog.append({
            actorUserId: entry.actorUserId,
            action: entry.action,
            resourceId: entry.resourceId,
            timestamp: Date.now(),
            ...(entry.metadata ? { metadata: entry.metadata } : {}),
        });
        if (p && typeof (p as Promise<unknown>).catch === 'function') {
            (p as Promise<unknown>).catch((err: any) => {
                deps.logger.warn?.('[api-routes] audit append failed', {
                    action: entry.action,
                    resourceId: entry.resourceId,
                    error: err && err.message,
                });
            });
        }
    } catch (err: any) {
        deps.logger.warn?.('[api-routes] audit append threw', {
            action: entry.action,
            resourceId: entry.resourceId,
            error: err && err.message,
        });
    }
}

/**
 * Returns true when the rate-limit check denies the request. On denial
 * writes a structured 429 + records the rate_limited metric outcome.
 * When the limiter is absent (test fixture), always returns false.
 *
 * The `clientId` argument is the verified `serviceId` so per-service
 * buckets stay separate even when multiple services share a process.
 */
function finishRateLimitCheck(
    res: http.ServerResponse,
    result: RateLimitResultLike,
    action: string,
): boolean {
    if (result.allowed) return false;
    const remaining = typeof result.resetIn === 'number' ? result.resetIn : 1;
    writeError(res, 429, 'RATE_LIMITED', `rate limit exceeded for ${action} (retry after ${remaining}s)`);
    return true;
}

/**
 * F18(b): checkLimit() is `RateLimitResultLike | Promise<RateLimitResultLike>`
 * — synchronous on the N=1 in-memory fast path, a Promise on the N>=2
 * Redis-backed path (see rate-limiter.ts). A bare (un-awaited) read of
 * `.allowed` off a pending Promise is always `undefined` (falsy) — that
 * would 429 every single request the moment a real rateLimiter is wired in
 * under a multi-node deploy.
 *
 * This deliberately does NOT just `async`+`await` unconditionally: `await`
 * always defers by one microtask tick even on a plain (non-Promise) value,
 * and several call sites (e.g. handlePresenceQuery) are otherwise fully
 * synchronous — existing tests call them without awaiting and assert on
 * `res` synchronously right after. So the synchronous in-memory path here
 * returns a plain `boolean`, touching no `await`, and only the genuinely
 * Redis-backed path returns a `Promise<boolean>`. Callers branch on
 * `typeof` before deciding whether to await (see the 4 call sites below).
 */
function enforceRateLimit(
    deps: ApiRoutesDeps,
    res: http.ServerResponse,
    serviceId: string,
    action: string,
): boolean | Promise<boolean> {
    if (!deps.rateLimiter) return false;
    const raw = deps.rateLimiter.checkLimit(serviceId, action, { userId: serviceId });
    if (raw && typeof (raw as any).then === 'function') {
        return (raw as Promise<RateLimitResultLike>).then((result) => finishRateLimitCheck(res, result, action));
    }
    return finishRateLimitCheck(res, raw as RateLimitResultLike, action);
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
    | { kind: 'activity-dlq' }
    | { kind: 'capability-query' }
    | { kind: 'feature-flags-list' }
    | { kind: 'feature-flag-query'; name: string }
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

    // activity-dlq must be matched BEFORE activity-history to avoid the
    // `/api/activity/` prefix check consuming `/api/activity/dlq`.
    if (method === 'GET' && urlPathOnly === '/api/activity/dlq') {
        return { kind: 'activity-dlq' };
    }

    if (method === 'GET' && urlPathOnly.startsWith('/api/activity/') && urlPathOnly.endsWith('/history')) {
        const channel = extractPathParam(urlPathOnly, '/api/activity/', '/history');
        if (!channel) return { kind: 'malformed' };
        return { kind: 'activity-history', channel };
    }

    // GET /api/capabilities?name=X&channel=Y — checked after all path-specific
    // routes to avoid prefix collisions (the path is exact).
    if (method === 'GET' && urlPathOnly === '/api/capabilities') {
        return { kind: 'capability-query' };
    }

    // GET /api/feature-flags — full-store snapshot (no :name). Checked BEFORE
    // the `/api/feature-flags/` prefix so the bare path doesn't get treated as
    // a malformed per-flag lookup. Exact-match only.
    if (method === 'GET' && urlPathOnly === '/api/feature-flags') {
        return { kind: 'feature-flags-list' };
    }

    // GET /api/feature-flags/:name — powers realtime-modules' useFeatureFlag hook.
    // Matched last so earlier prefix checks (/api/activity/, etc.) are not affected.
    if (method === 'GET' && urlPathOnly.startsWith('/api/feature-flags/')) {
        const name = extractPathParam(urlPathOnly, '/api/feature-flags/');
        if (!name) return { kind: 'malformed' };
        return { kind: 'feature-flag-query', name };
    }

    return null;
}

/**
 * Capture the (status, body) tuple as it leaves the handler so the
 * metric + idempotency layers can read both without forking response
 * writes through a separate path. Wraps `writeHead` + `end` once at
 * the top of each route, then exposes `getOutcome()` to read what was
 * actually sent.
 */
function instrumentResponse(res: http.ServerResponse): {
    getStatus(): number;
    getBody(): string;
    raw: http.ServerResponse;
} {
    let status = 0;
    let body = '';
    const origWriteHead = res.writeHead.bind(res);
    const origEnd = res.end.bind(res);

    (res as any).writeHead = function patchedWriteHead(...args: any[]): http.ServerResponse {
        if (typeof args[0] === 'number') status = args[0];
        return origWriteHead(...(args as Parameters<http.ServerResponse['writeHead']>));
    };
    (res as any).end = function patchedEnd(...args: any[]): http.ServerResponse {
        if (typeof args[0] === 'string') body = args[0];
        else if (Buffer.isBuffer(args[0])) body = args[0].toString('utf8');
        return origEnd(...(args as any));
    };

    return {
        getStatus: () => status,
        getBody: () => body,
        raw: res,
    };
}

// ─── Channel publish: POST /api/channels/:id/messages ─────────────────

export async function handleChannelPublish(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    channel: string,
    deps: ApiRoutesDeps,
    preReadBody?: string | null,
): Promise<void> {
    const serviceId = getServiceId(req);
    const start = Date.now();
    const probe = instrumentResponse(res);
    return withSpan(
        'channel.publish',
        {
            'rpc.method': 'POST /api/channels/:id/messages',
            'channel.id': channel || '',
        },
        async (span) => {
            try {
                if (!channel) {
                    writeError(res, 400, 'BAD_REQUEST', 'channel id is required');
                    return;
                }

                // Content-Type gate — reject anything that isn't
                // application/json BEFORE reading the body. When the body
                // was already drained upstream (preReadBody !== undefined)
                // skip the check so dispatchApiRoute's pre-auth read
                // doesn't trip handlers that explicitly trust the caller.
                if (preReadBody === undefined) {
                    const ct = req.headers['content-type'];
                    if (!isJsonContentType(ct)) {
                        writeError(res, 400, 'UNSUPPORTED_CONTENT_TYPE', 'Content-Type must be application/json');
                        return;
                    }
                }

                const rlOutcome = enforceRateLimit(deps, res, serviceId, RL_CHANNEL_PUBLISH);
                if (rlOutcome === true || (rlOutcome !== false && await rlOutcome)) {
                    return;
                }

                if (!deps.messageRouter) {
                    writeError(res, 500, 'SERVICE_UNAVAILABLE', 'message router not available');
                    return;
                }

                // Idempotency — check BEFORE doing real work. Keyed by
                // (serviceId, channel, idempotencyKey): a service may send one
                // event to several channels under one key. A cache hit replays the cached body
                // verbatim with the cached status.
                const idemKey = getIdempotencyKey(req);
                const idemFullKey = idemKey ? `${serviceId}::${encodeURIComponent(channel)}::${idemKey}` : null;
                if (idemFullKey && deps.idempotency) {
                    const cached = await deps.idempotency.get(idemFullKey);
                    if (cached) {
                        res.writeHead(cached.status, JSON_HEADERS);
                        res.end(cached.body);
                        return;
                    }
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

                // Two copies of one request can both miss the cache above; only
                // the one that reserves the key publishes.
                if (idemFullKey && deps.idempotency?.reserve && !(await deps.idempotency.reserve(idemFullKey))) {
                    const answer = await awaitIdempotentAnswer(deps.idempotency, idemFullKey);
                    if (answer) {
                        res.writeHead(answer.status, JSON_HEADERS);
                        res.end(answer.body);
                    } else {
                        writeError(res, 409, 'IDEMPOTENCY_IN_PROGRESS', 'a request with this Idempotency-Key is still in progress');
                    }
                    return;
                }

                try {
                    await Promise.resolve(deps.messageRouter.sendToChannel(channel, parsed.payload));
                } catch (err: any) {
                    if (idemFullKey) await deps.idempotency?.release?.(idemFullKey);
                    deps.logger.error?.('[api-routes] channel-publish send failed', { channel, error: err && err.message });
                    writeError(res, 500, 'INTERNAL_ERROR', 'failed to publish to channel');
                    return;
                }

                span.setAttribute('channel.delivered', delivered);
                writeJson(res, 200, { delivered });

                // Cache the success response under the idempotency key.
                // Done AFTER writeJson so the body we cache is the exact
                // bytes the proxy-client saw — replays are byte-identical.
                if (idemFullKey && deps.idempotency) {
                    await deps.idempotency.set(idemFullKey, 200, probe.getBody());
                }

                safeAudit(deps, {
                    action: 'api.channel.publish',
                    resourceId: channel,
                    actorUserId: serviceId,
                    metadata: { delivered },
                });
            } finally {
                const status = probe.getStatus();
                if (status > 0) {
                    recordApiRequest(ROUTE_CHANNEL_PUBLISH, classifyApiOutcome(status), Date.now() - start);
                }
            }
        },
        { tracerName: 'gateway' },
    );
}

// ─── Presence query: GET /api/presence/:channel ───────────────────────

export async function handlePresenceQuery(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    channel: string,
    deps: ApiRoutesDeps,
): Promise<void> {
    const serviceId = getServiceId(req);
    const start = Date.now();
    const probe = instrumentResponse(res);
    return withSpan(
        'presence.listMembers',
        {
            'rpc.method': 'GET /api/presence/:channel',
            'channel.id': channel || '',
        },
        async (span) => {
            try {
                if (!channel) {
                    writeError(res, 400, 'BAD_REQUEST', 'channel id is required');
                    return;
                }
                const rlOutcome = enforceRateLimit(deps, res, serviceId, RL_PRESENCE_READ);
                if (rlOutcome === true || (rlOutcome !== false && await rlOutcome)) {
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
                safeAudit(deps, {
                    action: 'api.presence.read',
                    resourceId: channel,
                    actorUserId: serviceId,
                    metadata: { userCount: users.length },
                });
            } finally {
                const status = probe.getStatus();
                if (status > 0) {
                    recordApiRequest(ROUTE_PRESENCE_QUERY, classifyApiOutcome(status), Date.now() - start);
                }
            }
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
    const serviceId = getServiceId(req);
    const start = Date.now();
    const probe = instrumentResponse(res);
    return withSpan(
        'chat.getHistory',
        {
            'rpc.method': 'GET /api/chat/:channel/history',
            'channel.id': channel || '',
        },
        async (span) => {
            try {
                if (!channel) {
                    writeError(res, 400, 'BAD_REQUEST', 'channel id is required');
                    return;
                }
                const rlOutcome = enforceRateLimit(deps, res, serviceId, RL_CHAT_READ);
                if (rlOutcome === true || (rlOutcome !== false && await rlOutcome)) {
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
                safeAudit(deps, {
                    action: 'api.chat.read',
                    resourceId: channel,
                    actorUserId: serviceId,
                    metadata: { limit, returned: filtered.length, ...(beforeParsed ? { before: beforeParsed } : {}) },
                });
            } finally {
                const status = probe.getStatus();
                if (status > 0) {
                    recordApiRequest(ROUTE_CHAT_HISTORY, classifyApiOutcome(status), Date.now() - start);
                }
            }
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
    const serviceId = getServiceId(req);
    const start = Date.now();
    const probe = instrumentResponse(res);
    return withSpan(
        'activity.getHistory',
        {
            'rpc.method': 'GET /api/activity/:channel/history',
            'channel.id': channel || '',
        },
        async (span) => {
            try {
                if (!channel) {
                    writeError(res, 400, 'BAD_REQUEST', 'channel id is required');
                    return;
                }
                const rlOutcome = enforceRateLimit(deps, res, serviceId, RL_ACTIVITY_READ);
                if (rlOutcome === true || (rlOutcome !== false && await rlOutcome)) {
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
                safeAudit(deps, {
                    action: 'api.activity.read',
                    resourceId: channel,
                    actorUserId: serviceId,
                    metadata: { limit, returned: out.length },
                });
            } finally {
                const status = probe.getStatus();
                if (status > 0) {
                    recordApiRequest(ROUTE_ACTIVITY_HISTORY, classifyApiOutcome(status), Date.now() - start);
                }
            }
        },
        { tracerName: 'gateway' },
    );
}

// ─── Activity DLQ: GET /api/activity/dlq ─────────────────────────────

export async function handleActivityDlq(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    deps: ApiRoutesDeps,
): Promise<void> {
    const serviceId = getServiceId(req);
    const activityService = deps.activityService as (GatewayActivityService | ActivityServiceLike | null);
    if (
        !activityService ||
        typeof (activityService as GatewayActivityService).getDlqManager !== 'function'
    ) {
        writeError(res, 503, 'SERVICE_UNAVAILABLE', 'activity service unavailable');
        return;
    }
    const dlqManager = (activityService as GatewayActivityService).getDlqManager();
    let records: unknown[];
    try {
        records = await dlqManager.list();
    } catch (err: any) {
        deps.logger.error?.('[api-routes] activity-dlq list failed', { error: err && err.message });
        writeError(res, 500, 'INTERNAL_ERROR', 'failed to read DLQ');
        return;
    }
    writeJson(res, 200, { records });
    safeAudit(deps, {
        action: 'api.activity.dlq.read',
        resourceId: 'dlq',
        actorUserId: serviceId,
        metadata: { count: Array.isArray(records) ? records.length : 0 },
    });
}

// ─── Capability query: GET /api/capabilities?name=X&channel=Y ────────
//
// Used by realtime-modules' `useCapability` hook to verify that a named
// feature bundle is active on a specific channel. The response is always
// 200 — the `enabled` field carries the verdict. A missing or disabled
// channel config returns `enabled: false` with a `reason` field so
// callers can distinguish "not configured" from "misconfigured".
//
// Auth: gated behind requireServiceAuthRawHttp (same as all /api/* routes).

/**
 * Composite capabilities: a name a PRODUCT asks about, expressed in terms of
 * the services that have to be running for it to work.
 *
 * A conversation surface asks "do you provision documents here?", and the
 * gateway's honest answer is "is the CRDT service enabled?". Without this
 * table every such question falls through to `no-config-registered` and the
 * feature is reported absent on a gateway that is perfectly capable of it —
 * which is the failure that makes a capability gate worse than no gate.
 *
 * Every listed service must be enabled: `conversation.files` needs both the
 * upload path and somewhere for the file to land.
 */
const COMPOSITE_CAPABILITIES: Record<string, readonly string[]> = {
    'conversation.files': ['chat', 'fileupload'],
    'conversation.documents': ['crdt'],
    // Pins are chat state served over HTTP by this gateway; the chat service
    // is what makes a channel a thing you can pin inside.
    'conversation.pins': ['chat'],
    'conversation.mentions': ['chat', 'notification'],
    'conversation.calls': ['call'],
};

export async function handleCapabilityQuery(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    deps: ApiRoutesDeps,
    includePermissions = true,
): Promise<void> {
    const url = new URL(req.url || '/', 'http://localhost');
    const name = url.searchParams.get('name');
    const channel = url.searchParams.get('channel') ?? undefined;

    if (!name) {
        writeError(res, 400, 'BAD_REQUEST', 'name parameter required');
        return;
    }

    const config = channel && deps.messageRouter && typeof (deps.messageRouter as any).getChannelConfig === 'function'
        ? (deps.messageRouter as any).getChannelConfig(channel)
        : null;

    if (!config) {
        // No CRD channel config registered for this name+channel. Fall back to
        // the static-service baseline: a capability whose name matches an
        // ENABLED_SERVICES entry (e.g. 'chat', 'presence', 'cursor') is
        // considered provisioned at the gateway level. This is the
        // "static services minimum" the useCapability hook relies on — without
        // it, every capability query before a CRD lands would report disabled.
        if (Array.isArray(deps.enabledServices) && deps.enabledServices.includes(name)) {
            writeJson(res, 200, {
                enabled: true,
                name,
                channel: channel ?? null,
                source: 'enabled-services',
            });
            return;
        }
        // Composite name: enabled when every service it rests on is.
        const required = COMPOSITE_CAPABILITIES[name];
        if (required) {
            const services = Array.isArray(deps.enabledServices) ? deps.enabledServices : [];
            const running = (svc: string) =>
                services.includes(svc) || deps.hasService?.(svc) === true;
            const missing = required.filter((svc) => !running(svc));
            writeJson(res, 200, {
                enabled: missing.length === 0,
                name,
                channel: channel ?? null,
                source: 'composite',
                // Naming what is missing is the difference between "turn on the
                // CRDT service" and an operator guessing.
                ...(missing.length > 0 ? { reason: `requires: ${missing.join(', ')}` } : {}),
                metadata: { requires: [...required] },
            });
            return;
        }
        writeJson(res, 200, {
            enabled: false,
            name,
            channel: channel ?? null,
            reason: 'no-config-registered',
        });
        return;
    }

    // Match: the bundle name is the prefix before '@' in the eventBundle field.
    const bundleName = typeof config.eventBundle === 'string'
        ? config.eventBundle.split('@')[0]
        : null;
    const enabled = bundleName === name && config.enabled !== false;

    writeJson(res, 200, {
        enabled,
        name,
        channel: channel ?? null,
        bundle: config.eventBundle ?? null,
        ...(includePermissions ? { metadata: { permissions: config.permissions ?? {} } } : {}),
    });
}

// ─── Feature-flag snapshot: GET /api/feature-flags ───────────────────
//
// Full-store snapshot for admin/discovery callers. The per-flag hook
// (useFeatureFlag) reads /api/feature-flags/:name; this list route lets a
// console enumerate everything currently configured. Always 200; an absent
// or non-listable store yields `{ flags: [] }`.
//
// Response shape: { flags: Array<{ name, enabled, variant?, metadata? }> }
//
// Auth: gated behind requireServiceAuthRawHttp (same as all /api/* routes).

export async function handleFeatureFlagsList(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
    deps: ApiRoutesDeps,
): Promise<void> {
    const store = deps.featureFlags ?? null;
    if (!isListableStore(store)) {
        writeJson(res, 200, { flags: [] });
        return;
    }

    let flags;
    try {
        flags = store.list().map((f) => ({
            name: f.name,
            enabled: f.enabled,
            ...(f.variant !== undefined ? { variant: f.variant } : {}),
            ...(f.metadata !== undefined ? { metadata: f.metadata } : {}),
        }));
    } catch (err: any) {
        deps.logger.error?.('[api-routes] feature-flags-list failed', { error: err && err.message });
        writeError(res, 500, 'INTERNAL_ERROR', 'failed to list feature flags');
        return;
    }

    writeJson(res, 200, { flags });
}

// ─── Feature-flag query: GET /api/feature-flags/:name ────────────────
//
// Powers realtime-modules' `useFeatureFlag` hook. The response is always
// 200 when the flag name is known — the `enabled` field carries the
// verdict. 404 is returned only when the name is present but the store
// has no record for it, so callers can distinguish "not configured" from
// "explicitly disabled".
//
// Auth: gated behind requireServiceAuthRawHttp (same as all /api/* routes).

export async function handleFeatureFlagQuery(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    name: string,
    deps: ApiRoutesDeps,
): Promise<void> {
    if (!name) {
        writeError(res, 400, 'BAD_REQUEST', 'flag name is required');
        return;
    }

    const store = deps.featureFlags ?? null;
    if (!store) {
        // No store configured → flag is implicitly disabled.
        writeJson(res, 200, {
            name,
            enabled: false,
            reason: 'no-feature-flags-store',
        });
        return;
    }

    // Optional per-user context; ignored by InMemoryFeatureFlagStore but
    // available to future dynamic stores.
    const userIdRaw = req.headers['x-user-id'];
    const userId = Array.isArray(userIdRaw) ? userIdRaw[0] : userIdRaw;

    let flag;
    try {
        flag = await store.evaluate(name, userId ? { userId } : undefined);
    } catch (err: any) {
        deps.logger.error?.('[api-routes] feature-flag-query evaluate failed', {
            name,
            error: err && err.message,
        });
        writeError(res, 500, 'INTERNAL_ERROR', 'failed to evaluate feature flag');
        return;
    }

    if (flag === null || flag === undefined) {
        writeJson(res, 404, { error: 'flag_not_found', name });
        return;
    }

    writeJson(res, 200, {
        name,
        enabled: flag.enabled,
        ...(flag.variant !== undefined ? { variant: flag.variant } : {}),
        ...(flag.metadata !== undefined ? { metadata: flag.metadata } : {}),
    });
}

// ─── Dispatcher: invoked by server.ts after matchApiRoute hits ───────

/**
 * Correlation-ID header name (lowercase for case-insensitive header lookup).
 * The response always echoes this header back to the caller so distributed
 * traces can be correlated end-to-end without inspecting logs.
 */
const CORRELATION_HEADER = 'x-correlation-id';

export async function dispatchApiRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    match: NonNullable<ReturnType<typeof matchApiRoute>>,
    deps: ApiRoutesDeps,
): Promise<void> {
    // Establish AsyncLocalStorage request context so any logging/spans
    // executed inside this call tree automatically carry the correlation ID.
    const incomingId = req.headers[CORRELATION_HEADER];
    const correlationId: string =
        (Array.isArray(incomingId) ? incomingId[0] : incomingId) ??
        (typeof crypto !== 'undefined' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

    // Echo the correlation ID back to the caller immediately so it's always
    // present on the response even if auth fails or the handler throws.
    // Guard with optional chaining: test stubs may not implement setHeader.
    (res as any).setHeader?.('X-Correlation-ID', correlationId);
    applySecurityHeaders(req as any, res as any);

    return runWithRequestContext(
        { correlationId, startedAt: Date.now(), metadata: new Map() },
        () => _dispatchApiRouteInner(req, res, match, deps),
    ) as Promise<void>;
}

async function _dispatchApiRouteInner(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    match: NonNullable<ReturnType<typeof matchApiRoute>>,
    deps: ApiRoutesDeps,
): Promise<void> {
    if (match.kind === 'malformed') {
        writeError(res, 400, 'BAD_REQUEST', 'malformed api route — channel id is required');
        return;
    }

    // Browser discovery uses the same verified user identity as chat. Keep
    // this exception confined to capability reads: all other proxy routes
    // still require service authentication, even with a valid browser token.
    if (match.kind === 'capability-query'
        && deps.authenticateCapabilityReader
        && /^Bearer\s+\S+/i.test(String(req.headers.authorization ?? ''))) {
        const userId = await deps.authenticateCapabilityReader(req, res);
        if (!userId) return;
        const channel = new URL(req.url || '/', 'http://localhost').searchParams.get('channel');
        if (channel?.startsWith('chat:dm:') && !channel.split(':').slice(2).includes(userId)) {
            writeError(res, 403, 'CHAT_DM_FORBIDDEN', 'not a member of this conversation');
            return;
        }
        // A feature gate needs availability, not the channel's ACL contents.
        return handleCapabilityQuery(req, res, deps, false);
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

    // All remaining routes require the fail-closed service-auth guard, which
    // verifies a request-bound envelope (audience 'realtime-gateway', method,
    // exact path-and-query, body); body-only envelopes are refused since 0.2.8.
    // It writes its own 401 (bad/missing signature) /
    // 503 (no secret + no dev-open opt-in) on reject. For POST we hand it the
    // already-buffered body via readBody; for GET it reads '' from a
    // (no-op) drain of the stream. Secret + allow-list are read from
    // process.env per-request so ops can flip them without restart.
    const allowedRaw = process.env.SERVICE_AUTH_ALLOWED_SERVICES?.trim();
    const allowedServices = allowedRaw
        ? allowedRaw.split(',').map((s) => s.trim()).filter(Boolean)
        : ['orchestrator', 'orgiq-middleware'];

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
            case 'activity-dlq':
                return handleActivityDlq(authedReq, authedRes, deps);
            case 'capability-query':
                return handleCapabilityQuery(authedReq, authedRes, deps);
            case 'feature-flags-list':
                return handleFeatureFlagsList(authedReq, authedRes, deps);
            case 'feature-flag-query':
                return handleFeatureFlagQuery(authedReq, authedRes, match.name, deps);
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

    // Fail-closed guard: when SERVICE_AUTH_SECRET is unset the gateway refuses
    // (503) UNLESS SERVICE_AUTH_DEV_OPEN=true is explicitly set — the open
    // pass-through can no longer be entered by merely forgetting a secret.
    const guarded = guardServiceAuthRawHttp(onAuthed, {
        allowedServices,
        // Bound, not copied. `deps.logger` is a class instance whose methods
        // call `this.shouldLog`, so lifting them onto a literal detaches the
        // receiver and every call throws. That turned the guard's own
        // fail-closed path — the one place that explains SERVICE_AUTH_SECRET
        // is unset — into an opaque 500, so the message a operator needs to
        // read was the one message that could not be logged.
        logger: {
            warn: deps.logger.warn ? (...args: any[]) => (deps.logger.warn as any)(...args) : () => {},
            error: deps.logger.error ? (...args: any[]) => (deps.logger.error as any)(...args) : () => {},
            ...(deps.logger.info
                ? { info: (...args: any[]) => (deps.logger.info as any)(...args) }
                : {}),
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
    isJsonContentType,
    getIdempotencyKey,
    getServiceId,
    instrumentResponse,
    safeAudit,
    enforceRateLimit,
    MAX_HISTORY_LIMIT,
    DEFAULT_HISTORY_LIMIT,
    CORRELATION_HEADER,
    getCorrelationId,
};
