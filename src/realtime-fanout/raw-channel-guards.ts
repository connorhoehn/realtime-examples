// src/realtime-fanout/raw-channel-guards.ts
//
// Loop 29c / NFR #176: the library's `social` and `activity` services call
// `messageRouter.subscribeToChannel(clientId, channelId)` with whatever channel
// the frame names — no authz hook. That put any socket on `chat:dm:*`,
// `doc-comments:*`, `pipeline:run:*` or another org's channels, and
// `activity.getHistory` read any channel's stored history.
//
// These wrappers run the same gate the `subscribe` multiplexer runs
// (`gateRawChannelSubscribe`) before the library sees the frame:
//
//   social.subscribe     → gateRawChannelSubscribe(channelId)
//   activity.subscribe   → `activity:broadcast` means the caller's own tenant
//                          feed (activity-feed.ts); any other channel gated
//   activity.getHistory  → the caller's own feed only; anything else refused
//   activity.publish     → sent to the caller's own feed, `detail` ≤ 4 KB
//
// The legit caller (frontend useActivityBus) uses `activity:broadcast` only;
// nothing in the frontend sends `social` frames.

import { gateRawChannelSubscribe, type ChannelGateHost } from './subscribe-service';
import { ErrorCodes } from '../utils/error-codes';
import { enforceChannelPermission } from './authz-interceptor';
import { checkChannelPermission, AuthzError } from '../middleware/authz-middleware';
import {
    ACTIVITY_BROADCAST_CHANNEL,
    ACTIVITY_DETAIL_MAX_BYTES,
    activityDetailBytes,
    activityFeedChannel,
} from './activity/activity-feed';
import { serviceAuthDevOpen, skipAuthEnabled } from '../middleware/skip-auth-guard';

export { ACTIVITY_BROADCAST_CHANNEL };

type ActionService = ChannelGateHost & { handleAction(clientId: string, action: string, data: any): Promise<unknown> };

/** The library surface the activity guard publishes through. */
type ActivityService = ActionService & {
    messageRouter: (ChannelGateHost['messageRouter'] & { sendToChannel?(channel: string, message: any): unknown }) | null;
    historyStore?: { append(channelId: string, event: any): Promise<void> };
    sendToClient?(clientId: string, message: any): void;
    onClientConnect?(clientId: string): Promise<void>;
};

function channelOf(data: any): string {
    return typeof data?.channelId === 'string' ? data.channelId : '';
}

/** `social.subscribe` passes the raw-channel gate first. */
export function guardSocialService<T extends ActionService>(service: T): T {
    const inner = service.handleAction.bind(service);
    service.handleAction = async (clientId: string, action: string, data: any) => {
        if (action === 'subscribe') {
            const channel = channelOf(data);
            // An empty/oversized id falls through to the library's own validation.
            if (channel && !(await gateRawChannelSubscribe(service, clientId, channel))) return;
        }
        return inner(clientId, action, data);
    };
    return service;
}

/**
 * Package 17: the activity feed is the caller's tenant feed (activity-feed.ts).
 * `activity:broadcast` in a frame names "my feed"; another channel is gated
 * like any raw subscribe; history is the caller's own feed only; a publish goes
 * to the caller's feed with its `detail` capped; and the connect-time
 * auto-subscribe joins the caller's feed instead of the shared one.
 */
