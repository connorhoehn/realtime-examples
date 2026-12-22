// src/middleware/reconnection-handler.ts
import { isTenantBoundChannel, preauthorizeTenantChannels } from './channel-tenant-store';
import * as url from 'url';
import * as crypto from 'crypto';
import * as promMetrics from '../observability/metrics';
import * as http from 'http';
import { enforceChannelPermission } from '../realtime-fanout/authz-interceptor';
import { preauthorizePipelineChannel } from '../pipeline-bridge/run-access';
import { preauthorizeDocumentPresenceChannel } from '../realtime-fanout/doc-presence-access';
import { preauthorizeWorkNodePresenceChannel } from '../realtime-fanout/work-node-presence-access';
import { ErrorCodes } from '../utils/error-codes';
import { insecureDevMode } from './skip-auth-guard';

interface ReconnectionResult {
    clientId: string;
    sessionToken: string | null;
    userContext: any | null;
    restored: boolean;
    subscriptions: string[];
    sessionAgeMs: number | null;
}

/**
 * Package 17 (security review 2026-11-07): the resume token moves out of the
 * URL. A client holding one offers this subprotocol on the upgrade and sends
 * `{"type":"resume","sessionToken":"…"}` as its first frame; the server waits
 * briefly for that frame before it decides between restore and a new session.
 * The subprotocol carries no secret — it only says "wait for my first frame".
 */
export const SESSION_RESUME_PROTOCOL = 'session-resume-v1';
const SESSION_TOKEN_MAX_LENGTH = 128;

export function offersSessionResume(req: { headers?: Record<string, any> }): boolean {
    const header = String(req.headers?.['sec-websocket-protocol'] ?? '');
    return header.split(',').map((p) => p.trim()).includes(SESSION_RESUME_PROTOCOL);
}

/** The session token in a `{type:'resume'}` frame, or null when the frame is anything else. */
export function parseResumeFrame(frame: unknown): string | null {
    const raw = Buffer.isBuffer(frame) ? frame.toString('utf8') : typeof frame === 'string' ? frame : null;
    if (raw === null || raw.length > 1024) return null;
    try {
        const msg = JSON.parse(raw);
        const tok = msg && typeof msg === 'object' && msg.type === 'resume' ? msg.sessionToken : null;
        return typeof tok === 'string' && tok.trim() !== '' && tok.length <= SESSION_TOKEN_MAX_LENGTH ? tok : null;
    } catch {
        return null;
    }
}

/**
 * The `?sessionToken=` query form. Off by default now that the frontend sends
 * the first-frame form; WSG_ACCEPT_QUERY_SESSION_TOKEN=true re-enables it for
 * clients built before the first-frame protocol. Remove in the next release.
 */
export function queryResumeAllowed(env: Record<string, string | undefined> = process.env): boolean {
    return env.WSG_ACCEPT_QUERY_SESSION_TOKEN === 'true' && insecureDevMode(env as NodeJS.ProcessEnv);
}

interface ResolveOptions {
    /** Token from the first frame. When the key is present it wins over the URL; null = no resume. */
    sessionToken?: string | null;
    /** The connection's fresh, verified identity; a restore must belong to the same subject. */
    userContext?: { userId?: unknown } | null;
}

/**
 * Resolve a session token (if any) into a clientId WITHOUT touching the
 * messageRouter. Subscription restoration is deferred to
 * {@link restoreSubscriptions} so callers can `registerLocalClient` first
 * — otherwise `subscribeToChannel` would fail with "unknown client" and
 * silently drop every restored subscription (R2 bug #1).
 *
 * Package 17: when the caller passes the fresh `userContext`, a session whose
 * stored userId is not the same subject is refused (treated as a new
 * connection) — a token alone no longer hands over someone's clientId and
 * subscriptions.
 */
