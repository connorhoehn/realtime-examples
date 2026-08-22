// src/realtime-fanout/call/resume-route.ts
//
// HTTP handler for `GET /api/calls/active` — the "resume call on refresh"
// data source. Browser-facing (bearer JWT, not HMAC service-auth) and
// scoped strictly to the authenticated user's own active calls.
//
// Wire contract (PINNED — frontend ResumeCallDialog depends on this shape):
//
//   GET /api/calls/active
//     Authorization: Bearer <cognito id-token>
//     200 → {
//       calls: [{
//         callId: string;
//         lobbyName: string;
//         callerId: string;
//         callerName?: string | null;
//         startedAt: string;            // ISO-8601
//         durationMs: number;           // server-computed at response time
//         participantUserIds: string[]; // other-participants only (≥1)
//         participantNames?: string[];  // same length as ids; index-paired
//       }]
//     }
//     401 → bearer missing/invalid (when SKIP_AUTH not enabled)
//     500 → store error
//
// Filter contract:
//   - A call only counts as "resumable" when it has ≥1 OTHER live
//     participant currently connected. If the user is the only one left,
//     skip it — rejoining a dead call is bad UX (and the in-memory
//     activeCalls map purges single-participant entries when the peer
//     departs anyway; this redundant filter covers the race window).
//   - Calls owned exclusively by other users (where THIS user has no
//     local clientId in the participants set) are never returned — auth
//     gates by current user identity per the privacy requirement.

import * as http from 'http';

import type { CallStateStore } from './CallStateStore';

/** Per-client identity surface the message-router already exposes. */
export interface ResumeMessageRouterLike {
    /**
     * Look up the local clientIds authed as a given userId across the
     * full cluster. Returns the existing `getClientsByUserId` shape
     * but with the convenience of a single-user lookup; callers wrap
     * the array form.
     */
    getClientsByUserId(
        userIds: string[],
        excludeClientId?: string | null,
    ): Promise<Array<{ clientId: string; userId: string; nodeId: string }>>;
}

export interface ResumeRouteDeps {
    stateStore: CallStateStore | null;
    messageRouter: (ResumeMessageRouterLike & {
        /** Optional local clientId → userId reverse lookup. Used when a
         *  BROADCAST call (no targetUserIds) leaves the identity-based
         *  resolution empty — without it, the resume dialog rendered
         *  with zero participant chips for broadcast calls. */
        getUserIdForClient?(clientId: string): string | null;
    }) | null;
    logger: {
        debug?: (...args: any[]) => void;
        info?: (...args: any[]) => void;
        warn?: (...args: any[]) => void;
        error?: (...args: any[]) => void;
    };
}

export interface ResumeCallRow {
    callId: string;
    lobbyName: string;
    callerId: string;
    callerName: string | null;
    startedAt: string;
    durationMs: number;
    participantUserIds: string[];
    participantNames: string[];
}

export interface ResumeListResponse {
    calls: ResumeCallRow[];
}

/**
 * Build the resume-call list for `authedUserId`. Pure function — no
 * HTTP plumbing — so the unit tests can drive it directly.
 *
 * Strategy:
 *   1. Find every connected clientId authed as `authedUserId`.
 *   2. Union of getCallIdsByClient over those clientIds = candidate set.
 *   3. For each candidate callId, load via getCall.
 *   4. Filter: must have ≥1 participantClientId that is NOT one of the
 *      authed user's own clientIds (so "you're alone in this call" is
 *      not surfaced).
 *   5. Resolve participantClientIds → userIds via the message-router
 *      reverse lookup (best-effort; falls back to the original userId
 *      list from targetUserIds if cross-node lookup misses).
 */
