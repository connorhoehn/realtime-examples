// NFR #195: relayed pipeline activity is scoped (no broadcast, no trigger payload) and deduped.
import {
    guardPipelineActivity,
    createOnceClaimer,
    sanitizePipelineActivityDetail,
    activityViewerChannel,
} from '../src/realtime-fanout/activity/pipeline-activity';

function makeHost(users: Record<string, string>) {
    const lists = new Map<string, any[]>();
    const sent: Array<{ clientId: string; msg: any }> = [];
    const broadcasts: any[] = [];
    const host: any = {
        messageRouter: { getClientData: (id: string) => ({ userContext: { userId: users[id], orgId: 'acme' } }) },
        historyStore: {
            append: jest.fn(async (ch: string, e: any) => { lists.set(ch, [e, ...(lists.get(ch) ?? [])]); }),
            list: async (ch: string, limit: number) => (lists.get(ch) ?? []).slice(0, limit),
        },
        maxHistoryItems: 200,
        sendToClient: (clientId: string, msg: any) => sent.push({ clientId, msg }),
        sendError: jest.fn(),
        logger: { warn: jest.fn(), error: jest.fn() },
        // Stand-in for the library: a non-pipeline publish is broadcast.
        handleAction: jest.fn(async (_c: string, action: string, data: any) => {
            if (action === 'publish') broadcasts.push(data.event);
        }),
    };
    return { host, lists, sent, broadcasts };
}

const started = (runId: string) => ({
    eventType: 'pipeline.run.started',
    detail: { runId, pipelineId: 'audit-rollup-probe', triggeredBy: { userId: 'dev-connor', triggerType: 'manual', payload: { secret: 'x' } } },
});
const flush = () => new Promise((r) => setImmediate(r));

describe('pipeline activity (NFR #195)', () => {
    it('never broadcasts a relayed pipeline event and sends no live frame', async () => {
        const { host, sent, broadcasts } = makeHost({ a: 'dev-connor' });
        guardPipelineActivity(host, { claimOnce: createOnceClaimer(null) });
        await host.handleAction('a', 'publish', { event: started('r1') });
        expect(broadcasts).toHaveLength(0);
        expect(sent.map((s) => s.msg.type)).toEqual(['activity']);
        expect(sent[0].msg.action).toBe('published');
    });

    it('passes non-pipeline events to the library unchanged', async () => {
        const { host, broadcasts } = makeHost({ a: 'dev-connor' });
        guardPipelineActivity(host, { claimOnce: createOnceClaimer(null) });
        await host.handleAction('a', 'publish', { event: { eventType: 'doc.comment', detail: {} } });
        expect(broadcasts).toHaveLength(1);
    });

    it('strips the trigger payload and unknown fields', () => {
        const d = sanitizePipelineActivityDetail({ ...started('r1').detail, context: { big: true } });
        expect(d).toEqual({ runId: 'r1', pipelineId: 'audit-rollup-probe', triggeredBy: { userId: 'dev-connor', triggerType: 'manual' } });
    });

    it('writes one history entry per person and event, however many sockets relay it', async () => {
        const { host, lists } = makeHost({ a: 'dev-connor', b: 'dev-connor', c: 'dev-frank' });
        guardPipelineActivity(host, { claimOnce: createOnceClaimer(null) });
        for (const c of ['a', 'b', 'a']) await host.handleAction(c, 'publish', { event: started('r1') });
        await host.handleAction('c', 'publish', { event: started('r1') });
        await flush();
        expect(lists.get(activityViewerChannel('dev-connor'))).toHaveLength(1);
        expect(lists.get(activityViewerChannel('dev-frank'))).toHaveLength(1);
        expect(lists.get('activity:broadcast')).toBeUndefined();
        expect(JSON.stringify(lists.get(activityViewerChannel('dev-connor')))).not.toContain('secret');
    });

    it('claims across replicas through Redis SET NX', async () => {
        const keys = new Set<string>();
        const redis = { set: jest.fn(async (k: string) => (keys.has(k) ? null : (keys.add(k), 'OK'))) };
        const podA = createOnceClaimer(redis);
        const podB = createOnceClaimer(redis);
        expect(await podA('u:k')).toBe(true);
        expect(await podB('u:k')).toBe(false);
        expect(await podA('u:k')).toBe(false);
        expect(redis.set).toHaveBeenCalledWith('activity:claim:u:k', '1', { NX: true, EX: 86400 });
    });

    it('history: the tenant feed without pipeline events, merged with the caller\'s own', async () => {
        const { host, lists, sent } = makeHost({ a: 'dev-mallory', b: 'dev-connor' });
        // package 17: `activity:broadcast` in the frame means the caller's tenant feed
        lists.set('org:acme:activity', [
            { eventType: 'pipeline.run.started', detail: { runId: 'leaked' }, timestamp: '2026-09-24T05:00:03Z' },
            { eventType: 'doc.comment', detail: {}, timestamp: '2026-09-24T05:00:01Z' },
        ]);
        lists.set(activityViewerChannel('dev-connor'), [
            { eventType: 'pipeline.run.completed', detail: { runId: 'r1' }, timestamp: '2026-09-24T05:00:02Z' },
        ]);
        guardPipelineActivity(host, { claimOnce: createOnceClaimer(null) });
        await host.handleAction('a', 'getHistory', { channelId: 'activity:broadcast', limit: 50 });
        await host.handleAction('b', 'getHistory', { channelId: 'activity:broadcast', limit: 50 });
        const [mallory, connor] = sent.map((s) => s.msg.events.map((e: any) => e.eventType));
        expect(mallory).toEqual(['doc.comment']);
        expect(connor).toEqual(['pipeline.run.completed', 'doc.comment']);
    });
});
