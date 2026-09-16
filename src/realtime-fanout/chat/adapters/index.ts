// realtime-fanout/chat/adapters/index.ts
// Barrel for the gateway-side adapter that implements the
// `@connorhoehn/realtime-modules/chat` ChatStore contract using AWS-SDK v3.

export { DdbChatStore } from './DdbChatStore';
export type { DdbChatStoreOpts } from './DdbChatStore';
export { DdbChatMembershipStore } from './DdbChatMembershipStore';
export type { DdbChatMembershipStoreOpts } from './DdbChatMembershipStore';

export { ChannelAwareChatStore } from './ChannelAwareChatStore';
export type { ChannelAwareChatStoreOpts } from './ChannelAwareChatStore';

export { OwnershipGatedChatStore } from './OwnershipGatedChatStore';
export type {
    OwnershipGatedChatStoreOpts,
    IsLocalFn as ChatStoreIsLocalFn,
} from './OwnershipGatedChatStore';

export { DdbConversationsStore } from './DdbConversationsStore';
export type { DdbConversationsStoreOptions, ConversationRow, ConversationStatePatch } from './DdbConversationsStore';
export { parseConversationPatch, MUTE_FOREVER_MS } from './conversationStatePatch';
export type { ParsedConversationPatch } from './conversationStatePatch';

// MentionNotifyingChatStore — turns an @-mention into a notification on the
// same seam the other chat decorators use. Closes the FOLLOW-UP in
// notify-route.ts about wiring concrete mention producers.
export { MentionNotifyingChatStore } from './MentionNotifyingChatStore';
export type {
    MentionNotifyingChatStoreOpts,
    MentionNotifier,
} from './MentionNotifyingChatStore';

// DdbPinsStore — pinned messages per channel. A pin is CHANNEL state (set by
// one person, seen by everyone), which is why it lives here rather than in the
// message's own metadata.
export { DdbPinsStore } from './DdbPinsStore';
export type { DdbPinsStoreOpts, PinnedMessage } from './DdbPinsStore';

export { DdbMessageReactionsStore } from './DdbMessageReactionsStore';
export type { DdbMessageReactionsStoreOpts } from './DdbMessageReactionsStore';

// DdbChatReadReceiptsStore — one read CURSOR per (channel, person): how far
// they have read, not a row per message they have seen. Separate from
// chat-members on purpose; see the file header.
export { DdbChatReadReceiptsStore } from './DdbChatReadReceiptsStore';
export type { DdbChatReadReceiptsStoreOpts, ChatReadReceiptRow } from './DdbChatReadReceiptsStore';
