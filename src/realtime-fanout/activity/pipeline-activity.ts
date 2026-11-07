// src/realtime-fanout/activity/pipeline-activity.ts
//
// NFR #195: pipeline run activity is not broadcast.
//
// The frontend's `usePipelineActivityRelay` re-publishes the run-lifecycle
// events a socket already received (`pipeline.run.started` / `completed` /
// `failed`, `pipeline.approval.requested`) as `activity.publish` frames, so
// they show in the activity feeds. The library's `handlePublish` sent every
// one of them to `activity:broadcast` — every socket of the deployment,
// including one the run rule (#142/#172) refuses — with the run id, pipeline
// id and the trigger payload, and once per relaying socket (an owner with
// three tabs open put three copies on every bystander).
//
// A relayed pipeline event is now handled here, before the library:
//   * no live frame at all. The publishing socket already shows it (the hook
//     adds the entry locally before it sends), and every other socket that may
//     see the run gets the run's own frames and relays its own copy. A socket
//     that could not see the run gets nothing.
//   * the detail is cut to the fields the feeds render; the trigger payload
//     (`triggeredBy.payload`) is never kept.
//   * it is written once per (person, event) to that person's own history
//     list, `activity:viewer:<userId>` — the claim is a SET NX in Redis, so
//     tabs and replicas relaying the same event write one entry.
//   * `getHistory` of the caller's feed (package 17: its tenant feed, see
//     activity-feed.ts; `activity:broadcast` in the frame means that feed)
//     returns the feed's list without pipeline events merged with the
//     caller's own list.

import {
    ACTIVITY_BROADCAST_CHANNEL as BROADCAST,
    ACTIVITY_VIEWER_PREFIX,
    activityFeedChannel,
    activityViewerChannel,
} from './activity-feed';

export { ACTIVITY_VIEWER_PREFIX, activityViewerChannel };
export const PIPELINE_ACTIVITY_PREFIX = 'pipeline.';
const CLAIM_TTL_SEC = 24 * 60 * 60;

