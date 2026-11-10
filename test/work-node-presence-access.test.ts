// NFR #153 (presence half) — who else has a work-graph node open. The node's
// presence channel names the rule that decides it: `document:read`, the run
// rule (#142) or the work-graph grant; a stranger is refused on subscribe,
// get, announce, a raw `presence:` subscribe and the agent-loop lab channel.

'use strict';

jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

import { DocumentPresenceAccess } from '../src/realtime-fanout/doc-presence-access';
import {
    WorkNodePresenceAccess,
    preauthorizeWorkNodePresenceChannel,
    setWorkNodePresenceAccess,
    workNodePresenceChannelDenial,
    workNodeRuleOf,
} from '../src/realtime-fanout/work-node-presence-access';

const PresenceService = require('../src/realtime-fanout/presence-service');

const users: Record<string, any> = {
    'c-alice': { userId: 'alice', orgId: 'default' },
    'c-bob': { userId: 'bob', orgId: 'default' },
    'c-mallory': { userId: 'mallory', orgId: 'default' },
};

class MockRouter {
    sent: Array<{ clientId: string; message: any }> = [];
    subscribed: Array<{ clientId: string; channel: string }> = [];
    getClientData(clientId: string) { return { userContext: users[clientId] }; }
    checkChannel(): boolean { return true; } // these harnesses are not about channel authorization
    sendToClient(clientId: string, message: any) { this.sent.push({ clientId, message }); }
    async sendToChannel() { /* noop */ }
    async subscribeToChannel(clientId: string, channel: string) { this.subscribed.push({ clientId, channel }); }
    async unsubscribeFromChannel() { /* noop */ }
}
const logger = { debug() {}, info() {}, warn() {}, error() {} };

function access(readers = ['alice', 'bob']) {
    const docs = new DocumentPresenceAccess({ authorize: jest.fn(async (b: any) => ({ allow: readers.includes(b.userId) })) } as any);
    const runs = { authorize: jest.fn(async (ctx: any) => (readers.includes(ctx?.userId) ? { decision: 'allow' } : { decision: 'deny' })) };
    const graph = jest.fn(async (ctx: any, personId: string) => personId === 'connor' && readers.includes(ctx?.userId));
    return { a: new WorkNodePresenceAccess({ documents: () => docs, runs: () => runs as any, graph }), runs, graph };
}

const DOC = 'wgnode:wg_node_abc:doc:deck-1';
const RUN = 'wgnode:wg_node_def:run:run-9';
const GRAPH = 'wgnode:wg_node_ghi:graph:connor';

describe('workNodeRuleOf', () => {
    test('names the rule of wgnode / loop channels and their raw presence form', () => {
        expect(workNodeRuleOf(DOC)).toEqual({ kind: 'doc', documentId: 'deck-1' });
        expect(workNodeRuleOf(`presence:${RUN}`)).toEqual({ kind: 'run', runId: 'run-9' });
        expect(workNodeRuleOf(GRAPH)).toEqual({ kind: 'graph', personId: 'connor' });
        expect(workNodeRuleOf('loop:run-9')).toEqual({ kind: 'run', runId: 'run-9' });
        expect(workNodeRuleOf('wgnode:wg_node_x:other:y')).toBeNull();
        expect(workNodeRuleOf('wgnode:wg_node_x')).toBeNull();
        expect(workNodeRuleOf('doc:d1')).toBeUndefined();
    });
});

