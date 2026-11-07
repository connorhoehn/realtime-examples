// test/message-router-error-paths.test.js
//
// Error- and edge-path coverage for src/core/message-router.ts (~3000 lines,
// thin on the failure branches). These tests lock in the behaviours that EKS
// audit findings #11 (peer-route fallback), #12 (egress / per-client send
// drops), #15 (aggregate send-admission) and #18 (owner-routing fail-open)
// depend on — paths a refactor could silently break with no test catching it.
//
// Conventions match the sibling message-router-*.test.js files:
//   - real MessageRouter against stub nodeManager / EventEmitter redis stubs
//   - real ../observability/metrics registry; assertions diff before/after
//     so cumulative counters stay test-order-independent (no resetModules,
//     which would split the lazy-required metrics registry into two copies).
//   - flag-gated behaviour (handoff / admission) sets process.env BEFORE
//     `new MessageRouter(...)` because those flags resolve ONCE at construction.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');
const metrics = require('../src/observability/metrics');

const THIS_NODE = 'node-local';
const REMOTE_NODE = 'node-remote';

const routers = new Set();
function createTrackedRouter(...args) {
    const router = new MessageRouter(...args);
    routers.add(router);
    return router;
}

class SilentLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager(overrides = {}) {
    return Object.assign({
        nodeId: THIS_NODE,
        getNodesForChannel: jest.fn().mockResolvedValue([]),
        getClientNode: jest.fn().mockResolvedValue(null),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
    }, overrides);
}

function makeRedis(overrides = {}) {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    return Object.assign(ee, overrides);
}

/** clientId → fake socket registration on a real router. */
function registerClient(router, clientId, ws, metadata = {}) {
    router.localClients.set(clientId, {
        ws,
        metadata,
        channels: new Set(),
        joinedAt: new Date(),
    });
}

/** Read messages_dropped_total{reason=...} from the live registry snapshot. */
function dropCount(reason) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) =>
        m.name === 'messages_dropped_total'
        && m.type === 'counter'
        && (m.labels || {}).reason === reason);
    return sample ? sample.value : 0;
}

/** Read gateway_channel_publish_total{outcome=...} from the live registry snapshot. */
function channelPublishCount(outcome) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) =>
        m.name === 'gateway_channel_publish_total'
        && m.type === 'counter'
        && (m.labels || {}).outcome === outcome);
    return sample ? sample.value : 0;
}

// Keep ownership-routing in its documented default-ON posture between tests so
// the peer/fail-open branches are reachable; individual tests override as noted.
const _origOwnershipEnv = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
beforeEach(() => { delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING; });
afterEach(async () => {
    for (const router of routers) await router.cleanup();
    routers.clear();
    jest.restoreAllMocks();
    jest.clearAllMocks();
    if (_origOwnershipEnv == null) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
    else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = _origOwnershipEnv;
});

// ────────────────────────────────────────────────────────────────────────────
// Finding #18 — owner-routing fail-open when no RoomOwnershipService is wired
// ────────────────────────────────────────────────────────────────────────────

