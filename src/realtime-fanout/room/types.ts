// src/realtime-fanout/room/types.ts — re-export shim.
// Implementation moved to `@connorhoehn/realtime-modules/room` (v0.18.0
// extraction). Kept so in-repo import paths and tests stay stable.
export {
    ALLOWED_ROOM_ACTIONS,
    CROSS_NODE_ROOM_TOPIC,
} from '@connorhoehn/realtime-modules/room';
export type {
    CrossNodeRoomEvent,
    RoomAction,
    RoomActionPayload,
    RoomConfig,
    RoomCrossNodePubSub,
    RoomErrorFrame,
    RoomLogger,
    RoomMemberLocal,
    RoomMemberRecord,
    RoomMessageRouter,
    RoomMetricsHooks,
    RoomOccupancyDelta,
    RoomServerEvent,
    RoomServiceOptions,
} from '@connorhoehn/realtime-modules/room';
