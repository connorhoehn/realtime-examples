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
