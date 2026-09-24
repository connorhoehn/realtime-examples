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
//   activity.subscribe   → `activity:broadcast` as before; any other channel gated
//   activity.getHistory  → only `activity:broadcast` (the one channel the library
//                          ever appends history to); anything else refused
//
// The legit caller (frontend useActivityBus) uses `activity:broadcast` only;
// nothing in the frontend sends `social` frames.

import { gateRawChannelSubscribe, type ChannelGateHost } from './subscribe-service';
import { ErrorCodes } from '../utils/error-codes';
import { enforceChannelPermission } from './authz-interceptor';
import { checkChannelPermission, AuthzError } from '../middleware/authz-middleware';

export const ACTIVITY_BROADCAST_CHANNEL = 'activity:broadcast';

type ActionService = ChannelGateHost & { handleAction(clientId: string, action: string, data: any): Promise<unknown> };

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

/** `activity.subscribe` beyond the broadcast channel is gated; history is the broadcast channel only. */
export function guardActivityService<T extends ActionService>(service: T): T {
    const inner = service.handleAction.bind(service);
    service.handleAction = async (clientId: string, action: string, data: any) => {
        if (action === 'subscribe') {
            const channel = channelOf(data);
            if (channel && channel !== ACTIVITY_BROADCAST_CHANNEL && !(await gateRawChannelSubscribe(service, clientId, channel))) return;
        } else if (action === 'getHistory') {
            const channel = channelOf(data);
            if (channel && channel !== ACTIVITY_BROADCAST_CHANNEL) {
                service.sendError(clientId, 'Activity history is only kept for the broadcast feed', ErrorCodes.AUTHZ_CHANNEL_DENIED);
                return;
            }
        }
        return inner(clientId, action, data);
    };
    return service;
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
    if (env.SERVICE_AUTH_DEV_OPEN === 'true' || env.SKIP_AUTH === 'true') return 'dev-open';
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
        if ((action === 'join' || action === 'leave') && env.SKIP_AUTH !== 'true' && data && typeof data === 'object' && 'userId' in data) {
            const userId = service.messageRouter?.getClientData?.(clientId)?.userContext?.userId;
            const { userId: _claimed, ...rest } = data;
            data = typeof userId === 'string' && userId ? { ...rest, userId } : rest;
        }
        return inner(clientId, action, data);
    };
    return service;
}
