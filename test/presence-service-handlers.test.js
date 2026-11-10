// test/presence-service-handlers.test.js
//
// Tests for PresenceService's public handler methods:
//   handleSetPresence, handleGetPresence, handleSubscribePresence,
//   handleUnsubscribePresence, handleHeartbeat, handleAction (dispatch).
//
// The pure helpers (updateChannelPresence, removeClientFromAllChannels,
// getChannelPresence, cleanupStaleClients, disconnectEviction) are
// covered by presence-service-pure.test.js.  Redis degradation is covered
// by presence-service-fallback.test.js.

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

// recordPresenceShadow is called in some paths; stub it to avoid importing
// the observability module's prom deps.
jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));

const PresenceService = require('../src/realtime-fanout/presence-service');
const { enforceChannelPermission } = require('../src/realtime-fanout/authz-interceptor');

class MockRouter {
    constructor() {
        this.sent         = [];
        this.subscribed   = [];
        this.unsubscribed = [];
        this.channelSent  = [];
    }
    // NFR #153: the reader is an admin on these rosters; `get {targetClientId}`
    // answers only through a channel the caller is subscribed to.
    // One stable object, like the real registry entry: realtime-modules
    // >= 0.146 drops a reply when the socket's userContext changed (by
    // identity) while the read was in flight.
    getClientData() {
        this._data = this._data || { userContext: { userId: 'reader', isAdmin: true, channels: [] }, channels: ['presence:room-a', 'presence:room-shared'] };
        return this._data;
    }
    checkChannel() { return true; } // these harnesses are not about channel authorization
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async sendToChannel(ch, msg, excludeClientId) { this.channelSent.push({ channel: ch, message: msg }); }
    async subscribeToChannel(clientId, ch) { this.subscribed.push({ clientId, channel: ch }); }
    async unsubscribeFromChannel(clientId, ch) { this.unsubscribed.push({ clientId, channel: ch }); }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeService() {
    const router = new MockRouter();
    const svc    = new PresenceService(router, null, new NoopLogger());
    return { svc, router };
}

function sentTo(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
}

afterEach(() => {
    enforceChannelPermission.mockReturnValue(true);
});

// Shut down intervals after each test so Jest doesn't linger.
let services = [];
afterEach(async () => {
    for (const svc of services) {
        await svc.shutdown();
    }
    services = [];
});

function track(svc) {
    services.push(svc);
    return svc;
}

// ─── handleSetPresence ────────────────────────────────────────────────────────

describe('PresenceService — handleSetPresence: validation', () => {
    test('missing status sends error and returns early', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });

    test('invalid status sends error', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', { status: 'invisible' });

        const msgs = sentTo(router, 'c-1');
        expect(msgs[0].type).toBe('error');
    });
});

describe('PresenceService — handleSetPresence: happy path', () => {
    test('sends type:presence action:set ack', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', { status: 'online' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'set');
        expect(acks).toHaveLength(1);
        expect(acks[0].type).toBe('presence');
    });

    test('ack includes presence object with the submitted status', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', { status: 'away' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'set');
        expect(ack.presence.status).toBe('away');
        expect(ack.presence.clientId).toBe('c-1');
    });

    test('ack includes a timestamp string', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', { status: 'busy' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'set');
        expect(typeof ack.timestamp).toBe('string');
    });

    test('stores presence in clientPresence map', async () => {
        const { svc } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', { status: 'online' });

        expect(svc.clientPresence.has('c-1')).toBe(true);
        expect(svc.clientPresence.get('c-1').status).toBe('online');
    });

    test('all four valid statuses are accepted', async () => {
        for (const status of ['online', 'away', 'busy', 'offline']) {
            const { svc, router } = makeService();
            track(svc);
            await svc.handleSetPresence('c-1', { status });

            const ack = sentTo(router, 'c-1').find((m) => m.action === 'set');
            expect(ack).toBeTruthy();
        }
    });
});

// ─── handleGetPresence ────────────────────────────────────────────────────────

describe('PresenceService — handleGetPresence: validation', () => {
    test('neither targetClientId nor channel sends error', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleGetPresence('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs[0].type).toBe('error');
    });

    test('unknown targetClientId sends error', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleGetPresence('c-1', { targetClientId: 'nobody' });

        const msgs = sentTo(router, 'c-1');
        expect(msgs[0].type).toBe('error');
    });
});

describe('PresenceService — handleGetPresence: happy path', () => {
    test('returns presence for a known targetClientId', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSetPresence('c-2', { status: 'online', channels: ['room-shared'] });
        router.sent = [];

        await svc.handleGetPresence('c-1', { targetClientId: 'c-2' });

        const msg = sentTo(router, 'c-1').find((m) => m.action === 'presence');
        expect(msg).toBeTruthy();
        expect(msg.type).toBe('presence');
        expect(msg.data.status).toBe('online');
    });

    test('returns channel presence array when queried by channel', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSetPresence('c-2', { status: 'online', channels: ['room-a'] });
        router.sent = [];

        await svc.handleGetPresence('c-1', { channel: 'room-a' });

        const msg = sentTo(router, 'c-1').find((m) => m.action === 'presence');
        expect(msg).toBeTruthy();
        expect(Array.isArray(msg.data)).toBe(true);
    });

    test('returns empty array for channel with no subscribers', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleGetPresence('c-1', { channel: 'empty-room' });

        const msg = sentTo(router, 'c-1').find((m) => m.action === 'presence');
        expect(Array.isArray(msg.data)).toBe(true);
        expect(msg.data).toHaveLength(0);
    });

    test('response includes a timestamp string', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleGetPresence('c-1', { channel: 'room-x' });

        const msg = sentTo(router, 'c-1').find((m) => m.action === 'presence');
        expect(typeof msg.timestamp).toBe('string');
    });
});

