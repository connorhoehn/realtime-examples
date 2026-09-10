// frontend/src/chat/conversationPath.ts
//
// Where a conversation lives in the address bar. Lifted out of MessagesPage
// so the Activity feed, the run side panel and the document's chat panel can
// all spell a conversation the same way without importing the page.

import { dmChannelMembers } from '../lib/dmChannel';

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

export default conversationPath;
