// dmChannel — client-side mirror of realtime-modules' dmChannels helpers.
//
// The canonical implementation lives in
// @connorhoehn/realtime-modules/src/chat/dmChannels.ts; that subpath also
// exports server-side ChatService, so importing it in the browser would
// drag server code into the bundle. This mirror MUST stay in lock-step:
// same sort, same 'chat:dm:' join, same 100-char cap with the
// 'chat:dmg:' hashed fallback. The gateway enforces membership from the
// SAME parse, so drift here = CHAT_DM_FORBIDDEN errors.

export const DM_CHANNEL_PREFIX = 'chat:dm:';
export const DM_GROUP_CHANNEL_PREFIX = 'chat:dmg:';
const MAX_LEN = 100;

async function sha1Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-1', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Deterministic DM chat channel for a set of userIds (self included). */
export async function dmChatChannelFor(userIds: string[]): Promise<string> {
  const ids = [...new Set(userIds.filter(Boolean))].sort();
  if (ids.length === 0) throw new Error('dmChatChannelFor: at least one userId required');
  if (ids.some((id) => id.includes(':'))) {
    throw new Error('dmChatChannelFor: userIds must not contain ":"');
  }
  const plain = `${DM_CHANNEL_PREFIX}${ids.join(':')}`;
  if (plain.length <= MAX_LEN) return plain;
  const hash = (await sha1Hex(ids.join(':'))).slice(0, 24);
  return `${DM_GROUP_CHANNEL_PREFIX}${hash}`;
}

/** Member userIds parsed from a plain (non-hashed) DM channel; null otherwise. */
export function dmChannelMembers(channel: string): string[] | null {
  if (!channel.startsWith(DM_CHANNEL_PREFIX)) return null;
  const members = channel.slice(DM_CHANNEL_PREFIX.length).split(':').filter(Boolean);
  return members.length >= 2 ? members : null;
}

/**
 * True for BOTH dm channel forms — member-addressed (`chat:dm:...`) and hashed
 * group (`chat:dmg:...`). Mirrors `isDmChatChannel` in realtime-modules, with
 * a widened signature: the app reads channels off optional state, and a
 * missing channel is simply not a DM.
 *
 * Use this rather than `startsWith(DM_CHANNEL_PREFIX)`. The prefixes are
 * disjoint — `chat:dmg:x` does NOT start with `chat:dm:` — so a lone
 * startsWith excludes every group that outgrew the 100-char cap, and the
 * conversation then shows up wherever non-DM channels go.
 */
export function isDmChatChannel(channel: string | null | undefined): boolean {
  if (!channel) return false;
  return channel.startsWith(DM_CHANNEL_PREFIX) || channel.startsWith(DM_GROUP_CHANNEL_PREFIX);
}

/**
 * Is this the HASHED group form — `chat:dmg:<sha1>` rather than
 * `chat:dm:a:b:c`?
 *
 * Named, and here beside the constant, because a bare
 * `startsWith(DM_GROUP_CHANNEL_PREFIX)` at a call site is indistinguishable
 * on sight from the mistake this module keeps warning about — the lone
 * `startsWith(DM_CHANNEL_PREFIX)` that silently EXCLUDES large groups. This
 * one deliberately SELECTS them, and the difference matters enough to have a
 * name: use `isDmChatChannel` to ask "is this a DM at all", and this only to
 * ask "did this conversation outgrow the member-addressed name".
 *
 * What hangs on the answer today: a hashed channel carries no parseable
 * membership, so the gateway's conversations index skips it (it writes rows
 * from the members it can read out of the name) and the DM notification
 * fan-out, which loops the same list, tells nobody. Verified in the browser
 * with four participants: the sender sees their own message echo back and
 * everyone else receives NOTHING — not a message, not a badge, not a row —
 * and the thread is gone from the sender's own rail after a reload. Until the
 * gateway records membership independently of the channel name, a hashed
 * group is a conversation that cannot be delivered.
 */
export function isHashedDmGroupChannel(channel: string | null | undefined): boolean {
  return !!channel && channel.startsWith(DM_GROUP_CHANNEL_PREFIX);
}