// ─── handleSubscribePresence ──────────────────────────────────────────────────

describe('PresenceService — handleSubscribePresence: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSubscribePresence('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs[0].type).toBe('error');
    });

    test('authz failure returns early without sending subscribed ack', async () => {
        enforceChannelPermission.mockReturnValue(false);
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSubscribePresence('c-1', { channel: 'room-1' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'subscribed');
        expect(acks).toHaveLength(0);
    });
});

describe('PresenceService — handleSubscribePresence: happy path', () => {
    test('sends type:presence action:subscribed ack with channel and timestamp', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSubscribePresence('c-1', { channel: 'room-1' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'subscribed');
        expect(ack).toBeTruthy();
        expect(ack.type).toBe('presence');
        expect(ack.channel).toBe('room-1');
        expect(typeof ack.timestamp).toBe('string');
    });

    test('ack includes a presence array for the channel', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSubscribePresence('c-1', { channel: 'room-1' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'subscribed');
        expect(Array.isArray(ack.presence)).toBe(true);
    });

    test('calls subscribeToChannel with presence: prefix on the router', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleSubscribePresence('c-1', { channel: 'board-1' });

        expect(router.subscribed).toContainEqual({ clientId: 'c-1', channel: 'presence:board-1' });
    });
});

// ─── handleUnsubscribePresence ────────────────────────────────────────────────

describe('PresenceService — handleUnsubscribePresence: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleUnsubscribePresence('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs[0].type).toBe('error');
    });
});

describe('PresenceService — handleUnsubscribePresence: happy path', () => {
    test('sends type:presence action:unsubscribed ack with channel and timestamp', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleUnsubscribePresence('c-1', { channel: 'room-1' });

        const msgs = sentTo(router, 'c-1').filter((m) => m.action === 'unsubscribed');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('presence');
        expect(msgs[0].channel).toBe('room-1');
        expect(typeof msgs[0].timestamp).toBe('string');
    });

    test('calls unsubscribeFromChannel with presence: prefix on the router', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleUnsubscribePresence('c-1', { channel: 'room-2' });

        expect(router.unsubscribed).toContainEqual({ clientId: 'c-1', channel: 'presence:room-2' });
    });
});

// ─── handleHeartbeat ─────────────────────────────────────────────────────────

describe('PresenceService — handleHeartbeat', () => {
    test('updates lastSeen and lastHeartbeat for an existing client', async () => {
        const { svc } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', { status: 'online' });

        const before = svc.clientPresence.get('c-1').lastHeartbeat;
        await new Promise((r) => setTimeout(r, 5));
        await svc.handleHeartbeat('c-1', {});

        const after = svc.clientPresence.get('c-1').lastHeartbeat;
        expect(after).toBeGreaterThanOrEqual(before);
        expect(svc.clientPresence.get('c-1').lastSeen).toBeTruthy();
    });

    test('is a no-op for a client with no presence (does not throw)', async () => {
        const { svc } = makeService();
        track(svc);
        await expect(svc.handleHeartbeat('unknown-client', {})).resolves.toBeUndefined();
    });
});

// ─── handleAction (dispatch) ──────────────────────────────────────────────────

describe('PresenceService — handleAction', () => {
    test('dispatches "set" action to handleSetPresence', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleAction('c-1', 'set', { status: 'online' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'set');
        expect(acks).toHaveLength(1);
    });

    test('dispatches "subscribe" action to handleSubscribePresence', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleAction('c-1', 'subscribe', { channel: 'room-a' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'subscribed');
        expect(acks).toHaveLength(1);
    });

    test('dispatches "unsubscribe" action to handleUnsubscribePresence', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleAction('c-1', 'unsubscribe', { channel: 'room-a' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'unsubscribed');
        expect(acks).toHaveLength(1);
    });

    test('sends error for unknown action', async () => {
        const { svc, router } = makeService();
        track(svc);
        await svc.handleAction('c-1', 'teleport', {});

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── getStats ─────────────────────────────────────────────────────────────────

describe('PresenceService — getStats', () => {
    test('returns zero stats when no activity', () => {
        const { svc } = makeService();
        track(svc);
        const stats = svc.getStats();

        expect(stats.connectedClients).toBe(0);
        expect(stats.activeChannels).toBe(0);
        expect(typeof stats.statusBreakdown).toBe('object');
    });

    test('connectedClients reflects clientPresence size', async () => {
        const { svc } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', { status: 'online' });
        await svc.handleSetPresence('c-2', { status: 'away' });

        expect(svc.getStats().connectedClients).toBe(2);
    });

    test('statusBreakdown counts by status', async () => {
        const { svc } = makeService();
        track(svc);
        await svc.handleSetPresence('c-1', { status: 'online' });
        await svc.handleSetPresence('c-2', { status: 'online' });
        await svc.handleSetPresence('c-3', { status: 'away' });

        const breakdown = svc.getStats().statusBreakdown;
        expect(breakdown.online).toBe(2);
        expect(breakdown.away).toBe(1);
    });

    test('isDistributed is true when messageRouter is provided', () => {
        const { svc } = makeService();
        track(svc);
        expect(svc.getStats().isDistributed).toBe(true);
    });
});
