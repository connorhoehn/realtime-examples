// frontend/src/chat/conversationPath.ts
//
// Where a conversation lives in the address bar. Lifted out of MessagesPage
// so the Activity feed, the run side panel and the document's chat panel can
// all spell a conversation the same way without importing the page.

import { DM_CHANNEL_PREFIX, dmChannelMembers } from '../lib/dmChannel';

/**
 * A DM is the people in it (`/social/chat/dm/dev-bob`), a channel is its name
 * (`/social/chat/c/general`); neither is a percent-encoded internal id. A
 * hashed large group has no members to spell, so it keeps the raw channel
 * under `/c/`.
 */
export function conversationPath(channel: string, me: string): string {
  const seg = (v: string) => encodeURIComponent(v).replace(/%3A/gi, ':');
  const members = dmChannelMembers(channel);
  if (members) {
    const peers = members.filter((m) => m !== me);
    if (peers.length > 0) return `/social/chat/dm/${peers.map(seg).join(',')}`;
  }
  return `/social/chat/c/${seg(channel)}`;
}

/**
 * The inverse, for the cases it can answer without hashing: a standalone route
 * carries the conversation it was opened from as a path, and a reference made
 * there has to land in that conversation's draft rather than nowhere.
 *
 * Deliberately synchronous and deliberately partial. `dmChatChannelFor` hashes
 * a member list past 100 characters, and a guess at which hash this was would
 * put someone's reference in a conversation they did not name — so a group
 * that large answers null and the caller does nothing.
 */
export function channelFromConversationPath(path: string, me: string): string | null {
  const [pathname] = path.split(/[?#]/);
  const dm = /^\/social\/chat\/dm\/(.+)$/.exec(pathname);
  if (dm) {
    const peers = decodeURIComponent(dm[1]).split(',').map((id) => id.trim()).filter(Boolean);
    if (peers.length === 0) return null;
    const ids = [...new Set([me, ...peers])].sort();
    if (ids.some((id) => id.includes(':'))) return null;
    const channel = `${DM_CHANNEL_PREFIX}${ids.join(':')}`;
    return channel.length <= 100 ? channel : null;
  }
  const named = /^\/social\/chat\/c\/(.+)$/.exec(pathname);
  return named ? decodeURIComponent(named[1]) : null;
}

export default conversationPath;