async function resolveReconnection(
    req: http.IncomingMessage,
    sessionService: any,
    logger: any,
    metricsCollector: any = null,
    opts: ResolveOptions = {},
): Promise<ReconnectionResult> {
    let sessionToken: string | undefined;
    if ('sessionToken' in opts) {
        sessionToken = opts.sessionToken ?? undefined;
    } else if (queryResumeAllowed()) {
        const parsedUrl = url.parse(req.url!, true);
        const q = parsedUrl.query.sessionToken;
        sessionToken = typeof q === 'string' ? q : undefined;
        if (sessionToken) logger.warn('sessionToken received in the URL query (deprecated; send it in the first frame)');
    }

    if (sessionToken && sessionToken.trim() !== '') {
        if (metricsCollector) {
            try { metricsCollector.recordReconnectionAttempt(); } catch (e) { /* fail open */ }
            try { promMetrics.recordReconnectionAttempt(); } catch (e) { /* fail open */ }
        }

        const session = await sessionService.restoreSession(sessionToken);

        // A caller that passes the key without an identity (undefined or
        // null) fails closed: no subject, no restore.
        if (session && 'userContext' in opts) {
            const storedUser = session.userContext?.userId;
            const freshUser = opts.userContext?.userId;
            if (typeof storedUser !== 'string' || !storedUser || storedUser !== freshUser) {
                if (metricsCollector) {
                    try { metricsCollector.recordReconnectionFailure('subject_mismatch'); } catch (e) { /* fail open */ }
                    try { promMetrics.recordReconnectionFailure(); } catch (e) { /* fail open */ }
                }
                logger.warn('Session token presented by a different subject; issuing a new session', {
                    heldClientId: session.clientId,
                });
                return freshConnection();
            }
        }

        if (session) {
            logger.info(`Client reconnecting with session token, restoring clientId: ${session.clientId}`);
            return {
                clientId: session.clientId,
                sessionToken,
                userContext: session.userContext,
                restored: true,
                subscriptions: Array.isArray(session.subscriptions) ? session.subscriptions : [],
                sessionAgeMs: session.createdAt ? Date.now() - session.createdAt : 0,
            };
        }

        if (metricsCollector) {
            try { metricsCollector.recordReconnectionFailure('expired'); } catch (e) { /* fail open */ }
            try { promMetrics.recordReconnectionFailure(); } catch (e) { /* fail open */ }
        }
        logger.warn('Invalid or expired session token, treating as new connection');
    }

    return freshConnection();
}

/**
 * Default wait for the holder of a restored clientId to answer a ping
 * (RECONNECT_LIVE_PROBE_MS). Only paid when the clientId is still held by an
 * OPEN local socket; a refresh or url-change reconnect finds the old socket
 * already closing and never waits.
 */
const DEFAULT_LIVE_PROBE_MS = (() => {
    const n = parseInt(process.env.RECONNECT_LIVE_PROBE_MS || '', 10);
    return Number.isFinite(n) && n >= 0 ? n : 1500;
})();

function freshConnection(): ReconnectionResult {
    return {
        clientId: crypto.randomUUID(),
        sessionToken: null,
        userContext: null,
        restored: false,
        subscriptions: [],
        sessionAgeMs: null,
    };
}

/**
 * One socket per clientId. A sessionToken restore is honoured only when the
 * clientId's previous socket is gone. Without this, a second socket that
 * presents the same token (a duplicated tab — sessionStorage is copied with
 * it — or a scratch client that reused the browser's URL) silently took over
 * the clientId: registerLocalClient overwrote the entry, so authorize
 * results, error replies and call frames went to the newcomer, the
 * browser's own invite was refused with nothing on its screen, and closing
 * the newcomer "fixed" it.
 *
 * The reconnect protocol has no takeover intent, so a still-live holder
 * keeps the clientId and the newcomer is treated as a new connection (fresh
 * clientId, fresh session). The holder is asked with a protocol ping
 * (messageRouter.probeLocalSocket):
 *   - absent / closed → restore (refresh, page reload, url-change reconnect,
 *     StrictMode double-connect: the old socket is already closing).
 *   - unresponsive    → restore (network blip: the old socket is half-open
 *     and the liveness sweep will reap it; its close then skips teardown via
 *     the takeover guard in server.ts).
 *   - live            → refuse; issue a new clientId.
 *
 * Local only: a holder on another node is not probed (probeLocalSocket
 * answers 'absent'), which keeps the pre-existing behaviour there.
 */
