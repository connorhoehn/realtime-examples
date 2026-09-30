// frontend/src/utils/callAdmission.ts
//
// Who gets into a call that is already running, and how (join-knock,
// docs/design/document-calls/audit/A10/join-knock.md).
//
// One rule for every "Join" on someone else's call — the DM header, the
// sidebar 📞, the Call picker:
//
//   1. Ask the gateway whether the call is still live (`status`). A presence
//      marker can outlive its call (the `inCall:false` is lost when a tab
//      crashes), so the marker alone is never trusted.
//   2. Not live → the marker was stale: clear it and RING the people you
//      meant to call, exactly as if nobody had been in a call.
//   3. Live, and you are one of the people the lobby names (or it is an open
//      `room:` / shared lobby) → walk in.
//   4. Live, and it is someone else's private (`dm:` / `dmg:`) call → KNOCK:
//      an `invite` with `knock: true` to the people on it; one of them admits.
//
// Letting a third person into a private call is a platform-api grant, not
// just a frame: the lobby admits the people its name lists, so whoever admits
// a knock or invites someone from the People control first records them as a
// guest of the live call (`POST /api/video/sessions/guests`); without it the
// newcomer's `POST /api/video/sessions` is a 404 and no call ever appears.

import { shouldKnockToJoin } from '@connorhoehn/realtime-modules/call';
import { PLATFORM_API_URL } from './platformApi';

export type JoinInProgressAction = 'walk-in' | 'knock' | 'ring';

/** Steps 2–4 above, once the `status` answer is in. */
export function joinInProgressAction(lobbyName: string, me: string, live: boolean): JoinInProgressAction {
  if (!live) return 'ring';
  return shouldKnockToJoin(lobbyName, me) ? 'knock' : 'walk-in';
}

/** The people in `userIds` a private lobby does not already admit by name. */
export function guestsNeeded(lobbyName: string, userIds: string[]): string[] {
  return userIds.filter((u) => shouldKnockToJoin(lobbyName, u));
}

/**
 * Records `userIds` as guests of the lobby's live call when the lobby does not
 * admit them by name. Resolves true when nothing was needed or the grant
 * landed; false when it was refused or could not be sent (the caller should
 * not send the admit / invite then: the newcomer could not get in).
 */
export async function grantCallGuests(
  idToken: string | null | undefined,
  lobbyName: string,
  userIds: string[],
): Promise<boolean> {
  const needed = guestsNeeded(lobbyName, userIds);
  if (needed.length === 0) return true;
  if (!idToken) return false;
  try {
    const res = await fetch(`${PLATFORM_API_URL}/api/video/sessions/guests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ lobbyName, userIds: needed }),
    });
    if (!res.ok) console.warn('[call-admission] guest grant refused', res.status, lobbyName);
    return res.ok;
  } catch (err) {
    console.warn('[call-admission] guest grant failed', (err as Error).message);
    return false;
  }
}