describe('owner-routing fail-open (RoomOwnershipService null / disabled)', () => {
    test('no ownership service attached → owner-routed channel still fans out via Redis (no throw)', async () => {
        // Owner-routed prefix (chat:) + a remote node subscribed → the Redis
        // fan-out publish must happen because there is NO ownership service to
        // peer-route through. Fail-open = the message still goes out.
        const nodeManager = makeNodeManager({
            getNodesForChannel: jest.fn().mockResolvedValue([REMOTE_NODE]),
        });
        const pub = makeRedis();
        const router = createTrackedRouter(nodeManager, pub, makeRedis(), new SilentLogger());
        // Defeat the lazy room-ownership-service bootstrap so the branch reads a
        // resolved-null cache (the on-cluster "ownership not enabled" posture).
        router._roomOwnershipServiceCached = null;

        await expect(
            router.sendToChannel('chat:room-failopen', { type: 'channel_message' }),
        ).resolves.toBeUndefined();
        expect(pub.publish).toHaveBeenCalledTimes(1);
    });

    test('ownership service present but isEnabled() === false → fail-open to Redis fan-out', async () => {
        const nodeManager = makeNodeManager({
            getNodesForChannel: jest.fn().mockResolvedValue([REMOTE_NODE]),
        });
        const pub = makeRedis();
        const router = createTrackedRouter(nodeManager, pub, makeRedis(), new SilentLogger());
        router.attachRoomOwnership({
            isEnabled: () => false,            // disabled → skip peer routing
            getOwner: jest.fn(),               // must NOT be consulted
            getPeerMessaging: jest.fn(),
        });

        await router.sendToChannel('chat:room-disabled', { type: 'channel_message' });

        expect(pub.publish).toHaveBeenCalledTimes(1);
        expect(router._roomOwnershipService.getOwner).not.toHaveBeenCalled();
    });

    test('WSG_ENABLE_OWNERSHIP_ROUTING=false → owner-routed channel bypasses ownership entirely', async () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
        const nodeManager = makeNodeManager({
            getNodesForChannel: jest.fn().mockResolvedValue([REMOTE_NODE]),
        });
        const pub = makeRedis();
        const router = createTrackedRouter(nodeManager, pub, makeRedis(), new SilentLogger());
        const getOwner = jest.fn();
        router.attachRoomOwnership({ isEnabled: () => true, getOwner, getPeerMessaging: jest.fn() });

        await router.sendToChannel('chat:room-flagoff', { type: 'channel_message' });

        expect(getOwner).not.toHaveBeenCalled();
        expect(pub.publish).toHaveBeenCalledTimes(1);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Finding #11 — peer-route failure → fallback (hinted-handoff OFF vs ON)
// ────────────────────────────────────────────────────────────────────────────

describe('peer-route failure fallback (WSG_HINTED_HANDOFF off vs on)', () => {
    function makeRemoteOwnershipSvc(sendToPeerImpl) {
        return {
            isEnabled: () => true,
            getOwner: () => ({ ownerId: REMOTE_NODE, isLocal: false }),
            getPeerMessaging: () => ({ sendToPeer: sendToPeerImpl }),
        };
    }

    test('handoff OFF: peer-send reject falls through to Redis fan-out (the message is not lost)', async () => {
        delete process.env.WSG_HINTED_HANDOFF; // default OFF
        const nodeManager = makeNodeManager({
            getNodesForChannel: jest.fn().mockResolvedValue([REMOTE_NODE]),
        });
        const pub = makeRedis();
        const router = createTrackedRouter(nodeManager, pub, makeRedis(), new SilentLogger());
        const sendToPeer = jest.fn().mockRejectedValue(
            Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' }));
        router.attachRoomOwnership(makeRemoteOwnershipSvc(sendToPeer));

        await router.sendToChannel('chat:room-handoff-off', { type: 'channel_message' });

        expect(sendToPeer).toHaveBeenCalledTimes(1);
        // enqueue() returns false with the flag off → Redis fan-out fallback runs.
        expect(pub.publish).toHaveBeenCalledTimes(1);
    });

    test('handoff ON: peer-send reject is queued for replay + local broadcast, NO Redis fan-out', async () => {
        process.env.WSG_HINTED_HANDOFF = 'true'; // resolved at construction
        try {
            const nodeManager = makeNodeManager({
                getNodesForChannel: jest.fn().mockResolvedValue([REMOTE_NODE]),
                // a local subscriber so broadcastToLocalChannel has something to do
                getClientsForChannel: jest.fn().mockReturnValue(new Set(['local-sub'])),
            });
            const pub = makeRedis();
            const router = createTrackedRouter(nodeManager, pub, makeRedis(), new SilentLogger());
            const broadcastSpy = jest.spyOn(router, 'broadcastToLocalChannel').mockImplementation(() => {});
            const sendToPeer = jest.fn().mockRejectedValue(
                Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }));
            router.attachRoomOwnership(makeRemoteOwnershipSvc(sendToPeer));

            await router.sendToChannel('chat:room-handoff-on', { type: 'channel_message' });

            expect(sendToPeer).toHaveBeenCalledTimes(1);
            // Flag ON → frame waits in the per-peer queue; local subs still get it,
            // but we must NOT degrade to full-cluster Redis fan-out.
            expect(broadcastSpy).toHaveBeenCalledTimes(1);
            expect(pub.publish).not.toHaveBeenCalled();
        } finally {
            delete process.env.WSG_HINTED_HANDOFF;
        }
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Finding #12 / #14 — sendToLocalClient per-client send drops
// (CLOSING readyState=2 + client_gone are already covered elsewhere; this
//  pins CLOSED readyState=3 and the two serialize_error sub-paths.)
// ────────────────────────────────────────────────────────────────────────────

describe('sendToLocalClient drop paths', () => {
    function makeRouter() {
        return createTrackedRouter(makeNodeManager(), makeRedis(), makeRedis(), new SilentLogger());
    }

    test('CLOSED socket (readyState=3) → returns false + ticks socket_state drop, never calls send', () => {
        const router = makeRouter();
        const send = jest.fn();
        registerClient(router, 'c-closed', { readyState: 3, send });

        const before = dropCount('socket_state');
        const ok = router.sendToLocalClient('c-closed', { type: 'chat', payload: 'x' });

        expect(ok).toBe(false);
        expect(send).not.toHaveBeenCalled();
        expect(dropCount('socket_state')).toBe(before + 1);
    });

    test('unserializable payload (circular ref) → returns false + ticks serialize_error, never calls send', () => {
        const router = makeRouter();
        const send = jest.fn();
        registerClient(router, 'c-circular', { readyState: 1, send });

        const circular = { type: 'chat' };
        circular.self = circular; // JSON.stringify throws

        const before = dropCount('serialize_error');
        const ok = router.sendToLocalClient('c-circular', circular);

        expect(ok).toBe(false);
        expect(send).not.toHaveBeenCalled();
        expect(dropCount('serialize_error')).toBe(before + 1);
    });

    test('ws.send throws (socket died mid-send, EPIPE) → returns false + ticks serialize_error', () => {
        const router = makeRouter();
        const send = jest.fn(() => {
            throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
        });
        // readyState OPEN so we pass the gate and reach the wsSend try/catch.
        registerClient(router, 'c-epipe', { readyState: 1, send });

        const before = dropCount('serialize_error');
        const ok = router.sendToLocalClient('c-epipe', { type: 'chat', payload: 'x' });

        expect(ok).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
        expect(dropCount('serialize_error')).toBe(before + 1);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Finding #15 — aggregate send-admission (WSG_SEND_ADMISSION) rejection shape
// ────────────────────────────────────────────────────────────────────────────

describe('send-admission rejection (lossless frames, WSG_SEND_ADMISSION)', () => {
    const ADMISSION_KEYS = ['WSG_SEND_ADMISSION', 'WSG_SEND_ADMISSION_RATE', 'WSG_SEND_ADMISSION_BURST'];
    let saved;
    beforeEach(() => {
        saved = {};
        for (const k of ADMISSION_KEYS) saved[k] = process.env[k];
    });
    afterEach(() => {
        for (const k of ADMISSION_KEYS) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
    });

    function makeRouter() {
        const router = createTrackedRouter(makeNodeManager(), makeRedis(), makeRedis(), new SilentLogger());
        const sentErrors = [];
        jest.spyOn(router, 'sendError').mockImplementation((clientId, code, message, details) => {
            sentErrors.push({ clientId, code, message, details });
        });
        return { router, sentErrors };
    }

    test('lossless chat send over capacity → SEND_REJECTED_OVERLOAD with retryAfterMs + frameClass, returns null', async () => {
        // burst=1 → the FIRST chat|send drains the bucket; the SECOND is rejected.
        process.env.WSG_SEND_ADMISSION = 'true';
        process.env.WSG_SEND_ADMISSION_RATE = '1';
        process.env.WSG_SEND_ADMISSION_BURST = '1';
        const { router, sentErrors } = makeRouter();

        const frame = JSON.stringify({ service: 'chat', action: 'send', channelId: 'room-adm' });

        const first = await router.validateAndRateLimit('c1', frame);
        expect(first).not.toBeNull(); // admitted (bucket had 1 token)

        const second = await router.validateAndRateLimit('c1', frame);
        expect(second).toBeNull(); // rejected — bucket empty

        const rejection = sentErrors.find((e) => e.code === 'SEND_REJECTED_OVERLOAD');
        expect(rejection).toBeDefined();
        expect(rejection.details).toEqual(expect.objectContaining({
            frameClass: 'chat',
            retryAfterMs: expect.any(Number),
        }));
        expect(rejection.details.retryAfterMs).toBeGreaterThan(0);
    });

    test('non-lossless frame (presence) is NEVER admission-checked, even with an empty bucket', async () => {
        process.env.WSG_SEND_ADMISSION = 'true';
        process.env.WSG_SEND_ADMISSION_RATE = '1';
        process.env.WSG_SEND_ADMISSION_BURST = '1';
        const { router, sentErrors } = makeRouter();

        // Drain the bucket with a lossless frame first.
        await router.validateAndRateLimit('c1', JSON.stringify({ service: 'chat', action: 'send', channelId: 'r' }));

        // presence|update is classifyAdmissionFrame → null: must pass untouched.
        const result = await router.validateAndRateLimit(
            'c1', JSON.stringify({ service: 'presence', action: 'update', channelId: 'r' }));

        expect(result).not.toBeNull();
        expect(sentErrors.find((e) => e.code === 'SEND_REJECTED_OVERLOAD'
            && e.details && e.details.frameClass === 'presence')).toBeUndefined();
    });

    test('flag OFF (default): lossless chat is admitted byte-identically, no SEND_REJECTED_OVERLOAD', async () => {
        delete process.env.WSG_SEND_ADMISSION;
        process.env.WSG_SEND_ADMISSION_BURST = '1';
        const { router, sentErrors } = makeRouter();
        const frame = JSON.stringify({ service: 'chat', action: 'send', channelId: 'room-off' });

        for (let i = 0; i < 5; i += 1) {
            const r = await router.validateAndRateLimit('c1', frame);
            expect(r).not.toBeNull();
        }
        expect(sentErrors.some((e) => e.code === 'SEND_REJECTED_OVERLOAD')).toBe(false);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// rate-limit-exceeded rejection shape (separate gate, ahead of admission)
// ────────────────────────────────────────────────────────────────────────────

describe('rate-limit-exceeded rejection', () => {
    function makeRouter() {
        const router = createTrackedRouter(makeNodeManager(), makeRedis(), makeRedis(), new SilentLogger());
        const sentErrors = [];
        jest.spyOn(router, 'sendError').mockImplementation((clientId, code, message, details) => {
            sentErrors.push({ clientId, code, message, details });
        });
        return { router, sentErrors };
    }

    test('rateLimiter denial → RATE_LIMIT_EXCEEDED frame + rate_limited channel-publish outcome, returns null', async () => {
        const { router, sentErrors } = makeRouter();
        // Force a per-client denial with a populated verdict so the message
        // string ("per-client: 9/8 msgs/sec") and the metric tick both exercise.
        jest.spyOn(router.rateLimiter, 'checkLimit').mockImplementation(async (_id, bucket) => (
            // Package 17: the pre-parse frame budget admits; the per-type bucket denies.
            bucket === 'frame' ? { allowed: true, current: 1, limit: 600 } : {
            allowed: false,
            deniedBy: 'client',
            current: 9,
            limit: 8,
        }));

        const before = channelPublishCount('rate_limited');
        const result = await router.validateAndRateLimit(
            'c1', JSON.stringify({ service: 'chat', action: 'send', channelId: 'room-rl' }));

        expect(result).toBeNull();
        const rl = sentErrors.find((e) => e.code === 'RATE_LIMIT_EXCEEDED');
        expect(rl).toBeDefined();
        expect(rl.message).toContain('per-client');
        expect(rl.message).toContain('9/8');
        expect(channelPublishCount('rate_limited')).toBe(before + 1);
    });

    test('per-user denial surfaces the per-user dimension in the rejection message', async () => {
        const { router, sentErrors } = makeRouter();
        // Register the client with a userContext so userId is threaded to checkLimit.
        registerClient(router, 'c2', { readyState: 1, send: jest.fn() }, {
            userContext: { userId: 'user-42' },
        });
        jest.spyOn(router.rateLimiter, 'checkLimit').mockImplementation(async (_id, bucket) => (
            // Package 17: the pre-parse frame budget admits; the per-type bucket denies.
            bucket === 'frame' ? { allowed: true, current: 1, limit: 600 } : {
            allowed: false,
            deniedBy: 'user',
            current: 100,
            limit: 60,
        }));

        const result = await router.validateAndRateLimit(
            'c2', JSON.stringify({ service: 'chat', action: 'send', channelId: 'room-rl2' }));

        expect(result).toBeNull();
        const rl = sentErrors.find((e) => e.code === 'RATE_LIMIT_EXCEEDED');
        expect(rl).toBeDefined();
        expect(rl.message).toContain('per-user');
    });
});