async function refuseRestoreOverLiveSocket(
    resolved: ReconnectionResult,
    messageRouter: any,
    logger: any,
    metricsCollector: any = null,
    probeTimeoutMs: number = DEFAULT_LIVE_PROBE_MS,
): Promise<ReconnectionResult> {
    if (!resolved.restored) return resolved;
    if (!messageRouter || typeof messageRouter.probeLocalSocket !== 'function') return resolved;

    let state: string;
    try {
        state = await messageRouter.probeLocalSocket(resolved.clientId, probeTimeoutMs);
    } catch {
        state = 'absent';
    }

    if (state !== 'live') {
        if (state === 'unresponsive') {
            logger.info('sessionToken restore over an unresponsive socket; restoring the clientId', {
                clientId: resolved.clientId,
            });
        }
        return resolved;
    }

    const fresh = freshConnection();
    logger.warn('sessionToken presented by a second live socket; issued a new clientId', {
        heldClientId: resolved.clientId,
        newClientId: fresh.clientId,
    });
    if (metricsCollector) {
        try { metricsCollector.recordReconnectionFailure('second_live_socket'); } catch (e) { /* fail open */ }
        try { promMetrics.recordReconnectionFailure(); } catch (e) { /* fail open */ }
    }
    return fresh;
}

/**
 * Adapter satisfying the shape `enforceChannelPermission` expects off a
 * "service" instance (`messageRouter` / `logger` / `metricsCollector` /
 * `sendError(clientId, message, code?)`), so subscription restoration runs
 * through the SAME authz interceptor a fresh `{service:'subscribe',
 * action:'subscribe'}` (or chat/cursor/reaction/etc) call uses. The router's
 * own `sendError(clientId, code, message)` takes the opposite argument
 * order, hence the small wrapper rather than passing messageRouter through
 * directly.
 */
function authzServiceFor(messageRouter: any, logger: any, metricsCollector: any) {
    return {
        messageRouter,
        logger,
        metricsCollector,
        sendError(clientId: string, message: string, code: string = ErrorCodes.INVALID_MESSAGE): void {
            if (messageRouter && typeof messageRouter.sendError === 'function') {
                messageRouter.sendError(clientId, code, message);
            }
        },
    };
}

/**
 * Restore a reconnected client's channel subscriptions through the
 * messageRouter, with rollback on failure. The caller MUST have already
 * invoked `messageRouter.registerLocalClient(clientId, ...)`; otherwise
 * `subscribeToChannel` returns false (unknown client) and subscriptions
 * are silently lost.
 *
 * Every channel is re-checked against the CURRENT (post-reconnect) authz
 * state before it is restored — the same two-layer contract a fresh
 * `subscribe` action goes through (see subscribe-service.ts):
 *
 *   1. `enforceChannelPermission` — resolves the client's userContext off
 *      the (already-registered) messageRouter and runs
 *      `checkChannelPermission`. A revoked channel (removed from the
 *      user's current token/context) is denied here. On denial the
 *      interceptor has already sent the client an AUTHZ_CHANNEL_DENIED
 *      error frame.
 *   2. `messageRouter.subscribeToChannel(...)` — operator-pushed channel
 *      config (disabled channel / role not permitted). Returns `false` on
 *      denial (never throws) and has ALREADY sent the client an error
 *      frame in that case too.
 *
 * A denial at either layer means that one channel is skipped — it is
 * NOT restored, and does not throw or trigger the rollback path — while
 * every other channel is still evaluated. Only a thrown error (transport/
 * unexpected failure) rolls back the channels already restored so far and
 * returns `{ ok: false }`. On success (no thrown error) returns
 * `{ ok: true, restoredCount, deniedChannels }`.
 */
async function restoreSubscriptions(
    messageRouter: any,
    clientId: string,
    subscriptions: string[],
    logger: any,
    metricsCollector: any = null,
): Promise<
    | { ok: true; restoredCount: number; deniedChannels: string[] }
    | { ok: false; restoredCount: number; error: Error }