export async function buildResumeList(
    authedUserId: string,
    deps: ResumeRouteDeps,
    nowMs: number = Date.now(),
): Promise<ResumeListResponse> {
    if (!deps.stateStore || !deps.messageRouter) return { calls: [] };

    const myMatches = await deps.messageRouter.getClientsByUserId([authedUserId], null);
    const myClientIds = new Set<string>(
        Array.isArray(myMatches) ? myMatches.map((m) => m.clientId) : [],
    );

    // Candidate callIds = union over my live clients' calls PLUS the
    // durable userId index (F2, rm 2026-08-21). The clientId index alone
    // breaks the refresh journey: the new tab has a NEW clientId whose
    // reverse-index is empty, so the resume dialog never fired. The
    // userId index survives the refresh; stale entries in it are
    // liveness-filtered below (getCall returns null / no other live
    // participants). Privacy holds — the index only ever contains calls
    // this user registered into.
    const candidateCallIds = new Set<string>();
    for (const cid of myClientIds) {
        try {
            const ids = await deps.stateStore.getCallIdsByClient(cid);
            for (const callId of ids) candidateCallIds.add(callId);
        } catch (err: any) {
            deps.logger.warn?.('[resume-route] getCallIdsByClient failed', {
                clientId: cid,
                error: err && err.message,
            });
        }
    }
    const userIndexStore = deps.stateStore as CallStateStore & {
        getCallIdsByUser?: (userId: string) => Promise<string[]>;
    };
    if (typeof userIndexStore.getCallIdsByUser === 'function') {
        try {
            const ids = await userIndexStore.getCallIdsByUser(authedUserId);
            for (const callId of ids) candidateCallIds.add(callId);
        } catch (err: any) {
            deps.logger.warn?.('[resume-route] getCallIdsByUser failed', {
                userId: authedUserId,
                error: err && err.message,
            });
        }
    }
    if (candidateCallIds.size === 0) return { calls: [] };

    const rows: ResumeCallRow[] = [];
    for (const callId of candidateCallIds) {
        let view;
        try {
            view = await deps.stateStore.getCall(callId);
        } catch (err: any) {
            deps.logger.warn?.('[resume-route] getCall failed', {
                callId,
                error: err && err.message,
            });
            continue;
        }
        if (!view) continue;

        // Liveness-filter the other participants: registrations from
        // crashed/stale clients pass the not-mine check but nobody is
        // actually there — resumable ghost calls popped modal dialogs
        // over fresh pages for HOURS (4h state TTL). Three-state
        // isClientLive: false = dead-local (drop), true/null = keep.
        const liveFilter = (cid: string): boolean => {
            const probe = (deps.messageRouter as { isClientLive?: (id: string) => boolean | null })
                .isClientLive;
            if (typeof probe !== 'function') return true;
            try { return probe.call(deps.messageRouter, cid) !== false; } catch { return true; }
        };
        const otherClientIds = view.participantClientIds
            .filter((cid) => !myClientIds.has(cid))
            .filter(liveFilter);
        // Enforce the ≥1-other-participant rule. If the user is alone
        // we skip the call — rejoining nothing isn't worth a dialog.
        if (otherClientIds.length === 0) continue;

        // Best-effort reverse lookup: clientIds → (clientId, userId)[].
        // The router doesn't expose a direct clientId→userId getter on
        // the cluster level, but getClientsByUserId(targetUserIds) does
        // give us the matching pairs we can intersect with otherClientIds.
        let participantUserIds: string[] = [];
        let participantNames: string[] = [];
        try {
            const candidates = view.targetUserIds.filter((u) => u && u !== authedUserId);
            // Also include the caller — broadcast invites have targetUserIds=[]
            // but the caller is still a participant we want to surface.
            if (view.callerId && view.callerId !== authedUserId && !candidates.includes(view.callerId)) {
                candidates.push(view.callerId);
            }
            if (candidates.length > 0) {
                const peerMatches = await deps.messageRouter.getClientsByUserId(candidates, null);
                const liveOtherUserIds = new Set<string>();
                for (const m of peerMatches) {
                    if (otherClientIds.includes(m.clientId)) {
                        liveOtherUserIds.add(m.userId);
                    }
                }
                // Preserve the original ordering from targetUserIds + caller
                // so the dialog renders names in a stable order.
                participantUserIds = candidates.filter((u) => liveOtherUserIds.has(u));
                participantNames = participantUserIds.map((u) =>
                    u === view!.callerId && view!.callerName ? view!.callerName : u,
                );
            }
        } catch (err: any) {
            deps.logger.warn?.('[resume-route] peer reverse-lookup failed', {
                callId,
                error: err && err.message,
            });
        }

        // Broadcast calls carry no targetUserIds, so the identity-based
        // resolution above comes back empty — reverse-map the live other
        // clientIds directly when the router can.
        if (participantUserIds.length === 0
            && typeof deps.messageRouter.getUserIdForClient === 'function') {
            const seen = new Set<string>();
            for (const cid of otherClientIds) {
                try {
                    const uid = deps.messageRouter.getUserIdForClient(cid);
                    if (uid && uid !== authedUserId && !seen.has(uid)) {
                        seen.add(uid);
                        participantUserIds.push(uid);
                        participantNames.push(
                            uid === view.callerId && view.callerName ? view.callerName : uid,
                        );
                    }
                } catch { /* best-effort */ }
            }
        }

        // Fall back to whatever userId we can scrape — never let the dialog
        // surface a raw opaque clientId.
        if (participantUserIds.length === 0) {
            // Last-ditch fallback: callerId + targetUserIds minus self.
            const fb = (view.callerId && view.callerId !== authedUserId ? [view.callerId] : [])
                .concat(view.targetUserIds.filter((u) => u && u !== authedUserId));
            const deduped = Array.from(new Set(fb));
            participantUserIds = deduped;
            participantNames = deduped.map((u) =>
                u === view!.callerId && view!.callerName ? view!.callerName : u,
            );
        }

        const startedMs = typeof view.invitedAt === 'number' && view.invitedAt > 0
            ? view.invitedAt
            : nowMs;
        const durationMs = Math.max(0, nowMs - startedMs);

        rows.push({
            callId,
            lobbyName: view.lobbyName,
            callerId: view.callerId,
            callerName: view.callerName ?? null,
            startedAt: new Date(startedMs).toISOString(),
            durationMs,
            participantUserIds,
            participantNames,
        });
    }

    return { calls: rows };
}

/**
 * HTTP entrypoint — assumes bearer-token validation has already populated
 * `authedUserId`. The server.ts dispatcher handles the JWT path so the
 * same `validateToken` codepath used by /api/presence/channel/:c covers
 * dev SKIP_AUTH + JWKS verification without duplicate auth plumbing.
 */
export async function handleActiveCallsRequest(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
    authedUserId: string,
    deps: ResumeRouteDeps,
    corsHeaders: Record<string, string> = {},
): Promise<void> {
    try {
        if (!authedUserId) {
            res.writeHead(401, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'AUTH_TOKEN_MISSING', message: 'authed userId required' } }));
            return;
        }
        const body = await buildResumeList(authedUserId, deps);
        res.writeHead(200, {
            'Content-Type': 'application/json',
            // Resumable-call state is liveness — never cache.
            'Cache-Control': 'no-store',
            ...corsHeaders,
        });
        res.end(JSON.stringify(body));
    } catch (err: any) {
        deps.logger.error?.('[resume-route] active-calls failed', {
            error: err && err.message,
        });
        res.writeHead(500, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'failed to read active calls' } }));
    }
}
