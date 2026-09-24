// test/integration/connection-storm.test.js
//
// Connection-storm chaos tests (R4 #4).
//
// Drives the real MessageRouter + real PresenceService + a NodeManager
// shaped mock (matching test/message-router.test.js conventions) through
// rapid connect / disconnect / subscribe cycles. Asserts that the three
// presence Maps (`clientPresence`, `channelPresence`, `clientChannels`),
// the router's `localClients` + `channelSequences` Maps, and the
// nodeManager's `channelToClients` reverse index all settle to zero
// after the storm — and that no disconnect timers leak.
//
// These scenarios CATCH the kind of bugs Wave 1 just fixed:
//   - R2 #1 (reconnection silent-fail when registration order was wrong)
//   - R2 #2 (disconnect timer not cleared on rapid disconnect cycles
//            → leaked timers + wiped-presence on reconnect)
//
// The test deliberately uses mocks for the WebSocket layer — no real
// server is spun up. All collaborators are in-process, so the entire
// suite settles in well under three seconds.

const MessageRouter = require('../../src/core/message-router');
const PresenceService = require('../../src/realtime-fanout/presence-service');
const { PRESENCE_DISCONNECT_DELAY_MS } = require('../../src/config/constants');

// Disconnect-cleanup timer + a generous flush margin. Used in every
// scenario to advance fake timers past the cleanup boundary without
// also walking forever through the recurring presence-heartbeat /
// cleanup-stale intervals (those would loop runAllTimers indefinitely).
const FLUSH_MS = PRESENCE_DISCONNECT_DELAY_MS + 100;

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

/**
 * NodeManager-shaped stub. Mirrors the helper in test/message-router.test.js
 * but keeps a real `channelToClients` Map so we can assert the reverse
 * index drains to zero after disconnects.
 */
function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-storm-1',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        async subscribeClientToChannel(clientId, channel) {
            if (!channelToClients.has(channel)) {
                channelToClients.set(channel, new Set());
            }
            channelToClients.get(channel).add(clientId);
        },
        async unsubscribeClientFromChannel(clientId, channel) {
            const set = channelToClients.get(channel);
            if (set) {
                set.delete(clientId);
                if (set.size === 0) channelToClients.delete(channel);
            }
        },
        getClientsForChannel(channel) {
            return channelToClients.get(channel) || new Set();
        },
        async getNodesForChannel(_channel) {
            return [this.nodeId];
        },
    };
}

/**
 * Construct an open-state mock WebSocket. `send` is a jest.fn() so callers
 * can spy on outbound frames if needed; in storm tests we generally don't.
 */
function makeWs() {
    return { readyState: 1, send: jest.fn() };
}

/**
 * Build a wired MessageRouter + PresenceService pair that share a node
 * manager and logger but talk only to each other (no Redis, no peer
 * messaging, no registry). Mirrors the in-process shape exercised by
 * src/server.js without booting an HTTP / WS server.
 */
function makeSystem() {
    const nodeManager = makeNodeManager();
    const logger = new NoopLogger();
    // Null Redis publisher/subscriber → router.redisAvailable = false →
    // sendToChannel falls back to local broadcast, which is exactly the
    // single-node path we want to exercise.
    const router = new MessageRouter(nodeManager, null, null, logger);
    const presence = new PresenceService(router, nodeManager, logger);
    return { router, presence, nodeManager, logger };
}

/**
 * Assert that every per-client Map / Set in the router + presence service
 * + nodeManager has drained back to size 0. This is the central
 * leak-detection invariant.
 */
function assertSystemDrained({ router, presence, nodeManager }, label = '') {
    const ctx = label ? ` [${label}]` : '';
    if (router.localClients.size !== 0) {
        throw new Error(`router.localClients leaked ${router.localClients.size}${ctx}`);
    }
    if (router.channelSequences.size !== 0) {
        throw new Error(`router.channelSequences leaked ${router.channelSequences.size}${ctx}`);
    }
    if (nodeManager.channelToClients.size !== 0) {
        throw new Error(`nodeManager.channelToClients leaked ${nodeManager.channelToClients.size}${ctx}`);
    }
    if (presence.clientPresence.size !== 0) {
        throw new Error(`presence.clientPresence leaked ${presence.clientPresence.size}${ctx}`);
    }
    if (presence.channelPresence.size !== 0) {
        throw new Error(`presence.channelPresence leaked ${presence.channelPresence.size}${ctx}`);
    }
    if (presence.clientChannels.size !== 0) {
        throw new Error(`presence.clientChannels leaked ${presence.clientChannels.size}${ctx}`);
    }
    if (presence.disconnectEviction.pendingCount !== 0) {
        throw new Error(`presence.disconnectEviction leaked ${presence.disconnectEviction.pendingCount}${ctx}`);
    }
}

