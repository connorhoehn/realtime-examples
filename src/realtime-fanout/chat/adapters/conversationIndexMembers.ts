// realtime-fanout/chat/adapters/conversationIndexMembers.ts
/**
 * Who a conversations-index write is for, when a message CHANGES (edited,
 * deleted, or a card patched in place by the server).
 *
 * `DdbConversationsStore.recordMessage` writes `peers = members` on every
 * member's row, so `members` is not only "whose rows move" — it is also what
 * each of those rows will say the conversation is BETWEEN. A DM edit used to
 * pass just the sender: the sender's row was rewritten to `peers: [sender]`,
 * the rail lost the other person's name and avatar, and the thread's header
 * read "Conversation" (live: an agent run card promoted to the document card
 * in dave ↔ eve). A DM's members are its name, the same rule the send path
 * uses (`dmChannelMembers`); a hashed group DM (`chat:dmg:`) cannot be read
 * back from its name, so it writes nothing, exactly as its sends do.
 */

import { dmChannelMembers, isDmChatChannel } from '@connorhoehn/realtime-modules/chat';

export function changedMessageIndexMembers(
    channel: string,
    sender: string | undefined,
    channelRecipients: readonly string[],
): string[] {
    if (isDmChatChannel(channel)) return dmChannelMembers(channel) ?? [];
    return Array.from(new Set([...(sender ? [sender] : []), ...channelRecipients]));
}
