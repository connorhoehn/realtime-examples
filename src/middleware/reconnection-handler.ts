// src/middleware/reconnection-handler.ts
import * as url from 'url';
import * as crypto from 'crypto';
import * as promMetrics from '../observability/metrics';
import * as http from 'http';

export interface ReconnectionResult {
    clientId: string;
    sessionToken: string | null;
    userContext: any | null;
    restored: boolean;
    subscriptions: string[];
    sessionAgeMs: number | null;
}

export type RestoreResult =
    | { ok: true; restoredCount: number }
    | { ok: false; restoredCount: number; error: Error };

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
 * Restore a reconnected client's channel subscriptions through the
 * messageRouter, with rollback on failure. The caller MUST have already
 * invoked `messageRouter.registerLocalClient(clientId, ...)`; otherwise
 * `subscribeToChannel` returns false (unknown client) and subscriptions
 * are silently lost.
 *
 * On any subscribe failure, all already-restored channels are
 * unsubscribed and the function returns `{ ok: false }`. On success
 * returns `{ ok: true, restoredCount }`.
 */
async function restoreSubscriptions(
    messageRouter: any,
    clientId: string,
    subscriptions: string[],
    logger: any,
): Promise<{ ok: true; restoredCount: number } | { ok: false; restoredCount: number; error: Error }> {
    const restoredChannels: string[] = [];
    try {
        for (const channel of subscriptions) {
            await messageRouter.subscribeToChannel(clientId, channel);
            restoredChannels.push(channel);
        }
        logger.info('Subscription restoration complete', {
            clientId,
            channelCount: restoredChannels.length,
        });
        return { ok: true, restoredCount: restoredChannels.length };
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

    const result = await restoreSubscriptions(messageRouter, resolved.clientId, resolved.subscriptions, logger);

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
