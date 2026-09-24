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