/**
 * Drive a single connect through the public API surface that server.js
 * uses on a new WS upgrade: register the local client first, then ask
 * the presence service to mark it online. The order matters — R2 #1
 * was a regression where presence was set BEFORE registration, causing
 * sendToClient to silently drop the confirmation frame.
 */
async function connectClient(system, clientId) {
    // A verified identity, as the server registers every socket with — presence.set
    // checks each channel against it (NFR #176).
    system.router.registerLocalClient(clientId, makeWs(), { connected: true, userContext: { userId: clientId, isAdmin: true, channels: [] } });
    await system.presence.onClientConnect(clientId);
}

/**
 * Drive a disconnect through the same public surface server.js uses:
 * notify presence first (so it can broadcast the offline frame to peers
 * still subscribed), then unregister from the router.
 */
async function disconnectClient(system, clientId) {
    await system.presence.onClientDisconnect(clientId);
    await system.router.unregisterLocalClient(clientId);
}

// ---------------------------------------------------------------------------
// Scenario 1 — Steady storm: N sequential connect → disconnect cycles.
// ---------------------------------------------------------------------------

describe('connection-storm — steady N=50 connect/disconnect', () => {
    test('all presence + router Maps drain to zero after settle', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask'] });
        let system;
        try {
            system = makeSystem();
            const N = 50;
            for (let i = 0; i < N; i++) {
                await connectClient(system, `c-${i}`);
            }
            // All N should be tracked at the peak.
            expect(system.router.localClients.size).toBe(N);
            expect(system.presence.clientPresence.size).toBe(N);

            for (let i = 0; i < N; i++) {
                await disconnectClient(system, `c-${i}`);
            }

            // Disconnect schedules a delayed cleanup timer; flush it.
            jest.advanceTimersByTime(FLUSH_MS);
            // Allow the queued shadow-release microtask to run (no-op
            // here since no registry is wired, but matches server.js).
            await new Promise((r) => setImmediate(r));

            assertSystemDrained(system, 'steady storm');
        } finally {
            jest.useRealTimers();
            if (system) await system.presence.shutdown();
        }
    });
});

// ---------------------------------------------------------------------------
// Scenario 2 — Mid-connect kills: 30% of clients are disconnected before
// they ever subscribe to anything. This stresses the path where
// onClientDisconnect runs against a freshly-registered client whose
// `channels` set is empty.
// ---------------------------------------------------------------------------

describe('connection-storm — mid-connect kills (30% drop pre-subscribe)', () => {
    test('no orphaned entries in presence or router after settle', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask'] });
        let system;
        try {
            system = makeSystem();
            const N = 50;
            const ids = Array.from({ length: N }, (_, i) => `mid-${i}`);

            // Use a deterministic pseudo-random pattern so failures repro:
            // every third client is killed mid-connect.
            const killSet = new Set(ids.filter((_, i) => i % 3 === 0));

            for (const id of ids) {
                await connectClient(system, id);
                if (killSet.has(id)) {
                    // Kill before any subscribe step — straight to disconnect.
                    await disconnectClient(system, id);
                }
            }

            // Drain survivors.
            for (const id of ids) {
                if (!killSet.has(id)) await disconnectClient(system, id);
            }

            jest.advanceTimersByTime(FLUSH_MS);
            await new Promise((r) => setImmediate(r));

            assertSystemDrained(system, 'mid-connect kills');
        } finally {
            jest.useRealTimers();
            if (system) await system.presence.shutdown();
        }
    });
});

// ---------------------------------------------------------------------------
// Scenario 3 — Subscribe-during-disconnect race.
//
// Each client subscribes to a shared channel, sets channel-bound presence,
// then disconnects. The disconnect sets the presence offline, schedules
// the cleanup timer, and the router unregister tears down the channel
// subscription. We assert no double-decrement (would surface as a
// negative-shaped Map state) and that the channelPresence map drains.
// ---------------------------------------------------------------------------