export function guardActivityService<T extends ActivityService>(service: T, env: Record<string, string | undefined> = process.env): T {
    const inner = service.handleAction.bind(service);
    const feedOf = (clientId: string): string | null => {
        let ctx: any = null;
        try { ctx = service.messageRouter?.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
        return activityFeedChannel(ctx, env);
    };
    const isOwnFeed = (channel: string, feed: string | null) => channel === ACTIVITY_BROADCAST_CHANNEL || (feed !== null && channel === feed);

    service.handleAction = async (clientId: string, action: string, data: any) => {
        const channel = channelOf(data);
        const feed = feedOf(clientId);
        if (action === 'subscribe' || action === 'unsubscribe') {
            if (channel && isOwnFeed(channel, feed)) {
                if (!feed) {
                    service.sendError(clientId, 'No activity feed for this connection', ErrorCodes.AUTHZ_CHANNEL_DENIED);
                    return;
                }
                return inner(clientId, action, { ...data, channelId: feed });
            }
            if (action === 'subscribe' && channel && !(await gateRawChannelSubscribe(service, clientId, channel))) return;
        } else if (action === 'getHistory') {
            if (!feed || (channel && !isOwnFeed(channel, feed))) {
                service.sendError(clientId, 'Activity history is only kept for your own feed', ErrorCodes.AUTHZ_CHANNEL_DENIED);
                return;
            }
            return inner(clientId, action, { ...data, channelId: feed });
        } else if (action === 'publish') {
            return publishToFeed(service, clientId, data, feed);
        }
        return inner(clientId, action, data);
    };

    service.onClientConnect = async (clientId: string) => {
        if (!feedOf(clientId)) return;
        try {
            await service.handleAction(clientId, 'subscribe', { channelId: ACTIVITY_BROADCAST_CHANNEL });
        } catch (err: any) {
            service.logger?.error?.('Failed to auto-subscribe client to its activity feed', { clientId, errorMessage: err?.message });
        }
    };
    return service;
}

/** The library's handlePublish, sent to the caller's feed instead of the shared channel. */
async function publishToFeed(service: ActivityService, clientId: string, data: any, feed: string | null): Promise<void> {
    const event = data?.event;
    if (!event || typeof event !== 'object') {
        service.sendError(clientId, 'event object is required');
        return;
    }
    if (!event.eventType || typeof event.eventType !== 'string') {
        service.sendError(clientId, 'event.eventType is required (string)');
        return;
    }
    if (activityDetailBytes(event.detail) > ACTIVITY_DETAIL_MAX_BYTES) {
        service.sendError(clientId, `event.detail must be at most ${ACTIVITY_DETAIL_MAX_BYTES} bytes of JSON`, ErrorCodes.INVALID_MESSAGE);
        return;
    }
    if (!feed) {
        service.sendError(clientId, 'No activity feed for this connection', ErrorCodes.AUTHZ_CHANNEL_DENIED);
        return;
    }
    const clientData = service.messageRouter?.getClientData?.(clientId) ?? null;
    const userId = clientData?.userContext?.userId ?? null;
    const displayName = clientData?.metadata?.displayName
        ?? clientData?.userContext?.displayName
        ?? clientData?.userContext?.username
        ?? userId
        ?? 'anonymous';
    const timestamp = new Date().toISOString();
    const payload = { eventType: event.eventType, detail: event.detail || {}, timestamp, userId, displayName };
    service.historyStore?.append(feed, payload)
        .catch((err: any) => service.logger?.error?.('Failed to persist activity event', { errorMessage: err?.message }));
    await service.messageRouter?.sendToChannel?.(feed, { type: 'activity:event', payload });
    service.sendToClient?.(clientId, { type: 'activity', action: 'published', eventType: event.eventType, timestamp });
}

/**
 * Library actions that take a `channel` but skip the service's authz hook
 * (NFR #176): chat.history / members / receipts / addMembers, cursor.update /
 * get, reaction.send. Each now runs enforceChannelPermission first — the same
 * check the service's own subscribe/join runs, so a client that could join
 * the channel still can. Frames without a channel fall through to the
 * library's own validation.
 */
export function guardChannelActions<T extends ActionService>(service: T, actions: readonly string[]): T {
    const gated = new Set(actions);
    const inner = service.handleAction.bind(service);
    service.handleAction = async (clientId: string, action: string, data: any) => {
        if (gated.has(action) && typeof data?.channel === 'string' && data.channel) {
            if (!enforceChannelPermission(service, clientId, data.channel)) return;
        }
        return inner(clientId, action, data);
    };
    return service;
}

/** CRDT actions whose policy is checked on `doc:<documentId>` but which act on `data.channel`. */
export const CRDT_CHANNEL_BOUND_ACTIONS = ['restoreSnapshot', 'clearDocument', 'saveVersion', 'seedDocument'] as const;

/**
 * NFR #176: `crdt.restoreSnapshot / clearDocument / saveVersion / seedDocument`
 * authorize `doc:<data.documentId>` when a documentId is sent, then act on
 * `data.channel` — so permission on document A restored/cleared document B.
 * When both are sent they must name the same document. (The app sends only
 * `channel`, which the policy then checks itself.)
 */
export function guardCrdtChannelBinding<T extends ActionService>(service: T): T {
    const bound = new Set<string>(CRDT_CHANNEL_BOUND_ACTIONS);
    const inner = service.handleAction.bind(service);
    service.handleAction = async (clientId: string, action: string, data: any) => {
        if (bound.has(action) && typeof data?.documentId === 'string' && data.documentId
            && typeof data?.channel === 'string' && data.channel && data.channel !== `doc:${data.documentId}`) {
            service.sendError(clientId, 'channel and documentId name different documents', ErrorCodes.AUTHZ_CHANNEL_DENIED);
            return;
        }
        return inner(clientId, action, data);
    };
    return service;
}

/**
 * NFR #176: POST /hooks/pipeline/:path — `verify` when PIPELINE_WEBHOOK_SECRET
 * is set; `dev-open` (unsigned accepted) only when the process is explicitly
 * dev-open; otherwise `refuse` (503). It used to accept unsigned whenever the
 * secret was unset.
 */
export function webhookSecretMode(env: Record<string, string | undefined>): 'verify' | 'dev-open' | 'refuse' {
    if ((env.PIPELINE_WEBHOOK_SECRET ?? '').length > 0) return 'verify';
    if (serviceAuthDevOpen(env as NodeJS.ProcessEnv) || skipAuthEnabled(env as NodeJS.ProcessEnv)) return 'dev-open';
    return 'refuse';
}

/**
 * NFR #176: the channel rule the WS join/subscribe applies
 * (checkChannelPermission: JWT channels claim, org gate, run channels), for the
 * browser HTTP routes that read or change one channel — chat history, pins,
 * the presence snapshot. Null when allowed, else the refusal message.
 */
export function browserChannelDenial(userContext: any, channel: string, logger?: any, metricsCollector?: any): string | null {
    if (!userContext) return 'User context not found';
    try {
        checkChannelPermission(userContext, channel, logger, metricsCollector);
        return null;
    } catch (err: any) {
        if (err instanceof AuthzError) return err.message || 'No permission for this channel';
        throw err;
    }
}

/**
 * NFR #176: `room.join` / `room.leave` took `userId` from the payload, so a
 * socket could join a room as someone else, or evict them. With real auth the
 * socket's verified identity replaces it. Under SKIP_AUTH (one tab acting as
 * several users via `?as=`) the payload hint still applies — the same rule
 * the call service's callerId check uses.
 */
export function guardRoomIdentity<T extends ActionService>(service: T, env: Record<string, string | undefined> = process.env): T {
    const inner = service.handleAction.bind(service);
    service.handleAction = async (clientId: string, action: string, data: any) => {
        if ((action === 'join' || action === 'leave') && !skipAuthEnabled(env as NodeJS.ProcessEnv) && data && typeof data === 'object' && 'userId' in data) {
            const userId = service.messageRouter?.getClientData?.(clientId)?.userContext?.userId;
            const { userId: _claimed, ...rest } = data;
            data = typeof userId === 'string' && userId ? { ...rest, userId } : rest;
        }
        return inner(clientId, action, data);
    };
    return service;
}
