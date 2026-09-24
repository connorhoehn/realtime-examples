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
