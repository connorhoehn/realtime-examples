// test/presence-service-pure.test.js
//
// Tests for PresenceService local-state operations not covered by the existing
// presence-service-fallback.test.js: updateChannelPresence reverse-index
// mutations, removeClientFromAllChannels cleanup, getChannelPresence lookup,
// and cleanupStaleClients TTL eviction.

const PresenceService = require('../src/services/presence-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MockRouter {
    constructor() {
        this.sent = [];
        this.redisAvailable = false;
    }
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    getClientData() { return null; }
}

function makeService() {
    const router = new MockRouter();
    // nodeManager not used by the tested methods; pass null
    const svc = new PresenceService(router, null, new NoopLogger());
    return { svc, router };
}

function makePresence(clientId, channels = [], overrides = {}) {
    return {
        clientId,
        status: 'online',
        channels,
        timestamp: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        lastHeartbeat: Date.now(),
        ...overrides,
    };
}

// ─── updateChannelPresence ────────────────────────────────────────────────────

describe('PresenceService — updateChannelPresence', () => {
    test('adds client to listed channels in channelPresence', async () => {
        const { svc } = makeService();
        const presence = makePresence('c1', ['room:1']);
        await svc.updateChannelPresence('c1', presence, ['room:1']);
        expect(svc.channelPresence.get('room:1').has('c1')).toBe(true);
    });

    test('updates clientChannels reverse index', async () => {
        const { svc } = makeService();
        const presence = makePresence('c1', ['room:1', 'room:2']);
        await svc.updateChannelPresence('c1', presence, ['room:1', 'room:2']);
        const channels = svc.clientChannels.get('c1');
        expect(channels.has('room:1') && channels.has('room:2')).toBe(true);
    });

    test('removes client from channels dropped in update', async () => {
        const { svc } = makeService();
        const p1 = makePresence('c1', ['room:1', 'room:2']);
        await svc.updateChannelPresence('c1', p1, ['room:1', 'room:2']);
        const p2 = makePresence('c1', ['room:2']);
        await svc.updateChannelPresence('c1', p2, ['room:2']);
        expect(svc.channelPresence.has('room:1')).toBe(false); // empty → deleted
        expect(svc.channelPresence.get('room:2').has('c1')).toBe(true);
    });

    test('drops empty channel map when last client leaves', async () => {
        const { svc } = makeService();
        await svc.updateChannelPresence('c1', makePresence('c1', ['room:1']), ['room:1']);
        await svc.updateChannelPresence('c1', makePresence('c1', []), []);
        expect(svc.channelPresence.has('room:1')).toBe(false);
    });
});

// ─── removeClientFromAllChannels ──────────────────────────────────────────────

describe('PresenceService — removeClientFromAllChannels', () => {
    test('removes client from all subscribed channels', async () => {
        const { svc } = makeService();
        await svc.updateChannelPresence('c1', makePresence('c1', ['room:A', 'room:B']), ['room:A', 'room:B']);
        svc.removeClientFromAllChannels('c1');
        expect(svc.channelPresence.has('room:A')).toBe(false);
        expect(svc.channelPresence.has('room:B')).toBe(false);
    });

    test('removes clientChannels entry', async () => {
        const { svc } = makeService();
        await svc.updateChannelPresence('c1', makePresence('c1', ['room:1']), ['room:1']);
        svc.removeClientFromAllChannels('c1');
        expect(svc.clientChannels.has('c1')).toBe(false);
    });

    test('leaves other clients in shared channels intact', async () => {
        const { svc } = makeService();
        await svc.updateChannelPresence('c1', makePresence('c1', ['room:1']), ['room:1']);
        await svc.updateChannelPresence('c2', makePresence('c2', ['room:1']), ['room:1']);
        svc.removeClientFromAllChannels('c1');
        expect(svc.channelPresence.get('room:1').has('c2')).toBe(true);
    });

    test('no-op for unknown client', () => {
        const { svc } = makeService();
        expect(() => svc.removeClientFromAllChannels('nobody')).not.toThrow();
    });
});

// ─── getChannelPresence ───────────────────────────────────────────────────────

describe('PresenceService — getChannelPresence', () => {
    test('returns empty array for unknown channel', () => {
        const { svc } = makeService();
        expect(svc.getChannelPresence('no-such')).toEqual([]);
    });

    test('returns array of all presence entries in a channel', async () => {
        const { svc } = makeService();
        const p1 = makePresence('c1', ['room:1']);
        const p2 = makePresence('c2', ['room:1']);
        await svc.updateChannelPresence('c1', p1, ['room:1']);
        await svc.updateChannelPresence('c2', p2, ['room:1']);
        const result = svc.getChannelPresence('room:1');
        expect(result).toHaveLength(2);
    });
});

// ─── cleanupStaleClients ─────────────────────────────────────────────────────

describe('PresenceService — cleanupStaleClients', () => {
    test('removes client whose lastHeartbeat exceeds STALE_THRESHOLD', () => {
        const { svc } = makeService();
        svc.STALE_THRESHOLD = 0; // everything is immediately stale
        const staleTs = Date.now() - 1;
        svc.clientPresence.set('c1', { lastHeartbeat: staleTs });
        svc.cleanupStaleClients();
        expect(svc.clientPresence.has('c1')).toBe(false);
    });

    test('keeps client whose lastHeartbeat is within STALE_THRESHOLD', () => {
        const { svc } = makeService();
        svc.STALE_THRESHOLD = 60000; // 1 minute
        svc.clientPresence.set('c1', { lastHeartbeat: Date.now() });
        svc.cleanupStaleClients();
        expect(svc.clientPresence.has('c1')).toBe(true);
    });

    test('resets isCleaningUp flag after completion', () => {
        const { svc } = makeService();
        svc.cleanupStaleClients();
        expect(svc.isCleaningUp).toBe(false);
    });

    test('no-op when clientPresence is empty', () => {
        const { svc } = makeService();
        expect(() => svc.cleanupStaleClients()).not.toThrow();
        expect(svc.clientPresence.size).toBe(0);
    });
});
