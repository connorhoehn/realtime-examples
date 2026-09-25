// src/middleware/reconnection-handler.ts
import * as url from 'url';
import * as crypto from 'crypto';
import * as promMetrics from '../observability/metrics';
import * as http from 'http';
import { enforceChannelPermission } from '../realtime-fanout/authz-interceptor';
import { preauthorizePipelineChannel } from '../pipeline-bridge/run-access';
import { preauthorizeDocumentPresenceChannel } from '../realtime-fanout/doc-presence-access';
import { preauthorizePhotoChannel } from '../realtime-fanout/photo-channel-access';
import { preauthorizeWorkNodePresenceChannel } from '../realtime-fanout/work-node-presence-access';
import { ErrorCodes } from '../utils/error-codes';

interface ReconnectionResult {
    clientId: string;
    sessionToken: string | null;
    userContext: any | null;
    restored: boolean;
    subscriptions: string[];
    sessionAgeMs: number | null;
}

/**
 * Resolve a session token (if any) into a clientId WITHOUT touching the
 * messageRouter. Subscription restoration is deferred to
 * {@link restoreSubscriptions} so callers can `registerLocalClient` first
 * — otherwise `subscribeToChannel` would fail with "unknown client" and
 * silently drop every restored subscription (R2 bug #1).
 */
async function resolveReconnection(
    req: http.IncomingMessage,
    sessionService: any,
    logger: any,
    metricsCollector: any = null,
): Promise<ReconnectionResult> {
    const parsedUrl = url.parse(req.url!, true);
    const sessionToken = parsedUrl.query.sessionToken as string | undefined;

    if (sessionToken && sessionToken.trim() !== '') {
        if (metricsCollector) {
            try { metricsCollector.recordReconnectionAttempt(); } catch (e) { /* fail open */ }
            try { promMetrics.recordReconnectionAttempt(); } catch (e) { /* fail open */ }
        }

        const session = await sessionService.restoreSession(sessionToken);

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
            if (channel.startsWith('photo:')) {
                let ctx: any = null;
                try { ctx = messageRouter.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
                await preauthorizePhotoChannel(ctx, channel);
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
    const resolved = await resolveReconnection(req, sessionService, logger, metricsCollector);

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

export { handleReconnection, resolveReconnection, restoreSubscriptions };
