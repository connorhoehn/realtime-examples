// realtime-fanout/chat/adapters/index.ts
// Barrel for the gateway-side adapter that implements the
// `@connorhoehn/realtime-modules/chat` ChatStore contract using AWS-SDK v3.

export { DdbChatStore } from './DdbChatStore';
export type { DdbChatStoreOpts } from './DdbChatStore';
