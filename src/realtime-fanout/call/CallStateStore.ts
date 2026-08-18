// src/realtime-fanout/call/CallStateStore.ts
//
// Re-export shim — implementation moved to
// `@connorhoehn/realtime-modules/call` (v0.18.0 extraction). Both stores
// were dependency-pure (RedisCallStateStore takes an injected client
// interface), so they travel with the service.
export {
    InMemoryCallStateStore,
    RedisCallStateStore,
} from '@connorhoehn/realtime-modules/call';
export type {
    ActiveCallStateView,
    CallStateStore,
    CallStateRedis,
} from '@connorhoehn/realtime-modules/call';
