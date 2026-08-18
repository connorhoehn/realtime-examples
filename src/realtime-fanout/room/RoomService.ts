// src/realtime-fanout/room/RoomService.ts
//
// Gateway wrapper over the library RoomService (v0.18.0 extraction). Its
// one job: injecting this deployment's metric hooks into the library's
// RoomMetricsHooks seam so construction sites stay oblivious.
import type { RoomServiceOptions } from '@connorhoehn/realtime-modules/room';
import * as metrics from '../../observability/metrics';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { RoomService: LibRoomService } = require('@connorhoehn/realtime-modules/room') as {
    RoomService: new (opts: RoomServiceOptions) => any;
};

const gatewayRoomMetrics: NonNullable<RoomServiceOptions['metrics']> = {
    recordMemberJoined: (org) => metrics.recordRoomMemberJoined(org),
    recordMemberLeft: (org, reason) => metrics.recordRoomMemberLeft(org, reason),
    setActiveCount: (count) => metrics.setRoomActiveCount(count),
};

export class RoomService extends LibRoomService {
    constructor(opts: RoomServiceOptions) {
        super({ metrics: gatewayRoomMetrics, ...opts });
    }
}