export function isPipelineActivity(eventType: unknown): boolean {
    return typeof eventType === 'string' && eventType.startsWith(PIPELINE_ACTIVITY_PREFIX);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The fields the activity feeds render; nothing else from a relayed pipeline event is kept. */
export function sanitizePipelineActivityDetail(detail: any): Record<string, unknown> {
    const d = detail && typeof detail === 'object' ? detail : {};
    const out: Record<string, unknown> = {};
    const put = (k: string, v: unknown) => { if (v !== undefined) out[k] = v; };
    put('runId', str(d.runId));
    put('pipelineId', str(d.pipelineId));
    put('stepId', str(d.stepId));
    put('durationMs', num(d.durationMs));
    put('approverCount', num(d.approverCount));
    put('imageOutputCount', num(d.imageOutputCount));
    put('error', typeof d.error === 'string' ? d.error.slice(0, 200) : undefined);
    const tb = d.triggeredBy;
    if (tb && typeof tb === 'object') {
        const who: Record<string, unknown> = {};
        if (str(tb.userId)) who.userId = tb.userId;
        if (str(tb.triggerType)) who.triggerType = tb.triggerType;
        out.triggeredBy = who;
    }
    return out;
}

/** One key per logical event: the lifecycle events happen once per run (approvals once per step). */
export function pipelineActivityKey(eventType: string, detail: Record<string, unknown>): string | null {
    const runId = str(detail.runId);
    if (!runId) return null;
    return `${eventType}:${runId}:${str(detail.stepId) ?? ''}`;
}

interface ClaimRedis {
    set(key: string, value: string, opts: { NX: true; EX: number }): Promise<unknown>;
}

/**
 * First caller for a key wins, across replicas when Redis is there; a small
 * local memory backs it (and is the whole story without Redis).
 */
export function createOnceClaimer(redis: ClaimRedis | null, capacity = 5000): (key: string) => Promise<boolean> {
    const local = new Set<string>();
    return async (key: string) => {
        if (local.has(key)) return false;
        local.add(key);
        if (local.size > capacity) {
            const oldest = local.values().next().value;
            if (oldest !== undefined) local.delete(oldest);
        }
        if (!redis) return true;
        try {
            const res = await redis.set(`activity:claim:${key}`, '1', { NX: true, EX: CLAIM_TTL_SEC });
            return res === 'OK';
        } catch {
            return true; // Redis down: one entry per replica beats none.
        }
    };
}

interface ActivityHost {
    handleAction(clientId: string, action: string, data: any): Promise<unknown>;
    messageRouter: { getClientData?(clientId: string): any } | null;
    historyStore: {
        append(channelId: string, event: any): Promise<void>;
        list(channelId: string, limit: number): Promise<any[]>;
    };
    maxHistoryItems: number;
    sendToClient(clientId: string, message: any): void;
    sendError(clientId: string, message: string, code?: string): void;
    logger: { warn(...a: any[]): void; error(...a: any[]): void };
}

export interface PipelineActivityOpts {
    claimOnce: (key: string) => Promise<boolean>;
}

export function guardPipelineActivity<T extends ActivityHost>(service: T, opts: PipelineActivityOpts, env: Record<string, string | undefined> = process.env): T {
    const inner = service.handleAction.bind(service);
    const who = (clientId: string) => {
        const data = service.messageRouter?.getClientData?.(clientId);
        const userId: string | null = data?.userContext?.userId ?? null;
        const displayName: string = data?.metadata?.displayName
            ?? data?.userContext?.displayName
            ?? data?.userContext?.username
            ?? userId
            ?? 'anonymous';
        return { userId, displayName };
    };

    service.handleAction = async (clientId: string, action: string, data: any) => {
        if (action === 'publish' && isPipelineActivity(data?.event?.eventType)) {
            const eventType: string = data.event.eventType;
            const timestamp = new Date().toISOString();
            const { userId, displayName } = who(clientId);
            const detail = sanitizePipelineActivityDetail(data.event.detail);
            const key = pipelineActivityKey(eventType, detail);
            if (userId && key && (await opts.claimOnce(`${userId}:${key}`))) {
                service.historyStore
                    .append(activityViewerChannel(userId), { eventType, detail, timestamp, userId, displayName })
                    .catch((err: any) => service.logger.error('Failed to persist pipeline activity', { errorMessage: err?.message }));
            }
            service.sendToClient(clientId, { type: 'activity', action: 'published', eventType, timestamp });
            return;
        }
        const feed = action === 'getHistory' ? activityFeedChannel(service.messageRouter?.getClientData?.(clientId)?.userContext, env) : null;
        if (feed && (!data?.channelId || data.channelId === BROADCAST || data.channelId === feed)) {
            const limit = Math.min(Math.max(parseInt(data?.limit, 10) || 50, 1), service.maxHistoryItems);
            const { userId } = who(clientId);
            const own = userId ? activityViewerChannel(userId) : null;
            let events: any[] = [];
            try {
                const [shared, mine] = await Promise.all([
                    service.historyStore.list(feed, limit),
                    own && own !== feed ? service.historyStore.list(own, limit) : Promise.resolve([]),
                ]);
                events = [...(own === feed ? shared : shared.filter((e) => !isPipelineActivity(e?.eventType))), ...mine]
                    .sort((a, b) => String(b?.timestamp ?? '').localeCompare(String(a?.timestamp ?? '')))
                    .slice(0, limit);
            } catch (err: any) {
                service.logger.error('Error retrieving activity history', { clientId, errorMessage: err?.message });
            }
            service.sendToClient(clientId, {
                type: 'activity', action: 'history', events, channelId: feed, timestamp: new Date().toISOString(),
            });
            return;
        }
        return inner(clientId, action, data);
    };
    return service;
}
