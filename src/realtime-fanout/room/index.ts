// src/realtime-fanout/room/index.ts
//
// Barrel for the room WS service. Mirrors the call/ module's surface so
// consumers (server.ts mount, future tests, eventual platform-api
// HMAC bridge) import from one stable path.

export { RoomService } from './RoomService';
export {
    InMemoryRoomStateStore,
    RedisRoomStateStore,
} from './RoomStateStore';
export type {
    RoomStateStore,
    RoomMemberSnapshot,
    RoomStateRedis,
} from './RoomStateStore';
export {
    ALLOWED_ROOM_ACTIONS,
    CROSS_NODE_ROOM_TOPIC,
} from './types';
export type {
    RoomAction,
    RoomActionPayload,
    RoomConfig,
    RoomCrossNodePubSub,
    RoomErrorFrame,
    RoomLogger,
    RoomMemberLocal,
    RoomMemberRecord,
    RoomMessageRouter,
    RoomOccupancyDelta,
    RoomServerEvent,
    RoomServiceOptions,
    CrossNodeRoomEvent,
} from './types';
