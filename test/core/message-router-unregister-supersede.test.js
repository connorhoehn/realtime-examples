// test/core/message-router-unregister-supersede.test.js
//
// A client that reconnects with a session token RESTORES ITS CLIENTID. That
// makes `unregisterLocalClient` — which awaits a per-channel unsubscribe for
// every channel the old socket was on — a window in which a NEW socket can
// register under the same key.
//
// Deleting by key at the end of that window evicted the LIVE connection. The
// symptom was not a crash: the client stayed connected and authenticated while
// the router had no record of it, so every subscribe answered "Attempted to
// subscribe unknown client" (65 of them in one local session) and document
// presence could not resolve the connection to a person — the same human
// appeared in a document twice, once by name and once as an anonymous
// "Someone" keyed on the raw clientId.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(1);
    return ee;
}

function makeRouter() {
    const channelToClients = new Map();
    const nodeManager = {
        nodeId: 'node-supersede',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn((ch) => new Set(channelToClients.get(ch) || [])),
        getNodesForChannel: jest.fn().mockResolvedValue([]),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
        removeUserClient: jest.fn().mockResolvedValue(undefined),
    };
    const router = new MessageRouter(nodeManager, makeRedis(), makeRedis(), new NoopLogger());
    router.attachRoomOwnership({ isEnabled: () => true, ensureLocalDocumentOwner: async () => {} });
    return router;
}

const ws = () => ({ readyState: 1, send: jest.fn() });

describe('MessageRouter.unregisterLocalClient — reconnect supersede', () => {
    const CID = 'client-restored';

    it('keeps the live client when a reconnect restored the same clientId mid-teardown', async () => {
        const router = makeRouter();
        const oldWs = ws();
        router.registerLocalClient(CID, oldWs, { userContext: { userId: 'dev-hank' } });
        await router.subscribeToChannel(CID, 'general');

        // Start the teardown, then let the reconnect land while the awaited
        // unsubscribes are still in flight.
        const teardown = router.unregisterLocalClient(CID);
        const newWs = ws();
        router.registerLocalClient(CID, newWs, { userContext: { userId: 'dev-hank' } });
        await teardown;

        const live = router.localClients.get(CID);
        expect(live).toBeDefined();
        expect(live.ws).toBe(newWs);
    });

    // The whole point: the restored client can still subscribe. Before the
    // fix this returned false and logged "Attempted to subscribe unknown
    // client" for the rest of the session.
    it('leaves the restored client able to subscribe', async () => {
        const router = makeRouter();
        router.registerLocalClient(CID, ws(), { userContext: { userId: 'dev-hank' } });
        await router.subscribeToChannel(CID, 'general');

        const teardown = router.unregisterLocalClient(CID);
        router.registerLocalClient(CID, ws(), { userContext: { userId: 'dev-hank' } });
        await teardown;

        await expect(router.subscribeToChannel(CID, 'doc:d1')).resolves.toBe(true);
    });

    // ...and its identity survives, which is what presence reads to decide
    // whether a connection belongs to a person or is an anonymous "Someone".
    it('leaves the restored client resolvable to a user', async () => {
        const router = makeRouter();
        router.registerLocalClient(CID, ws(), { userContext: { userId: 'dev-hank' } });
        // A channel subscription is what gives the teardown something to
        // await — without one it runs to completion before the reconnect and
        // the test passes whether or not the fix is present.
        await router.subscribeToChannel(CID, 'general');
        const teardown = router.unregisterLocalClient(CID);
        router.registerLocalClient(CID, ws(), { userContext: { userId: 'dev-hank' } });
        await teardown;

        expect(router.localClients.get(CID)?.metadata?.userContext?.userId).toBe('dev-hank');
    });

    // The window the caller's own takeover guard cannot cover: it is
    // evaluated once at close, and the teardown then awaits service disconnect
    // handlers. A reconnect landing inside that window means the entry already
    // belongs to a live socket by the time anything is destroyed. Passing the
    // closing socket is what lets the teardown notice.
    it('refuses to tear down a clientId that a newer socket already owns', async () => {
        const router = makeRouter();
        const oldWs = ws();
        router.registerLocalClient(CID, oldWs, { userContext: { userId: 'dev-hank' } });
        await router.subscribeToChannel(CID, 'general');

        // The reconnect has ALREADY taken over before teardown begins — which
        // is the real ordering, because the caller awaits service handlers
        // first.
        const newWs = ws();
        router.registerLocalClient(CID, newWs, { userContext: { userId: 'dev-hank' } });

        await router.unregisterLocalClient(CID, oldWs);

        expect(router.localClients.get(CID)?.ws).toBe(newWs);
        await expect(router.subscribeToChannel(CID, 'doc:d1')).resolves.toBe(true);
    });

    it('still tears down when the closing socket is the one that owns it', async () => {
        const router = makeRouter();
        const onlyWs = ws();
        router.registerLocalClient(CID, onlyWs, { userContext: { userId: 'dev-hank' } });
        await router.subscribeToChannel(CID, 'general');
        await router.unregisterLocalClient(CID, onlyWs);
        expect(router.localClients.has(CID)).toBe(false);
    });

    // The ordinary path must still clean up completely.
    it('still unregisters a client that was NOT superseded', async () => {
        const router = makeRouter();
        router.registerLocalClient(CID, ws(), { userContext: { userId: 'dev-hank' } });
        await router.subscribeToChannel(CID, 'general');
        await router.unregisterLocalClient(CID);

        expect(router.localClients.has(CID)).toBe(false);
        expect(await router.subscribeToChannel(CID, 'general')).toBe(false);
    });
});
