// realtime-fanout/chat/adapters/index.ts
// Barrel for the gateway-side chat adapters. The chat tables themselves
// (chat-messages, chat-conversations, chat-members, chat-reads) are
// realtime-modules' DynamoChatStore (`@connorhoehn/realtime-modules/server/
// stores/dynamo`, rm >= 0.99.0); what stays here is the app's own: per-channel
// table routing, the decorators, the conversation-state PATCH parser, and the
// reactions / pins tables the library does not own.

export { ChannelAwareChatStore } from './ChannelAwareChatStore';
export type { ChannelAwareChatStoreOpts } from './ChannelAwareChatStore';

export { OwnershipGatedChatStore } from './OwnershipGatedChatStore';
export type {
    OwnershipGatedChatStoreOpts,
    IsLocalFn as ChatStoreIsLocalFn,
} from './OwnershipGatedChatStore';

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
