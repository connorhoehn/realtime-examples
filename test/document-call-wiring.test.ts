// test/document-call-wiring.test.ts
//
// Gateway wiring for in-document calls (docs/design/document-calls PLAN §4):
//   - the meta store runs on the gateway's node-redis v4 client (camelCase
//     only) through adaptMetaRedis;
//   - an invitee with no connected client gets a notification with the
//     invite link (offline invite → notification write);
//   - the sweep leader prunes a participant whose replica died (dead-node
//     prune → synthetic `user-status: left`).
// No Redis, no WS: fake router + fake redis.

'use strict';

import { CallService } from '../src/realtime-fanout/call/CallService';
import { InMemoryDocumentCallMetaStore, RedisDocumentCallMetaStore } from '../src/realtime-fanout/call/CallStateStore';
import {
    adaptMetaRedis,
    makeIsClientAlive,
    makeOfflineInviteNotifier,
    documentCallLink,
} from '../src/realtime-fanout/call/documentCallWiring';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** node-redis v4 surface: camelCase only, arrays for variadic members. */
function fakeNodeRedisV4() {
    const hashes = new Map<string, Map<string, string>>();
    const sets = new Map<string, Set<string>>();
    const strings = new Map<string, string>();
    const h = (k: string) => { if (!hashes.has(k)) hashes.set(k, new Map()); return hashes.get(k)!; };
    const s = (k: string) => { if (!sets.has(k)) sets.set(k, new Set()); return sets.get(k)!; };
    return {
        strings,
        async hGetAll(k: string) { return Object.fromEntries(hashes.get(k) ?? []); },
        async hSet(k: string, f: string, v: string) { h(k).set(f, v); return 1; },
        async hGet(k: string, f: string) { return hashes.get(k)?.get(f) ?? null; },
        async hDel(k: string, fs: string[]) { for (const f of fs) h(k).delete(f); return fs.length; },
        async sAdd(k: string, ms: string[]) { for (const m of ms) s(k).add(m); return ms.length; },
        async sRem(k: string, ms: string[]) { for (const m of ms) s(k).delete(m); return ms.length; },
        async sMembers(k: string) { return [...(sets.get(k) ?? [])]; },
        async del(ks: string[]) { for (const k of ks) { hashes.delete(k); sets.delete(k); strings.delete(k); } return ks.length; },
        async expire() { return 1; },
        async get(k: string) { return strings.get(k) ?? null; },
        async exists(k: string) { return strings.has(k) ? 1 : 0; },
    };
}

describe('adaptMetaRedis', () => {
    const meta = {
        callId: 'call-1', documentId: 'doc-1', title: 'Auth architecture review', documentIds: ['doc-1', 'doc-2'],
        hostUserId: 'u-connor', media: 'video' as const, startedAt: 1, presenting: null, invites: {}, clients: {},
    };

    it('lets RedisDocumentCallMetaStore run on a camelCase-only node-redis v4 client', async () => {
        const store = new RedisDocumentCallMetaStore(adaptMetaRedis(fakeNodeRedisV4()));
        await store.set(meta);
        expect(await store.get('call-1')).toMatchObject({ title: 'Auth architecture review', documentIds: ['doc-1', 'doc-2'] });
        await store.patch('call-1', { documentIds: ['doc-1', 'doc-2', 'doc-3'] });
        const presenting = await store.setPresenting('call-1', { documentId: 'doc-1', userId: 'u-alice', since: 2 });
        expect(presenting).toMatchObject({ userId: 'u-alice' });
        await store.markInvite('call-1', 'u-bob', { at: 3, state: 'notified' });
        expect(await store.get('call-1')).toMatchObject({
            documentIds: ['doc-1', 'doc-2', 'doc-3'],
            presenting: { userId: 'u-alice' },
            invites: { 'u-bob': { state: 'notified' } },
        });
    });

    it('is needed: the raw v4 client has no lowercase hgetall', async () => {
        const store = new RedisDocumentCallMetaStore(fakeNodeRedisV4() as any);
        await expect(store.set(meta)).rejects.toThrow();
    });
});

describe('makeIsClientAlive', () => {
    function setup() {
        const redis = fakeNodeRedisV4();
        const local = new Set(['c-here']);
        const alive = makeIsClientAlive({ redis, nodeId: 'node-a', isLocalClient: (c) => local.has(c) });
        return { redis, alive };
    }

    it('answers per the node key and that node heartbeat', async () => {
        const { redis, alive } = setup();
        redis.strings.set('websocket:client:c-peer:node', 'node-b');
        redis.strings.set('websocket:node:node-b:heartbeat', '1');
        redis.strings.set('websocket:client:c-dead:node', 'node-c');
        redis.strings.set('websocket:client:c-ghost:node', 'node-a');
        expect(await alive('c-here')).toBe(true);    // socket on this replica
        expect(await alive('c-peer')).toBe(true);    // peer replica alive
        expect(await alive('c-dead')).toBe(false);   // peer replica heartbeat expired
        expect(await alive('c-ghost')).toBe(false);  // names this replica, socket not here
        expect(await alive('c-gone')).toBe(false);   // node key gone: disconnected
    });

    it('fails open on a Redis error and with no Redis', async () => {
        const broken = makeIsClientAlive({ redis: { get: async () => { throw new Error('down'); } }, nodeId: 'a', isLocalClient: () => false });
        expect(await broken('c-x')).toBe(true);
        const none = makeIsClientAlive({ redis: null, nodeId: 'a', isLocalClient: () => false });
        expect(await none('c-x')).toBe(true);
    });
});

