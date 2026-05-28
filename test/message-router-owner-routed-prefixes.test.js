// test/message-router-owner-routed-prefixes.test.js
//
// PR-W1.4 (2026-05-25): per-channel-class owner-routing predicate.
//
// Replaces the global WSG_ENABLE_OWNERSHIP_ROUTING gate with a prefix
// lookup. chat:* / doc:* / call:* take the owner-aware path even at N=1
// (every isLocal resolves to self, but svc.getOwner is still called).
// presence:* / cursor:* / reactions:* take the Redis fan-out path
// regardless of the global flag.

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
    return {
        nodeId: 'node-self',
        channelToClients: new Map(),
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue(['node-self']),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(1);
    return ee;
}

function makeRouter(opts = {}) {
    const nodeManager = opts.nodeManager || makeNodeManager();
    const pub = opts.pub !== undefined ? opts.pub : makeRedis();
    const sub = opts.sub !== undefined ? opts.sub : makeRedis();
    const logger = new NoopLogger();
    const router = new MessageRouter(nodeManager, pub, sub, logger);
    return { router, nodeManager, pub, sub };
}

const PRIOR_FLAG = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
afterEach(() => {
    if (PRIOR_FLAG === undefined) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
    else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = PRIOR_FLAG;
    jest.clearAllMocks();
});

// ─── predicate surface ───────────────────────────────────────────────────────

describe('OWNER_ROUTED_PREFIXES — exported list', () => {
    test('contains exactly chat:, doc:, call:', () => {
        expect(MessageRouter.OWNER_ROUTED_PREFIXES).toEqual(['chat:', 'doc:', 'call:']);
    });

    test('is a frozen-ish readonly list (typed at compile time; checked at runtime via copy)', () => {
        // We didn't `Object.freeze`, but the array is exported by reference;
        // tests shouldn't mutate it. Just assert shape here.
        expect(Array.isArray(MessageRouter.OWNER_ROUTED_PREFIXES)).toBe(true);
        expect(MessageRouter.OWNER_ROUTED_PREFIXES).toHaveLength(3);
    });
});

describe('isOwnerRoutedChannel(channel)', () => {
    const f = MessageRouter.isOwnerRoutedChannel;

    test('returns true for chat:* / doc:* / call:* channels', () => {
        expect(f('chat:abc')).toBe(true);
        expect(f('doc:my-doc')).toBe(true);
        expect(f('call:session-1')).toBe(true);
    });

    test('returns false for presence:* / cursor:* / reactions:* channels', () => {
        expect(f('presence:lobby')).toBe(false);
        expect(f('cursor:room-7')).toBe(false);
        expect(f('reactions:room-7')).toBe(false);
    });

    test('returns false for unrelated/empty channel names', () => {
        expect(f('room:42')).toBe(false);
        expect(f('arbitrary')).toBe(false);
        expect(f('')).toBe(false);
        expect(f(undefined)).toBe(false);
        expect(f(null)).toBe(false);
    });

    test('matches by prefix only (substring match does NOT count)', () => {
        // A channel whose name contains "chat:" mid-string shouldn't qualify.
        expect(f('legacy/chat:thing')).toBe(false);
        expect(f('xchat:abc')).toBe(false);
    });
});

// ─── integration: routing decision in sendToChannel ──────────────────────────
//
// We can't easily run the real RoomOwnershipService here without standing up
// a cluster substrate. Instead we DI a fake service via attachRoomOwnership
// and observe whether getOwner() / getPeerMessaging() are called per the
// channel's prefix class.

describe('sendToChannel — chat:/doc:/call: invoke svc.getOwner; presence:/cursor:/reactions: do NOT', () => {
    function makeOwnershipSvc() {
        const isEnabled = jest.fn().mockReturnValue(true);
        const getOwner = jest.fn().mockReturnValue({ isLocal: true, ownerId: 'node-self' });
        const getPeerMessaging = jest.fn().mockReturnValue(null);
        return { isEnabled, getOwner, getPeerMessaging };
    }

    test('chat:abc → svc.getOwner("chat:abc") is called (owner-routed)', async () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('chat:abc', { type: 'msg' });

        expect(svc.isEnabled).toHaveBeenCalled();
        expect(svc.getOwner).toHaveBeenCalledWith('chat:abc');
    });

    test('doc:my-doc → svc.getOwner("doc:my-doc") is called (owner-routed)', async () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('doc:my-doc', { type: 'op' });

        expect(svc.getOwner).toHaveBeenCalledWith('doc:my-doc');
    });

    test('call:session-1 → svc.getOwner("call:session-1") is called (owner-routed)', async () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('call:session-1', { type: 'invite' });

        expect(svc.getOwner).toHaveBeenCalledWith('call:session-1');
    });

    test('presence:lobby → svc.getOwner is NOT called (Redis path)', async () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('presence:lobby', { type: 'heartbeat' });

        expect(svc.getOwner).not.toHaveBeenCalled();
    });

    test('cursor:room-7 → svc.getOwner is NOT called (Redis path)', async () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('cursor:room-7', { type: 'pos' });

        expect(svc.getOwner).not.toHaveBeenCalled();
    });

    test('reactions:room-7 → svc.getOwner is NOT called (Redis path)', async () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('reactions:room-7', { type: 'add' });

        expect(svc.getOwner).not.toHaveBeenCalled();
    });

    test('explicit opt-out (WSG_ENABLE_OWNERSHIP_ROUTING=false) skips svc.getOwner for chat: too', async () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('chat:abc', { type: 'msg' });

        // The global flag takes precedence; even owner-routed prefixes
        // skip the owner path when the operator opts out entirely.
        expect(svc.getOwner).not.toHaveBeenCalled();
    });

    test('default-ON (unset flag) still owner-routes chat: by prefix', async () => {
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('chat:abc', { type: 'msg' });

        expect(svc.getOwner).toHaveBeenCalledWith('chat:abc');
    });

    test('default-ON (unset flag) does NOT owner-route presence:', async () => {
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        const { router } = makeRouter({ pub: null, sub: null });
        const svc = makeOwnershipSvc();
        router.attachRoomOwnership(svc);

        await router.sendToChannel('presence:lobby', { type: 'heartbeat' });

        expect(svc.getOwner).not.toHaveBeenCalled();
    });
});
