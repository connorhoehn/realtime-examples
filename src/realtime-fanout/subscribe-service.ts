// src/realtime-fanout/subscribe-service.ts
//
// Generic channel-subscribe multiplexer service.
//
// SCOPE — closes the "contract-ahead-of-server" gap (finding 2026-06-10,
// previously rejected as SERVICE_NOT_ENABLED via 6a6c51da). The
// realtime-modules `useWebSocket` hook exposes `subscribe(channel)` /
// `unsubscribe(channel)` helpers plus an auto-resubscribe-on-reconnect
// loop that all emit the SAME wire frame:
//
//     { service: 'subscribe', action: 'subscribe'|'unsubscribe', channel }
//
// (declared in event-catalog as `client.subscribe.subscribe` /
// `client.subscribe.unsubscribe`). Every feature service (chat, presence,
// cursor, reaction, crdt, …) owns its own typed subscribe action; this
// service is the generic fallback for consumers that just want raw
// channel traffic without a feature wrapper.
//
// SEMANTICS
//   - `subscribe`   → MessageRouter.subscribeToChannel(clientId, channel)
//                     behind the SAME `enforceChannelPermission` authz
//                     interceptor every other service uses. On success the
//                     client is wired into the raw channel fan-out and we
//                     send an ack `{ type:'subscribe', action:'subscribed',
//                     channel }`. After that the client receives whatever
//                     flows on that raw channel.
//   - `unsubscribe` → MessageRouter.unsubscribeFromChannel(clientId,
//                     channel) (no authz — leaving is always allowed),
//                     ack `{ type:'subscribe', action:'unsubscribed',
//                     channel }`.
//
// DENIAL CONTRACT (M3 gap #10): authz is enforced at TWO layers and
// neither produces a `subscribed` ack on denial —
//   1. `enforceChannelPermission` runs first; on denial it calls
//      `this.sendError(...)` with the rich AUTHZ_CHANNEL_DENIED envelope
//      and returns false → we early-return, no ack.
//   2. `subscribeToChannel` itself returns `false` when operator-pushed
//      channel config (DC v0.36.0 ChannelConfig: disabled channel / role
//      not permitted) denies the subscription — the ROUTER emits the
//      AUTHZ_CHANNEL_DENIED error frame, so again we just early-return
//      with no ack. This is the "subscribeToChannel false-return = denial"
//      contract from M3 gap #10.
//
// CLEANUP — the router already drops a client's channel subscriptions in
// its own disconnect path (`unregisterLocalClient` →
// `unsubscribeFromChannel` for each tracked channel). This service keeps a
// per-client set of channels IT subscribed so `onClientDisconnect` can
// proactively release them through the same router method other services
// use, matching the RoomService / CursorService cleanup pattern and
// keeping our local bookkeeping consistent if the service is ever queried
// for stats.
//
// Mirrors RoomService's shape: options-bag constructor, narrow
// MessageRouter contract, an `onClientDisconnect` hook the server wires
// through its disconnect loop, a `sendError` envelope, and a
// `shutdown`/`dispose` pair.

import { PHOTO_CHANNEL_PREFIX, preauthorizePhotoChannel } from './photo-channel-access';
import { enforceChannelPermission } from './authz-interceptor';
import { isDocWorkChannel } from './doc-work-service';
import { ErrorCodes } from '../utils/error-codes';
import { DOC_COMMENTS_PREFIX, DOC_PRESENCE_PREFIX, documentOfPresenceChannel, getDocumentPresenceAccess } from './doc-presence-access';

/** The service surface `gateRawChannelSubscribe` needs (every gateway service has it). */
export interface ChannelGateHost {
    messageRouter: { getClientData?(clientId: string): any } | null;
    logger: any;
    metricsCollector?: any;
    sendError(clientId: string, message: string, code?: string): void;
}

/**
 * The raw-channel subscribe gate (Loop 29c / NFR #176): any service that puts
 * a client on an arbitrary channel through `messageRouter.subscribeToChannel`
 * must pass this first — the `subscribe` multiplexer, and the library's
 * `social` / `activity` services, which used to subscribe any channel with no
 * check at all.
 *
 *   0  `doc-work:*` / `doc-work-scope:*` — refused (only doc-work checks them)
 *   0b `doc:<id>` / `doc-comments:<id>` — platform-api `document:read` (NFR #149)
 *   1  enforceChannelPermission — JWT channels claim, org gate, run channels
 *
 * Returns true when allowed; on refusal the error frame has been sent.
 */
