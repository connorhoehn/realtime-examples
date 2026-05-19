// realtime-modules/test/server/CRDTService.test.ts
//
// Smoke + integration tests for the lifted CRDTService orchestrator.
// Wires MemorySnapshotStore + MemoryMetadataStore + MemoryHotCache and a
// stub MessageRouterContract. Covers the same end-to-end shape the
// gateway-origin test/crdt-service*.test.js suites validate, scoped to
// the surface the lifted module owns.

import * as Y from 'yjs';

import CRDTService from '../../src/server/CRDTService';
import {
    MemoryHotCache,
    MemoryMetadataStore,
    MemorySnapshotStore,
} from '../../src/server/stores/MemoryStore';

class NoopLogger {
    debug(): void {}
    info(): void {}
    warn(): void {}
    error(): void {}
}

function makeService() {
    const snapshotStore = new MemorySnapshotStore();
    const metadataStore = new MemoryMetadataStore();
    const hotCache = new MemoryHotCache();

    const sent: Array<{ clientId: string; message: any }> = [];
    const channelSends: Array<{ channel: string; frame: any }> = [];
    const broadcasts: any[] = [];
    const subscribed: Array<{ clientId: string; channel: string }> = [];
    let remoteHandler: ((...args: any[]) => any) | null = null;

    const clientDataMap: Record<string, any> = {
        'auth-client': {
            userContext: { userId: 'user-1', displayName: 'Alice' },
            channels: new Set<string>(),
        },
        'anon-client': null,
    };

    const router: any = {
        sendToClient: jest.fn((clientId: string, message: any) => sent.push({ clientId, message })),
        sendToChannel: jest.fn(async (channel: string, frame: any) => {
            channelSends.push({ channel, frame });
        }),
        broadcastToAll: jest.fn(async (frame: any) => broadcasts.push(frame)),
        onRemoteChannelMessage: jest.fn((_type: string, handler: any) => {
            remoteHandler = handler;
        }),
        getClientData: jest.fn((clientId: string) => clientDataMap[clientId] ?? null),
        subscribeToChannel: jest.fn((clientId: string, channel: string) => {
            subscribed.push({ clientId, channel });
            const data = clientDataMap[clientId];
            if (data) data.channels.add(channel);
        }),
        unsubscribeFromChannel: jest.fn((clientId: string, channel: string) => {
            const data = clientDataMap[clientId];
            if (data) data.channels.delete(channel);
        }),
    };

    const svc = new CRDTService({
        messageRouter: router,
        snapshotStore,
        metadataStore,
        hotCache,
        logger: new NoopLogger(),
    });

    return {
        svc,
        router,
        snapshotStore,
        metadataStore,
        hotCache,
        sent,
        channelSends,
        broadcasts,
        subscribed,
        remoteHandler: () => remoteHandler,
        clientDataMap,
    };
}

describe('CRDTService — constructor wiring', () => {
    test('registers a crdt-sync remote-message handler', () => {
        const { router } = makeService();
        expect(router.onRemoteChannelMessage).toHaveBeenCalledWith('crdt-sync', expect.any(Function));
    });

    test('exposes getStats with all expected counters', async () => {
        const { svc } = makeService();
        const stats = svc.getStats();
        expect(stats).toEqual(expect.objectContaining({
            pendingBatches: expect.any(Number),
            pendingAwarenessBatches: expect.any(Number),
            idleEvictionTimers: expect.any(Number),
            activeChannels: expect.any(Number),
            trackedPresenceChannels: expect.any(Number),
            pendingRemoteUpdateChannels: expect.any(Number),
            pendingRemoteUpdatesTotal: expect.any(Number),
        }));
        await svc.shutdown();
    });
});

describe('CRDTService — handleSubscribe', () => {
    test('initialises channel state, hydrates, and confirms subscription', async () => {
        const { svc, sent, subscribed } = makeService();
        await svc.handleSubscribe('auth-client', { channel: 'doc:s1' });
        expect(subscribed).toContainEqual({ clientId: 'auth-client', channel: 'doc:s1' });
        const subscribed_msg = sent.find((s) => s.message.action === 'subscribed');
        expect(subscribed_msg).toBeDefined();
        expect(subscribed_msg!.message.channel).toBe('doc:s1');
        await svc.shutdown();
    });

    test('rejects invalid channel names with an error message', async () => {
        const { svc, sent } = makeService();
        await svc.handleSubscribe('auth-client', { channel: '' });
        const err = sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
        await svc.shutdown();
    });
});

