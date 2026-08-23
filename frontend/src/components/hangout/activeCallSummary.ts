// "Who's on a call right now" — the data behind the header's
// CallPresenceIndicator.
//
// Rooms answer this per row (HangoutRoomRow's face pile + count). Ad-hoc
// calls — global-hangout and `dm:` lobbies — are not room rows, so
// before this there was no at-a-glance signal that a call was running:
// you found out only if you were rung.
//
// Extracted from AppLayout because the rules (busiest lobby wins, count
// outruns names) are worth testing on their own.

/** Shape of the hangout domain's inCallUserCalls entries. */
export interface CallMembership {
    lobbyName: string;
    callId: string;
}

export interface ActiveCallSummary {
    lobbyName: string;
    /** Everyone on the call, including people whose display name hasn't
     *  resolved yet — so the badge never under-reports. */
    count: number;
    /** Only the people we can actually name, for the face pile. */
    participants: Array<{ userId: string; name: string }>;
}

/**
 * Picks the single call worth surfacing in one header chip.
 *
 * With several calls running, the busiest one wins: it's the one most
 * likely to be "the meeting". Ties resolve to whichever came first out
 * of the map, which is stable enough for a chip that updates live.
 */
export function summarizeActiveCall(
    inCallUserCalls: ReadonlyMap<string, CallMembership>,
    nameByUserId: ReadonlyMap<string, string>,
): ActiveCallSummary | null {
    const byLobby = new Map<string, string[]>();
    for (const [userId, call] of inCallUserCalls) {
        if (!call.lobbyName) continue;
        const bucket = byLobby.get(call.lobbyName);
        if (bucket) bucket.push(userId);
        else byLobby.set(call.lobbyName, [userId]);
    }

    let best: { lobbyName: string; userIds: string[] } | null = null;
    for (const [lobbyName, userIds] of byLobby) {
        if (!best || userIds.length > best.userIds.length) {
            best = { lobbyName, userIds };
        }
    }
    if (!best) return null;

    return {
        lobbyName: best.lobbyName,
        count: best.userIds.length,
        participants: best.userIds
            .filter((userId) => nameByUserId.has(userId))
            .map((userId) => ({ userId, name: nameByUserId.get(userId)! })),
    };
}
