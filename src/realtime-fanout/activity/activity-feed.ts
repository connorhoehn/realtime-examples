// src/realtime-fanout/activity/activity-feed.ts
//
// Security review 2026-11-07, package 17: the activity feed is per tenant.
//
// realtime-modules' ActivityService publishes every event to one channel,
// `activity:broadcast`, and auto-subscribes every socket to it on connect —
// so every tenant of the deployment saw every other tenant's activity, and
// the shared history list grew with all of it. The library is not edited
// here; the gateway's guards (raw-channel-guards.ts guardActivityService,
// pipeline-activity.ts) translate the broadcast name to the caller's own feed:
//
//   token with an org     → `org:<orgId>:activity` (the org gate already
//                           refuses another org's `org:` channel)
//   org-less, real auth   → `activity:viewer:<userId>` — the person's own
//                           list; an org-less token shares a feed with nobody
//   org-less, SKIP_AUTH   → `activity:broadcast`, the old shared feed, for the
//                           local examples that run without orgs
//
// `detail` is capped at ACTIVITY_DETAIL_MAX_BYTES of JSON; bigger events are
// refused rather than truncated (a cut JSON value is not a smaller value).

import { skipAuthEnabled } from '../../middleware/skip-auth-guard';

export const ACTIVITY_BROADCAST_CHANNEL = 'activity:broadcast';
export const ACTIVITY_VIEWER_PREFIX = 'activity:viewer:';
export const ACTIVITY_DETAIL_MAX_BYTES = 4096;

export function activityViewerChannel(userId: string): string {
    return `${ACTIVITY_VIEWER_PREFIX}${userId}`;
}

/** The feed a socket publishes to, is subscribed to and reads history from; null without an identity. */
export function activityFeedChannel(
    userContext: { userId?: unknown; orgId?: unknown } | null | undefined,
    env: Record<string, string | undefined> = process.env,
): string | null {
    const orgId = typeof userContext?.orgId === 'string' && userContext.orgId.trim() ? userContext.orgId.trim() : null;
    if (orgId) return `org:${orgId}:activity`;
    if (skipAuthEnabled(env as NodeJS.ProcessEnv)) return ACTIVITY_BROADCAST_CHANNEL;
    const userId = typeof userContext?.userId === 'string' && userContext.userId ? userContext.userId : null;
    return userId ? activityViewerChannel(userId) : null;
}

/** Bytes of the detail's JSON, or Infinity when it cannot be serialised. */
export function activityDetailBytes(detail: unknown): number {
    try {
        return Buffer.byteLength(JSON.stringify(detail ?? {}) ?? '', 'utf8');
    } catch {
        return Infinity;
    }
}