> {
    const restoredChannels: string[] = [];
    const deniedChannels: string[] = [];
    const authzService = authzServiceFor(messageRouter, logger, metricsCollector);
    try {
        for (const channel of subscriptions) {
            // Layer 1 — same authz interceptor a fresh subscribe uses.
            // Closes the "revoked access survives a reconnect" gap: restore
            // used to skip authz entirely and just replay whatever the
            // session had recorded.
            // NFR #142: a run channel's decision is asynchronous (owner from
            // the shared run map, a document reader from the platform); make
            // it first so the synchronous check below sees it.
            if (isTenantBoundChannel(channel)) {
                let ctx: any = null;
                try { ctx = messageRouter.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
                await preauthorizeTenantChannels(ctx, [channel]);
            }
            if (channel.startsWith('pipeline:run:')) {
                let ctx: any = null;
                try { ctx = messageRouter.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
                await preauthorizePipelineChannel(ctx, channel);
            }
            if (channel.startsWith('presence:doc:') || channel.startsWith('doc-comments:')) {
                let ctx: any = null;
                try { ctx = messageRouter.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
                await preauthorizeDocumentPresenceChannel(ctx, channel);
            }
            if (channel.startsWith('presence:wgnode:') || channel.startsWith('presence:loop:')) {
                let ctx: any = null;
                try { ctx = messageRouter.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
                await preauthorizeWorkNodePresenceChannel(ctx, channel);
            }
            if (!enforceChannelPermission(authzService, clientId, channel)) {
                deniedChannels.push(channel);
                logger.warn('Refusing to restore channel on reconnect — permission denied', {
                    clientId,
                    channel,
                });
                continue;
            }

            // Layer 2 — subscribeToChannel returns false (never throws) on
            // router-level denial. That return value must be honored: a
            // `false` here means the router already emitted the denial
            // error frame, and this channel must NOT be treated as
            // restored.
            const ok = await messageRouter.subscribeToChannel(clientId, channel);
            if (!ok) {
                deniedChannels.push(channel);
                logger.warn('Refusing to restore channel on reconnect — subscribeToChannel denied', {
                    clientId,
                    channel,
                });
                continue;
            }
            restoredChannels.push(channel);
        }
        logger.info('Subscription restoration complete', {
            clientId,
            channelCount: restoredChannels.length,
            deniedCount: deniedChannels.length,
        });
        return { ok: true, restoredCount: restoredChannels.length, deniedChannels };
    } catch (error: any) {
        logger.error(
            `Subscription restoration failed at channel ${restoredChannels.length + 1}/${subscriptions.length}, rolling back`,
            { clientId, restoredCount: restoredChannels.length, error: error.message },
        );

        for (const channel of restoredChannels) {
            try {
                await messageRouter.unsubscribeFromChannel(clientId, channel);
            } catch (rollbackError: any) {
                logger.error(`Rollback failed for channel ${channel}`, { error: rollbackError.message });
            }
        }
        return { ok: false, restoredCount: restoredChannels.length, error };
    }
}

/**
 * Handle WebSocket reconnection with session token recovery.
 *
 * NOTE: this combined entry-point is retained for backward compatibility
 * with existing tests/consumers. Production code (server.js) uses
 * {@link resolveReconnection} + `registerLocalClient` + {@link restoreSubscriptions}
 * directly so that subscription restoration runs against a registered
 * client (R2 bug #1).
 *
 * @returns { clientId, sessionToken, userContext, restored }
 */
async function handleReconnection(
    ws: any,
    req: http.IncomingMessage,
    sessionService: any,
    messageRouter: any,
    logger: any,
    metricsCollector: any = null,
): Promise<{ clientId: string; sessionToken: string | null; userContext: any | null; restored: boolean }> {
    const resolved = await refuseRestoreOverLiveSocket(
        await resolveReconnection(req, sessionService, logger, metricsCollector),
        messageRouter,
        logger,
        metricsCollector,
    );

    if (!resolved.restored) {
        return {
            clientId: resolved.clientId,
            sessionToken: resolved.sessionToken,
            userContext: resolved.userContext,
            restored: false,
        };
    }

    const result = await restoreSubscriptions(
        messageRouter,
        resolved.clientId,
        resolved.subscriptions,
        logger,
        metricsCollector,
    );

    if (!result.ok) {
        if (metricsCollector) {
            try { metricsCollector.recordReconnectionFailure('subscription_restore_failed'); } catch (e) { /* fail open */ }
            try { promMetrics.recordReconnectionFailure(); } catch (e) { /* fail open */ }
        }
        logger.warn('Falling back to new connection after subscription restore failure');
        return {
            clientId: crypto.randomUUID(),
            sessionToken: null,
            userContext: null,
            restored: false,
        };
    }

    if (metricsCollector) {
        try {
            metricsCollector.recordReconnectionSuccess(resolved.sessionAgeMs || 0);
            try { promMetrics.recordReconnectionSuccess(); } catch (e) { /* fail open */ }
        } catch (e) { /* fail open */ }
    }

    return {
        clientId: resolved.clientId,
        sessionToken: resolved.sessionToken,
        userContext: resolved.userContext,
        restored: true,
    };
}

export { handleReconnection, resolveReconnection, refuseRestoreOverLiveSocket, restoreSubscriptions };