describe('connection-storm — subscribe-during-disconnect race', () => {
    test('concurrent subscribe + disconnect does not double-decrement', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask'] });
        let system;
        try {
            system = makeSystem();
            const N = 30;
            const channel = 'storm-room';

            for (let i = 0; i < N; i++) {
                const id = `race-${i}`;
                await connectClient(system, id);
                await system.router.subscribeToChannel(id, channel);
                // Bind presence to the channel so channelPresence is populated.
                await system.presence.handleSetPresence(id, {
                    status: 'online',
                    metadata: { userId: `u-${i}` },
                    channels: [channel],
                });
            }

            // Sanity: peak state.
            expect(system.presence.channelPresence.get(channel)?.size).toBe(N);
            expect(system.nodeManager.channelToClients.get(channel)?.size).toBe(N);
            // Sequences are populated for the channel after first send.
            await system.router.sendToChannel(channel, { hello: 'world' });
            expect(system.router.channelSequences.has(channel)).toBe(false);
            // ↑ getNextSequence is only called on the Redis path; with a null
            // publisher we go straight to broadcastToLocalChannel and never
            // bump the sequence map. That's the expected degraded-mode
            // behaviour — assert it explicitly so a future regression that
            // moves the increment outside the Redis branch is caught.

            // Race: kick off disconnects + one extra subscribe attempt
            // for the SAME clientId in flight (post-disconnect subscribe
            // is rejected by router.subscribeToChannel because the local
            // client entry is gone, so it MUST NOT add a stray entry).
            const disconnectPromises = [];
            for (let i = 0; i < N; i++) {
                const id = `race-${i}`;
                disconnectPromises.push(disconnectClient(system, id));
                // Fire-and-forget a redundant subscribe — should be a no-op
                // because unregisterLocalClient already nulled this client.
                disconnectPromises.push(
                    system.router.subscribeToChannel(id, channel).catch(() => {})
                );
            }
            await Promise.all(disconnectPromises);

            jest.advanceTimersByTime(FLUSH_MS);
            await new Promise((r) => setImmediate(r));

            // Channel-scoped presence + reverse index must be fully cleared.
            expect(system.presence.channelPresence.has(channel)).toBe(false);
            expect(system.nodeManager.channelToClients.has(channel)).toBe(false);

            assertSystemDrained(system, 'subscribe/disconnect race');
        } finally {
            jest.useRealTimers();
            if (system) await system.presence.shutdown();
        }
    });
});

// ---------------------------------------------------------------------------
// Scenario 4 — Reconnect storm (covers R2 #2 directly).
//
// 30 clients connect, then 30 disconnect, and BEFORE the disconnect
// timer fires, the same 30 clientIds reconnect. The Wave 1 fix to
// onClientConnect cancels the pending disconnect timer; without it the
// timer would fire mid-reconnection and wipe live presence entries.
//
// Assertion: after the reconnect wave, presence + router state reflects
// 30 LIVE clients (not 0, not 60, not negative). After a final clean
// disconnect we drain back to zero.
// ---------------------------------------------------------------------------

describe('connection-storm — reconnect storm with pending disconnect timers', () => {
    test('reconnect cancels pending disconnect timer; live presence preserved', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask'] });
        let system;
        try {
            system = makeSystem();
            const N = 30;
            const ids = Array.from({ length: N }, (_, i) => `recon-${i}`);

            for (const id of ids) await connectClient(system, id);
            // Disconnect every client — schedules N cleanup timers.
            for (const id of ids) await disconnectClient(system, id);

            // At this point the disconnectEviction timer should hold N entries
            // (one per disconnected client) — pending cleanup that hasn't
            // fired yet because we're on fake timers.
            expect(system.presence.disconnectEviction.pendingCount).toBe(N);

            // Reconnect with the SAME clientIds before the timers fire.
            // R2 #2's fix: onClientConnect must clear the pending disconnect
            // timer so the cleanup callback never fires on the live client.
            for (const id of ids) await connectClient(system, id);

            // All N clients should be live again, and ALL pending timers
            // should be cancelled — this is the bug we're catching.
            expect(system.router.localClients.size).toBe(N);
            expect(system.presence.clientPresence.size).toBe(N);
            expect(system.presence.disconnectEviction.pendingCount).toBe(0);

            // If the bug were present, advancing timers would now wipe
            // some/all live presence entries. With the fix, this is a no-op.
            jest.advanceTimersByTime(FLUSH_MS);
            await new Promise((r) => setImmediate(r));
            expect(system.presence.clientPresence.size).toBe(N);

            // Clean shutdown.
            for (const id of ids) await disconnectClient(system, id);
            jest.advanceTimersByTime(FLUSH_MS);
            await new Promise((r) => setImmediate(r));
            assertSystemDrained(system, 'reconnect storm');
        } finally {
            jest.useRealTimers();
            if (system) await system.presence.shutdown();
        }
    });
});