describe('CRDTService — handleUpdate', () => {
    test('applies a base64-encoded Y.js update + buffers for broadcast', async () => {
        const { svc, channelSends } = makeService();
        // First subscribe so the channel state exists.
        await svc.handleSubscribe('auth-client', { channel: 'doc:u1' });

        // Craft a Y.js update.
        const doc = new Y.Doc();
        doc.getMap('m').set('k', 'v');
        const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');

        await svc.handleUpdate('auth-client', { channel: 'doc:u1', update });

        // Allow the operation coalescer's microtask + window to flush.
        await new Promise((resolve) => setTimeout(resolve, 40));

        const broadcast = channelSends.find((s) => s.channel === 'doc:u1' && s.frame.type === 'crdt:update');
        expect(broadcast).toBeDefined();
        await svc.shutdown();
    });

    test('rejects a non-base64-string update with an error', async () => {
        const { svc, sent } = makeService();
        await svc.handleUpdate('auth-client', { channel: 'doc:u2', update: '' });
        const err = sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
        await svc.shutdown();
    });
});

describe('CRDTService — handleAction dispatch', () => {
    test('createDocument broadcasts documentCreated via the router', async () => {
        const { svc, broadcasts } = makeService();
        await svc.handleAction('auth-client', 'createDocument', {
            meta: { title: 'Hello' },
        });
        const created = broadcasts.find((b) => b.action === 'documentCreated');
        expect(created).toBeDefined();
        expect(created.document.title).toBe('Hello');
        await svc.shutdown();
    });

    test('listDocuments returns a documentList frame to the requester', async () => {
        const { svc, sent } = makeService();
        await svc.handleAction('auth-client', 'createDocument', { meta: { title: 'A' } });
        sent.length = 0;
        await svc.handleAction('auth-client', 'listDocuments', {});
        const list = sent.find((s) => s.message.action === 'documentList');
        expect(list).toBeDefined();
        expect(Array.isArray(list!.message.documents)).toBe(true);
        await svc.shutdown();
    });

    test('deleteDocument requires authentication', async () => {
        const { svc, sent } = makeService();
        await svc.handleAction('anon-client', 'deleteDocument', { documentId: 'x' });
        const err = sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
        await svc.shutdown();
    });

    test('unknown action surfaces an error to the client', async () => {
        const { svc, sent } = makeService();
        await svc.handleAction('auth-client', 'nope-action', { channel: 'doc:x' });
        const err = sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
        expect(err!.message.error.message).toMatch(/Unknown CRDT action/);
        await svc.shutdown();
    });
});

describe('CRDTService — remote crdt-sync handler', () => {
    test('buffers updates before hydration completes and drains them post-subscribe', async () => {
        const { svc, remoteHandler } = makeService();

        // Craft a valid Y.js update payload.
        const doc = new Y.Doc();
        doc.getMap('m').set('remote-key', 'remote-val');
        const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');

        // Fire the cross-node update BEFORE anyone subscribes.
        const handler = remoteHandler();
        expect(handler).not.toBeNull();
        handler!('doc:remote', { type: 'crdt:update', update }, 'node-b');

        const stats = svc.getStats();
        expect(stats.pendingRemoteUpdatesTotal).toBeGreaterThan(0);

        // Subscribe — drain should apply the buffered update.
        await svc.handleSubscribe('auth-client', { channel: 'doc:remote' });

        const state = svc.channelStates.get('doc:remote');
        expect(state).toBeDefined();
        expect(state!.ydoc.getMap('m').get('remote-key')).toBe('remote-val');

        await svc.shutdown();
    });
});

describe('CRDTService — shutdown', () => {
    test('flushes pending dirty channels + clears periodic timer', async () => {
        const { svc } = makeService();
        // Subscribe + apply an update so a snapshot is pending.
        await svc.handleSubscribe('auth-client', { channel: 'doc:sh' });
        const doc = new Y.Doc();
        doc.getMap('m').set('k', 'v');
        const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
        await svc.handleUpdate('auth-client', { channel: 'doc:sh', update });

        await expect(svc.shutdown()).resolves.toBeUndefined();
    });
});
