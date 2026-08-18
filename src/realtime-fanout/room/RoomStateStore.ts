// src/realtime-fanout/room/RoomStateStore.ts — re-export shim.
// Implementation moved to `@connorhoehn/realtime-modules/room`.
export {
    InMemoryRoomStateStore,
    RedisRoomStateStore,
} from '@connorhoehn/realtime-modules/room';
export type {
    RoomStateStore,
    RoomMemberSnapshot,
    RoomStateRedis,
} from '@connorhoehn/realtime-modules/room';
