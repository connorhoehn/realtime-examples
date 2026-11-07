// src/realtime-fanout/activity/build-activity-service.ts
//
// The activity service exactly as server.ts registers it: the library service
// (through GatewayActivityService's durable-publish wrapper), the raw-channel
// and tenant-feed guard (NFR #176, package 17), and the pipeline-event guard
// (NFR #195) outermost. One factory so the tests exercise the real stack.

import { GatewayActivityService } from './GatewayActivityService';
import { guardActivityService } from '../raw-channel-guards';
import { guardPipelineActivity } from './pipeline-activity';
import type { ActivityHistoryStoreContract } from './adapters/RedisActivityHistoryStore';

export interface BuildActivityServiceOpts {
    messageRouter: any;
    logger: any;
    metricsCollector?: any;
    historyStore: ActivityHistoryStoreContract;
    claimOnce: (key: string) => Promise<boolean>;
    env?: Record<string, string | undefined>;
}

export function buildActivityService(opts: BuildActivityServiceOpts): GatewayActivityService & Record<string, any> {
    const env = opts.env ?? process.env;
    const service = new GatewayActivityService({
        messageRouter: opts.messageRouter,
        logger: opts.logger,
        metricsCollector: opts.metricsCollector,
        historyStore: opts.historyStore,
    }) as any;
    return guardPipelineActivity(guardActivityService(service, env), { claimOnce: opts.claimOnce }, env);
}
