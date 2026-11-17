// src/middleware/router-channel-access.ts
//
// The gateway router's `checkChannel` rule (realtime-modules
// ChannelAccessRouter). Since 0.146.0 the library's rooms, documents, chat
// sends, presence, reactions, cursors and activity history ask the router
// before acting on a channel; a router without `checkChannel` is trusted
// blindly (and RoomService / CRDTService log a warning saying so).
//
// The rule (aws-agentcore next-steps section 9, decision 2c):
//   - no authenticated user on the socket   refused
//   - an interview's guest                  refused, every channel
//   - `presence:*`                          open to any authenticated socket
//                                           (the presence service still runs
//                                           its own document / node roster
//                                           checks on subscribe)
//   - the socket's own activity feed        open (activity-feed.ts picked it)
//   - everything else                       the existing authority,
//                                           checkChannelPermission: org gate,
//                                           pipeline and document rules,
//                                           admin, then the JWT `channels`
//                                           claim. `reactions:` / `cursor:`
//                                           wrappers are judged on the channel
//                                           they wrap.

import { checkChannelPermission, AuthzError } from './authz-middleware';
import { activityFeedChannel } from '../realtime-fanout/activity/activity-feed';
import { isGuestContext, GUEST_REFUSAL_MESSAGE } from './interview-guest';

/** Service prefixes realtime-modules wraps a consumer's channel in (besides presence). */
const WRAPPED_SERVICE_PREFIXES = ['reactions:', 'cursor:'];

/** Null when the socket's user may use the channel; otherwise why not. */
export function routerChannelDenial(
    userContext: any,
    channel: string,
    logger: any = null,
    metricsCollector: any = null,
): string | null {
    if (!userContext || typeof userContext.userId !== 'string' || !userContext.userId) return 'Authentication required';
    if (typeof channel !== 'string' || channel.length === 0) return 'channel is required';
    // An interview's guest gets no channel here, before the presence and
    // activity-feed shortcuts (interview-guest.ts).
    if (isGuestContext(userContext)) return GUEST_REFUSAL_MESSAGE;
    if (channel.startsWith('presence:')) return null;
    if (channel === activityFeedChannel(userContext)) return null;
    const prefix = WRAPPED_SERVICE_PREFIXES.find((p) => channel.startsWith(p));
    const judged = prefix ? channel.slice(prefix.length) : channel;
    if (!judged) return 'channel is required';
    try {
        checkChannelPermission(userContext, judged, logger, metricsCollector);
        return null;
    } catch (err: any) {
        if (err instanceof AuthzError) return err.message || 'No permission for channel';
        return 'No permission for channel';
    }
}