// ---------------------------------------------------------------------------

function makeRouter(clientsByUser: Record<string, string[]>) {
    const userByClient: Record<string, string> = {};
    for (const [u, cs] of Object.entries(clientsByUser)) for (const c of cs) userByClient[c] = u;
    const sent: Array<{ clientId: string; message: any }> = [];
    return {
        sent,
        sendToClient(clientId: string, message: any) { sent.push({ clientId, message }); return true; },
        broadcastToAll() { return undefined; },
        getClientsByUserId(userIds: string[], exclude?: string) {
            return userIds.flatMap((u) => (clientsByUser[u] ?? []).filter((c) => c !== exclude).map((clientId) => ({ clientId, userId: u })));
        },
        getUserIdForClient(clientId: string) { return userByClient[clientId] ?? null; },
        // realtime-modules 0.146: an invite's callerName comes from the
        // connection's auth context, never the frame (the gateway's router
        // answers this from the verified token's userContext).
        getClientData(clientId: string) {
            const userId = userByClient[clientId];
            return userId ? { userContext: { userId, displayName: displayNames[userId] } } : null;
        },
    };
}

const displayNames: Record<string, string> = { 'u-connor': 'Connor Hoehn', 'u-alice': 'Alice', 'u-bob': 'Bob' };

const invite = {
    callId: 'call-1', lobbyName: 'doc-1', callerId: 'u-connor', callerName: 'Connor Hoehn',
    targetUserIds: ['u-alice', 'u-bob'], kind: 'document-review', documentId: 'doc-1',
    title: 'Auth architecture review', documentIds: ['doc-1', 'doc-2'], media: 'video',
    message: 'Review the sign-in flow', participantCount: 1,
};

describe('offline invitee → notification', () => {
    let svc: any;
    afterEach(async () => { await svc?.dispose?.(); });

    it('rings the online target and leaves the offline one an inbox entry with the invite link', async () => {
        const router = makeRouter({ 'u-connor': ['c-connor'], 'u-alice': ['c-alice'] });
        const notifyUser = jest.fn(async () => ({ delivered: 0 }));
        svc = new CallService({ insecureAllowAll: true,
            messageRouter: router as any, logger: quiet as any,
            metaStore: new InMemoryDocumentCallMetaStore(),
            onOfflineInvite: makeOfflineInviteNotifier({ getNotificationService: () => ({ notifyUser }) }),
        });
        await svc.handleCallEvent('c-connor', 'invite', invite);

        expect(router.sent.some((s) => s.clientId === 'c-alice' && s.message.action === 'invite')).toBe(true);
        expect(notifyUser).toHaveBeenCalledTimes(1);
        expect(notifyUser).toHaveBeenCalledWith('u-bob', expect.objectContaining({
            type: 'document-call-invite',
            title: 'Connor Hoehn invited you to Auth architecture review',
            body: 'Review the sign-in flow',
            action: { label: 'Join call', href: '/documents/doc-1?call=call-1' },
            payload: expect.objectContaining({ callId: 'call-1', documentId: 'doc-1', link: '/documents/doc-1?call=call-1' }),
        }));
    });

    it('drops quietly when the notification service is not up yet', async () => {
        const notify = makeOfflineInviteNotifier({ getNotificationService: () => null });
        await expect(notify('u-bob', { callId: 'c', documentId: 'd', title: 't', callerId: 'x', documentIds: ['d'], media: 'video' }))
            .resolves.toBeUndefined();
    });

    it('builds the SPEC invite link', () => {
        expect(documentCallLink('doc 1', 'call/1')).toBe('/documents/doc%201?call=call%2F1');
    });
});

describe('dead-node roster prune (sweep leader)', () => {
    let svc: any;
    afterEach(async () => { await svc?.dispose?.(); });

    it("announces 'left' for a participant whose replica stopped heartbeating", async () => {
        const router = makeRouter({ 'u-connor': ['c-connor'], 'u-alice': ['c-alice'] });
        const redis = fakeNodeRedisV4();
        // Connor is on this replica; Alice's socket lived on node-b, which died.
        redis.strings.set('websocket:client:c-alice:node', 'node-b');
        svc = new CallService({ insecureAllowAll: true,
            messageRouter: router as any, logger: quiet as any,
            metaStore: new InMemoryDocumentCallMetaStore(),
            isClientAlive: makeIsClientAlive({ redis, nodeId: 'node-a', isLocalClient: (c) => c === 'c-connor' }),
        });
        await svc.handleCallEvent('c-connor', 'invite', invite);
        await svc.handleCallEvent('c-alice', 'accepted', { callId: 'call-1', lobbyName: 'doc-1', callerId: 'u-alice', targetUserIds: ['u-connor'] });
        router.sent.length = 0;

        // node-b is still alive → nothing pruned.
        redis.strings.set('websocket:node:node-b:heartbeat', '1');
        await svc.runInviteSweep();
        expect(router.sent.filter((s) => s.message.action === 'user-status')).toEqual([]);

        // node-b's heartbeat expires → Alice is pruned and announced left.
        redis.strings.delete('websocket:node:node-b:heartbeat');
        await svc.runInviteSweep();
        const left = router.sent.find((s) => s.clientId === 'c-connor' && s.message.action === 'user-status');
        expect(left?.message.data).toMatchObject({ callId: 'call-1', userId: 'u-alice', status: 'left' });
    });
});