export async function gateRawChannelSubscribe(host: ChannelGateHost, clientId: string, channel: string): Promise<boolean> {
    if (isDocWorkChannel(channel)) {
        host.sendError(
            clientId,
            'doc-work channels are subscribed through the doc-work service, which checks document access',
            ErrorCodes.AUTHZ_CHANNEL_DENIED,
        );
        return false;
    }
    const access = getDocumentPresenceAccess();
    const raw = channel.startsWith(DOC_COMMENTS_PREFIX) ? channel.slice(DOC_COMMENTS_PREFIX.length)
        : channel.startsWith(DOC_PRESENCE_PREFIX) ? channel.slice(DOC_PRESENCE_PREFIX.length) : null;
    if (access && raw !== null) {
        const documentId = documentOfPresenceChannel(`${DOC_PRESENCE_PREFIX}${raw}`);
        let ctx: any = null;
        try { ctx = host.messageRouter?.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
        if (!documentId || !(await access.authorize(ctx, documentId))) {
            host.sendError(clientId, 'No permission for this document', ErrorCodes.AUTHZ_CHANNEL_DENIED);
            return false;
        }
    }
    if (channel.startsWith(PHOTO_CHANNEL_PREFIX)) {
        let ctx: any = null;
        try { ctx = host.messageRouter?.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
        if (!(await preauthorizePhotoChannel(ctx, channel))) {
            host.sendError(clientId, 'No permission for this photo', ErrorCodes.AUTHZ_CHANNEL_DENIED);
            return false;
        }
    }
    return enforceChannelPermission(host, clientId, channel);
}

/** Narrow MessageRouter surface this service depends on. */
export interface SubscribeMessageRouter {
    subscribeToChannel(clientId: string, channel: string): Promise<boolean> | boolean;
    unsubscribeFromChannel(clientId: string, channel: string): Promise<void> | void;
    sendToClient(clientId: string, message: any): any;
    getClientData?(clientId: string): any;
}

export interface SubscribeLogger {
    debug(...args: any[]): void;
    info(...args: any[]): void;
    warn(...args: any[]): void;
    error(...args: any[]): void;
}

export interface SubscribeServiceOptions {
    messageRouter: SubscribeMessageRouter;
    logger: SubscribeLogger;
    /**
     * Metrics collector — passed straight through to
     * `enforceChannelPermission` (which forwards it to
     * `checkChannelPermission`). May be a no-op stub in tests.
     */
    metricsCollector?: any;
}

const ALLOWED_ACTIONS = new Set(['subscribe', 'unsubscribe']);

// Reuse the same channel-name guard the validator applies so a frame that
// somehow reaches us with a malformed channel is rejected here too rather
// than handed to the router. 1-50 chars, alphanumeric + : _ - .
const CHANNEL_NAME_PATTERN = /^[a-zA-Z0-9_:-]{1,50}$/;

export class SubscribeService {
    // Public so `enforceChannelPermission` can resolve them off the
    // service instance (it reads service.messageRouter / .logger /
    // .metricsCollector / .sendError) — same contract chat/cursor/etc use.
    messageRouter: SubscribeMessageRouter;
    logger: SubscribeLogger;
    metricsCollector: any;

    /** Reverse index: which raw channels each LOCAL client subscribed via
     *  THIS service. Used purely for proactive disconnect cleanup. */
    private clientToChannels = new Map<string, Set<string>>();

    constructor(opts: SubscribeServiceOptions) {
        if (!opts || !opts.messageRouter) {
            throw new Error('SubscribeService: messageRouter is required');
        }
        if (!opts.logger) {
            throw new Error('SubscribeService: logger is required');
        }
        this.messageRouter = opts.messageRouter;
        this.logger = opts.logger;
        this.metricsCollector = opts.metricsCollector ?? null;
    }

    // -----------------------------------------------------------------
    // WS action surface
    // -----------------------------------------------------------------

    async handleAction(
        clientId: string,
        action: string,
        data: { channel?: unknown } | null | undefined,
    ): Promise<void> {
        try {
            if (!ALLOWED_ACTIONS.has(action)) {
                this.sendError(clientId, `Unknown subscribe action: ${action}`);
                return;
            }

            const channel = data && typeof data.channel === 'string' ? data.channel : '';
            if (!channel) {
                this.sendError(
                    clientId,
                    'channel is required',
                    ErrorCodes.INVALID_CHANNEL_NAME,
                );
                return;
            }
            if (!CHANNEL_NAME_PATTERN.test(channel)) {
                this.sendError(
                    clientId,
                    'Invalid channel name format: must be 1-50 characters, alphanumeric with hyphens/underscores/colons only',
                    ErrorCodes.INVALID_CHANNEL_NAME,
                );
                return;
            }

            if (action === 'subscribe') {
                await this.handleSubscribe(clientId, channel);
            } else {
                await this.handleUnsubscribe(clientId, channel);
            }
        } catch (error: any) {
            this.logger.error(
                `Error handling subscribe action ${action} for client ${clientId}:`,
                { error: error && error.message },
            );
            this.sendError(clientId, 'Internal server error');
        }
    }

    private async handleSubscribe(clientId: string, channel: string): Promise<void> {
        // Layers 0/0b/1 — doc-work refusal, `document:read` for doc channels,
        // then the channel interceptor (shared with social/activity, Loop 29c).
        if (!(await gateRawChannelSubscribe(this, clientId, channel))) {
            return;
        }

        // Layer 2 — router-level operator channel config. A `false` return is
        // the denial signal (M3 gap #10): the router has ALREADY emitted the
        // AUTHZ_CHANNEL_DENIED error frame, so we must NOT send a `subscribed`
        // ack. (subscribeToChannel also returns false for an unknown client,
        // which is likewise a no-ack case.)
        const ok = await Promise.resolve(this.messageRouter.subscribeToChannel(clientId, channel));
        if (!ok) {
            return;
        }

        let mine = this.clientToChannels.get(clientId);
        if (!mine) {
            mine = new Set();
            this.clientToChannels.set(clientId, mine);
        }
        mine.add(channel);

        this.logger.debug('[subscribe] client subscribed to raw channel', { clientId, channel });
        this.send(clientId, { type: 'subscribe', action: 'subscribed', channel });
    }

    private async handleUnsubscribe(clientId: string, channel: string): Promise<void> {
        // Leaving a channel is always permitted — no authz gate. Idempotent:
        // the router no-ops for a channel the client isn't subscribed to.
        await Promise.resolve(this.messageRouter.unsubscribeFromChannel(clientId, channel));

        const mine = this.clientToChannels.get(clientId);
        if (mine) {
            mine.delete(channel);
            if (mine.size === 0) this.clientToChannels.delete(clientId);
        }

        this.logger.debug('[subscribe] client unsubscribed from raw channel', { clientId, channel });
        this.send(clientId, { type: 'subscribe', action: 'unsubscribed', channel });
    }

    // -----------------------------------------------------------------
    // Disconnect cleanup
    // -----------------------------------------------------------------

    /**
     * Proactively release every raw channel this client subscribed via this
     * service. The server's disconnect loop also runs the router's own
     * per-client channel teardown (`unregisterLocalClient`), so this is
     * belt-and-suspenders for our local bookkeeping + an explicit
     * unsubscribe through the same router method other services use.
     * Named `onClientDisconnect` so the server's disconnect loop
     * (`service.handleDisconnect || service.onClientDisconnect`) picks it up.
     */
    async onClientDisconnect(clientId: string): Promise<void> {
        const channels = this.clientToChannels.get(clientId);
        if (!channels || channels.size === 0) return;
        for (const channel of Array.from(channels)) {
            try {
                await Promise.resolve(this.messageRouter.unsubscribeFromChannel(clientId, channel));
            } catch (e: any) {
                this.logger.warn(
                    `[subscribe] disconnect cleanup failed for ${clientId}/${channel}: ${e?.message ?? e}`,
                );
            }
        }
        this.clientToChannels.delete(clientId);
    }

    async dispose(): Promise<void> {
        this.clientToChannels.clear();
    }

    /** Server invokes shutdown on every service; alias to dispose. */
    async shutdown(): Promise<void> {
        return this.dispose();
    }

    // -----------------------------------------------------------------
    // Utility
    // -----------------------------------------------------------------

    private send(clientId: string, message: any): void {
        try {
            this.messageRouter.sendToClient(clientId, message);
        } catch {
            /* never let a send failure break the action path */
        }
    }

    /**
     * Rich error envelope — signature matches what `enforceChannelPermission`
     * expects (`sendError(clientId, message, code?)`). On authz denial the
     * interceptor calls this with the AuthzError's code/message.
     */
    sendError(clientId: string, message: string, code: string = ErrorCodes.INVALID_MESSAGE): void {
        this.send(clientId, {
            type: 'error',
            service: 'subscribe',
            code,
            message,
            timestamp: new Date().toISOString(),
        });
    }

    getStats(): { stateful: true; trackedClients: number; trackedSubscriptions: number } {
        let subs = 0;
        for (const set of this.clientToChannels.values()) subs += set.size;
        return {
            stateful: true,
            trackedClients: this.clientToChannels.size,
            trackedSubscriptions: subs,
        };
    }
}

export default SubscribeService;