describe('WorkNodePresenceAccess', () => {
    test('each rule decides; a stranger is refused', async () => {
        const { a, runs, graph } = access();
        for (const ch of [DOC, RUN, GRAPH, 'loop:run-9']) {
            expect(await a.authorize({ userId: 'alice' }, ch)).toBe(true);
            expect(await a.authorize({ userId: 'mallory' }, ch)).toBe(false);
        }
        await a.authorize({ userId: 'alice' }, RUN);
        expect(runs.authorize).toHaveBeenCalledWith({ userId: 'alice' }, 'pipeline:run:run-9', undefined);
        expect(graph).toHaveBeenCalledTimes(2);
        // A refusal is never remembered (a platform hiccup must not stick).
        expect(a.allowedSync({ userId: 'mallory' }, DOC)).toBe(false);
        expect(a.allowedSync({ userId: 'alice' }, DOC)).toBe(true);
        expect(await a.authorize({ userId: 'connor' }, 'wgnode:wg_node_ghi:graph:connor')).toBe(true); // your own activity
        expect(await a.authorize(null, DOC)).toBe(false);
    });

    test('without a work-graph grant wired, another person\'s graph node is refused', async () => {
        const a = new WorkNodePresenceAccess({ documents: () => null, runs: () => null, graph: null });
        expect(await a.authorize({ userId: 'alice' }, GRAPH)).toBe(false);
        expect(await a.authorize({ userId: 'alice' }, DOC)).toBe(false);
    });

    test('raw presence:wgnode subscribe needs a decision made here first', async () => {
        const { a } = access();
        setWorkNodePresenceAccess(a);
        try {
            expect(workNodePresenceChannelDenial({ userId: 'alice' }, `presence:${DOC}`)).toMatch(/node presence/);
            await preauthorizeWorkNodePresenceChannel({ userId: 'alice' }, `presence:${DOC}`);
            expect(workNodePresenceChannelDenial({ userId: 'alice' }, `presence:${DOC}`)).toBeNull();
            await preauthorizeWorkNodePresenceChannel({ userId: 'mallory' }, `presence:${DOC}`);
            expect(workNodePresenceChannelDenial({ userId: 'mallory' }, `presence:${DOC}`)).not.toBeNull();
            expect(workNodePresenceChannelDenial({ userId: 'mallory' }, 'presence:general')).toBeNull();
        } finally {
            setWorkNodePresenceAccess(null);
        }
    });
});

describe('presence service on a node channel', () => {
    let svc: any;
    let router: MockRouter;
    beforeEach(() => {
        setWorkNodePresenceAccess(access().a);
        router = new MockRouter();
        svc = new PresenceService(router, null, logger, null, {});
    });
    afterEach(async () => {
        setWorkNodePresenceAccess(null);
        await svc.shutdown();
    });
    const denials = (clientId: string) => router.sent.filter((s) => s.clientId === clientId && s.message.type === 'error' && s.message.error?.code === 'AUTHZ_CHANNEL_DENIED');

    test('two readers see each other; a stranger cannot subscribe, get, announce or get a viewer\'s entry', async () => {
        await svc.handleSetPresence('c-alice', { status: 'online', metadata: { userId: 'alice' }, channels: ['general', DOC] });
        await svc.handleSetPresence('c-bob', { status: 'online', metadata: { userId: 'bob' }, channels: [DOC] });
        await svc.handleSubscribePresence('c-bob', { channel: DOC });
        const roster = router.sent.find((s) => s.clientId === 'c-bob' && s.message.action === 'subscribed');
        expect(roster!.message.presence.map((p: any) => p.clientId).sort()).toEqual(['c-alice', 'c-bob']);

        await svc.handleSubscribePresence('c-mallory', { channel: DOC });
        await svc.handleGetPresence('c-mallory', { channel: DOC });
        await svc.handleSetPresence('c-mallory', { status: 'online', metadata: { userId: 'mallory' }, channels: ['general', DOC] });
        await svc.handleGetPresence('c-mallory', { targetClientId: 'c-alice' });
        expect(router.subscribed.filter((s) => s.clientId === 'c-mallory')).toEqual([]);
        expect(svc._mergedChannelPresence(DOC).map((p: any) => p.clientId).sort()).toEqual(['c-alice', 'c-bob']);
        // Mallory shares `general` with alice, so the targeted get answers through
        // `general` only — never naming the node channel.
        const got = router.sent.filter((s) => s.clientId === 'c-mallory' && s.message.action === 'presence');
        expect(got.every((s) => !JSON.stringify(s.message).includes('wgnode'))).toBe(true);
        expect(denials('c-mallory').map((s) => s.message.channel)).toEqual([DOC, DOC, DOC]);
    });
});
