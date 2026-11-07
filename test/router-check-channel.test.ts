// test/router-check-channel.test.ts
//
// The gateway MessageRouter answers realtime-modules' `checkChannel`:
// `presence:*` is open to any authenticated socket, every other channel goes
// through the JWT channel claim / existing authority (checkChannelPermission).
// With it, RoomService and CRDTService stop logging "the router has no
// checkChannel" at construction.

import { EventEmitter } from 'events';
import { RoomService } from '../src/realtime-fanout/room/RoomService';
import { resetChannelTenantBindings } from '../src/middleware/authz-middleware';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const MessageRouter = require('../src/core/message-router');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
    CRDTService,
    MemorySnapshotStore,
    MemoryMetadataStore,
    MemoryHotCache,
} = require('@connorhoehn/realtime-modules/server');

/** How the library services ask (realtime-modules server-ws/channelAccess routerPermits, not exported). */
async function routerPermits(router: any, kind: string, clientId: string, channel: string, opts?: any): Promise<boolean> {
    if (!router || typeof router.checkChannel !== 'function') return true;
    try { return (await router.checkChannel(kind, clientId, channel, opts)) !== false; } catch { return false; }
}

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

function makeNodeManager() {
    return {
        nodeId: 'node-test',
        channelToClients: new Map(),
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue(['node-test']),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
    };
}

function makeRedis() {
    const ee: any = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(1);
    return ee;
}

function makeRouter(logger: any = quiet) {
    return new MessageRouter(makeNodeManager(), makeRedis(), makeRedis(), logger);
}

function connect(router: any, clientId: string, userContext: any): any[] {
    const sent: any[] = [];
    router.registerLocalClient(clientId, { readyState: 1, send: (d: string) => sent.push(JSON.parse(d)) }, { userContext });
    return sent;
}

const nonAdmin = { userId: 'u-nina', isAdmin: false, channels: ['doc:mine'], orgId: 'acme' };

describe('MessageRouter.checkChannel', () => {
    const savedSkip = process.env.SKIP_AUTH;
    beforeEach(() => {
        delete process.env.SKIP_AUTH;
        resetChannelTenantBindings();
    });
    afterAll(() => {
        if (savedSkip === undefined) delete process.env.SKIP_AUTH; else process.env.SKIP_AUTH = savedSkip;
    });

    test('presence stays reachable for a non-admin, read and write', async () => {
        const router = makeRouter();
        const sent = connect(router, 'c1', nonAdmin);
        expect(router.checkChannel('subscribe', 'c1', 'presence:lobby')).toBe(true);
        expect(router.checkChannel('publish', 'c1', 'presence:room:design')).toBe(true);
        // As the library services ask it.
        expect(await routerPermits(router, 'publish', 'c1', 'presence:lobby', { service: 'presence' })).toBe(true);
        expect(sent.filter((f) => f.type === 'error')).toHaveLength(0);
    });

    test('a document channel outside the claim is refused, with the denial frame', async () => {
        const router = makeRouter();
        const sent = connect(router, 'c1', nonAdmin);
        expect(router.checkChannel('subscribe', 'c1', 'doc:someone-elses', { service: 'crdt' })).toBe(false);
        expect(await routerPermits(router, 'publish', 'c1', 'doc:someone-elses', { service: 'crdt' })).toBe(false);
        const denials = sent.filter((f) => f.type === 'error' && f.code === 'AUTHZ_CHANNEL_DENIED');
        expect(denials).toHaveLength(2);
        expect(denials[0].details).toMatchObject({ kind: 'subscribe', channel: 'doc:someone-elses', service: 'crdt' });
    });

    test('silent refusals send nothing', () => {
        const router = makeRouter();
        const sent = connect(router, 'c1', nonAdmin);
        expect(router.checkChannel('subscribe', 'c1', 'doc:someone-elses', { silent: true })).toBe(false);
        expect(sent).toHaveLength(0);
    });

    test('a channel in the claim is admitted, and reactions/cursor wrappers are judged on the channel they wrap', () => {
        const router = makeRouter();
        connect(router, 'c1', nonAdmin);
        expect(router.checkChannel('publish', 'c1', 'doc:mine')).toBe(true);
        expect(router.checkChannel('publish', 'c1', 'reactions:doc:mine')).toBe(true);
        expect(router.checkChannel('subscribe', 'c1', 'cursor:doc:mine')).toBe(true);
        expect(router.checkChannel('subscribe', 'c1', 'cursor:doc:someone-elses', { silent: true })).toBe(false);
        expect(router.checkChannel('subscribe', 'c1', 'room:design', { silent: true })).toBe(false);
    });

    test('the org gate still applies: another org is refused even to an admin', () => {
        const router = makeRouter();
        connect(router, 'c1', { userId: 'u-adam', isAdmin: true, channels: [], orgId: 'acme' });
        expect(router.checkChannel('subscribe', 'c1', 'org:globex:activity', { silent: true })).toBe(false);
        expect(router.checkChannel('subscribe', 'c1', 'org:acme:activity')).toBe(true);
        expect(router.checkChannel('subscribe', 'c1', 'doc:anything')).toBe(true);
    });

    test('the socket\'s own activity feed is readable without a claim', () => {
        const router = makeRouter();
        connect(router, 'c1', nonAdmin);
        expect(router.checkChannel('subscribe', 'c1', 'org:acme:activity')).toBe(true);
    });

    test('a socket with no authenticated user, or an unknown client, is refused everything', () => {
        const router = makeRouter();
        connect(router, 'anon', null);
        expect(router.checkChannel('subscribe', 'anon', 'presence:lobby', { silent: true })).toBe(false);
        expect(router.checkChannel('subscribe', 'nobody', 'presence:lobby')).toBe(false);
        expect(router.hasChannelAuthorize()).toBe(true);
    });
});

describe('library services no longer warn about a router without checkChannel', () => {
    const NO_CHECK = /has no checkChannel/;
    const warnings = (logger: { warn: jest.Mock }) => logger.warn.mock.calls.map((c) => String(c[0]));

    test('RoomService', () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        new RoomService({ messageRouter: makeRouter(), logger } as any);
        expect(warnings(logger).filter((w) => NO_CHECK.test(w))).toEqual([]);
        // Control: the same construction over a router lacking it does warn.
        const bare = makeRouter();
        bare.checkChannel = undefined;
        const control = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        new RoomService({ messageRouter: bare, logger: control } as any);
        expect(warnings(control).some((w) => NO_CHECK.test(w))).toBe(true);
    });

    test('CRDTService', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const crdt = new CRDTService({
            insecureAllowAll: true,
            messageRouter: makeRouter(),
            snapshotStore: new MemorySnapshotStore(),
            metadataStore: new MemoryMetadataStore(),
            hotCache: new MemoryHotCache(),
            logger,
        });
        try {
            expect(warnings(logger).filter((w) => NO_CHECK.test(w))).toEqual([]);
        } finally {
            await crdt.shutdown();
        }
    });
});
