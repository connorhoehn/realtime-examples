// frontend/src/components/hangout/callRoster.ts
//
// Who is on which call, as this browser has heard it: the map behind the
// sidebar's in-call dots, the header's call chip and the conversation rail's
// Live badges (HangoutDomainProvider's `inCallUserIds`).
//
// It is fed by two gateway frames:
//   - `user-status` — one person joined or left. The gateway fans these out
//     with the sender excluded, so a browser never hears its own.
//   - `active-call` — the answer to a `status` query (discovery on connect,
//     the resume dialog's validation, the knock check). It lists everyone on
//     the lobby's call, the local user included when they are on it.
//
// The pair leaves one hole: the local user can be ADDED (by an `active-call`
// answered while they are on the call) but never REMOVED, because their own
// `user-status: inCall false` is never echoed back and a DM's hang-up sends no
// later `active-call`. A15: hank's resume check answered mid-call, seeded hank
// into the map, and after he hung up his own row stayed LIVE and the header
// kept "HA 1" for good. `dropOwnMembership` is the missing half — this
// browser's session leaving a lobby is the one signal that he left it.

export interface CallMembership {
  lobbyName: string;
  callId: string;
}
export type CallRoster = Map<string, CallMembership>;

interface CallFrame {
  type?: string;
  action?: string;
  data?: Record<string, unknown>;
}

/** Fold one gateway frame into the roster. Returns `prev` itself when the frame is not about the roster. */
export function applyRosterFrame(prev: CallRoster, msg: CallFrame): CallRoster {
  if (msg?.type !== 'call') return prev;
  const d = msg.data ?? {};

  // `user-status` frames only tell us about joins/leaves that happen while
  // we're connected. A tab that opens AFTER a call started missed every one
  // of them, so the `active-call` reply (full participant list) seeds too.
  if (msg.action === 'active-call') {
    const lobbyName = typeof d.lobbyName === 'string' ? d.lobbyName : '';
    const callId = typeof d.callId === 'string' ? d.callId : '';
    const participantUserIds = Array.isArray(d.participantUserIds)
      ? (d.participantUserIds as unknown[]).filter((u): u is string => typeof u === 'string')
      : [];
    if (!lobbyName) return prev;
    const next = new Map(prev);
    // Drop this lobby's stale membership before re-seeding, so a call that
    // ended (active:false) clears rather than lingering.
    for (const [uid, call] of prev) {
      if (call.lobbyName === lobbyName) next.delete(uid);
    }
    if (d.active === true && callId) {
      for (const uid of participantUserIds) next.set(uid, { lobbyName, callId });
    }
    return next;
  }

  if (msg.action !== 'user-status') return prev;
  const targetUserId = typeof d.userId === 'string' ? d.userId : null;
  if (!targetUserId) return prev;
  const next = new Map(prev);
  if (d.inCall === true) {
    next.set(targetUserId, {
      lobbyName: typeof d.lobbyName === 'string' ? d.lobbyName : '',
      callId: typeof d.callId === 'string' ? d.callId : '',
    });
  } else {
    next.delete(targetUserId);
  }
  return next;
}

/**
 * This browser's own call left `lobbyName` (hung up, ended, or switched): the
 * local user is no longer on it. Only that lobby's entry goes — an entry for
 * a call the same person is on in another tab is left alone.
 */
export function dropOwnMembership(prev: CallRoster, userId: string | null, lobbyName: string | null): CallRoster {
  if (!userId || !lobbyName) return prev;
  if (prev.get(userId)?.lobbyName !== lobbyName) return prev;
  const next = new Map(prev);
  next.delete(userId);
  return next;
}
