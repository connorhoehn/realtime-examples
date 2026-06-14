// test/room-ownership-service-edge.test.js
//
// Pins uncovered branches in room-ownership-service.ts:
//   - L256: logger.warn falsy branch — registry.on() throws, logger has no warn
//   - L348: router.isLocal() returns true in getOwner() else-if path
//   - L454-457: getRoomOwnershipService — bootstrapGatewayCluster throws → logger.error path
//   - L476-480: getRoomOwnershipService — cluster.scope() throws → logger.warn path
//   - L513: _resetForTests — singleton.detach() throws → catch swallowed

'use strict';

const EventEmitter = require('events');

// ---------------------------------------------------------------------------
// Part A — direct RoomOwnershipService constructor paths (no cluster mock needed)
// ---------------------------------------------------------------------------

const {
    RoomOwnershipService,
    _resetForTests,
} = require('../src/services/room-ownership-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MinimalLogger {
    // No warn/error — exercises the falsy `&&` branches on those methods
    debug() {} info() {}
}

function makeRawDeps(overrides = {}) {
    const rebalanceManager = new EventEmitter();
    const registry = Object.assign(new EventEmitter(), {
        getEntity: jest.fn().mockReturnValue(null),
    });
    const router = {
        nodeId: 'node-1',
        claim: jest.fn().mockResolvedValue({ resourceId: 'r-1' }),
        release: jest.fn().mockResolvedValue(),
        isLocal: jest.fn().mockReturnValue(false),
    };
    return { rebalanceManager, registry, router, nodeId: 'node-1', ...overrides };
}

afterEach(() => _resetForTests());

// ---------------------------------------------------------------------------
// L256: registry.on() throws — logger.warn falsy (false branch of &&)
// ---------------------------------------------------------------------------

describe('RoomOwnershipService — _attachListeners legacy path registry.on() throw (L256)', () => {
    test('no crash when logger has no warn and registry.on() throws', () => {
        const rebalanceManager = new EventEmitter();
        const throwingRegistry = {
            getEntity: jest.fn().mockReturnValue(null),
            on: jest.fn(() => { throw new Error('registry locked'); }),
        };
        const router = {
            nodeId: 'node-1',
            claim: jest.fn().mockResolvedValue({}),
            release: jest.fn().mockResolvedValue(),
            isLocal: jest.fn().mockReturnValue(false),
        };
        // MinimalLogger has no warn — covers the false branch of `this.logger.warn &&`
        expect(() => new RoomOwnershipService({
            rebalanceManager,
            registry: throwingRegistry,
            router,
            nodeId: 'node-1',
            logger: new MinimalLogger(),
        })).not.toThrow();
    });

    test('logger.warn called when logger has warn and registry.on() throws', () => {
        const rebalanceManager = new EventEmitter();
        const throwingRegistry = {
            getEntity: jest.fn().mockReturnValue(null),
            on: jest.fn(() => { throw new Error('registry locked'); }),
        };
        const router = {
            nodeId: 'node-1',
            claim: jest.fn().mockResolvedValue({}),
            release: jest.fn().mockResolvedValue(),
            isLocal: jest.fn().mockReturnValue(false),
        };
        const warnLogger = { debug() {}, info() {}, warn: jest.fn(), error() {} };
        new RoomOwnershipService({
            rebalanceManager,
            registry: throwingRegistry,
            router,
            nodeId: 'node-1',
            logger: warnLogger,
        });
        expect(warnLogger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Failed to subscribe'),
            expect.any(Object),
        );
    });
});

// ---------------------------------------------------------------------------
// L348: router.isLocal() returns true in getOwner() else-if path
// ---------------------------------------------------------------------------

describe('RoomOwnershipService — getOwner() router.isLocal() true path (L348)', () => {
    test('returns local ownership when router.isLocal returns true and no cached/entity owner', () => {
        const deps = makeRawDeps({
            router: {
                nodeId: 'node-1',
                claim: jest.fn().mockResolvedValue({}),
                release: jest.fn().mockResolvedValue(),
                isLocal: jest.fn().mockReturnValue(true), // <-- key: returns true
            },
        });
        const svc = new RoomOwnershipService({ ...deps, logger: new NoopLogger() });
        // No entity, no cached owner → falls through to router.isLocal check
        const result = svc.getOwner('room-xyz');
        expect(result).toEqual({ ownerId: 'node-1', isLocal: true });
    });
});

// ---------------------------------------------------------------------------
// Parts B/C/D — getRoomOwnershipService paths require mocking cluster-bootstrap
// These are isolated via jest.isolateModules to avoid cross-test singleton leakage
//
// NB (shape-2 race fix round 2, ca4315f3): only a redisClient-bearing caller may
// INITIATE the one-shot bootstrap; callers without `bootstrapOptions.redisClient`
// now short-circuit to waitForPrimedBootstrap() and never reach the bootstrap /
// scope code paths. So these tests pass `bootstrapOptions: { redisClient: {} }`
// to actually exercise the bootstrap-throws / scope-throws branches they assert.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// L454-457: bootstrapGatewayCluster throws → logger.error branch
// ---------------------------------------------------------------------------

describe('getRoomOwnershipService — bootstrapGatewayCluster throws (L454-457)', () => {
    test('falls back to NullRoomOwnershipService and calls logger.error when logger has error', async () => {
        let getRoomOwnershipService;
        jest.isolateModules(() => {
            jest.mock('../src/cluster/cluster-bootstrap', () => ({
                bootstrapGatewayCluster: jest.fn().mockRejectedValue(new Error('cluster init failed')),
            }));
            ({ getRoomOwnershipService } = require('../src/services/room-ownership-service'));
        });
        const logger = { debug() {}, info() {}, warn() {}, error: jest.fn() };
        const svc = await getRoomOwnershipService({ logger, bootstrapOptions: { redisClient: {} } });
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('bootstrapGatewayCluster failed'),
            expect.any(Object),
        );
        expect(svc.isEnabled()).toBe(false);
    });

    test('falls back silently when logger has no error method (false branch of logger.error &&)', async () => {
        let getRoomOwnershipService;
        jest.isolateModules(() => {
            jest.mock('../src/cluster/cluster-bootstrap', () => ({
                bootstrapGatewayCluster: jest.fn().mockRejectedValue(new Error('cluster init failed')),
            }));
            ({ getRoomOwnershipService } = require('../src/services/room-ownership-service'));
        });
        // MinimalLogger has no error — exercises false branch of `logger.error &&`
        const svc = await getRoomOwnershipService({ logger: new MinimalLogger(), bootstrapOptions: { redisClient: {} } });
        expect(svc.isEnabled()).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// L476-480: cluster.scope('rooms') throws → logger.warn branch
// ---------------------------------------------------------------------------

describe('getRoomOwnershipService — cluster.scope() throws (L476-480)', () => {
    function makeSuccessfulBootstrap(scopeFn) {
        const rebalanceManager = new EventEmitter();
        const registry = Object.assign(new EventEmitter(), { getEntity: jest.fn().mockReturnValue(null) });
        const router = {
            nodeId: 'node-1',
            claim: jest.fn().mockResolvedValue({}),
            release: jest.fn().mockResolvedValue(),
            isLocal: jest.fn().mockReturnValue(false),
        };
        return {
            bootstrapGatewayCluster: jest.fn().mockResolvedValue({
                cluster: { scope: scopeFn },
                rebalanceManager,
                registry,
                router,
                nodeId: 'node-1',
                peerMessaging: null,
                presenceRegistry: null,
                shutdown: async () => {},
            }),
        };
    }

    test('logger.warn called when scope() throws and logger has warn (true branch)', async () => {
        let getRoomOwnershipService;
        jest.isolateModules(() => {
            jest.mock('../src/cluster/cluster-bootstrap', () =>
                makeSuccessfulBootstrap(() => { throw new Error('scope not ready'); }),
            );
            ({ getRoomOwnershipService } = require('../src/services/room-ownership-service'));
        });
        const logger = { debug() {}, info() {}, warn: jest.fn(), error() {} };
        const svc = await getRoomOwnershipService({ logger, bootstrapOptions: { redisClient: {} } });
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('cluster.scope'),
            expect.any(Object),
        );
        expect(svc.isEnabled()).toBe(true); // falls back to raw deps
    });

    test('no crash when scope() throws and logger has no warn (false branch of logger.warn &&)', async () => {
        let getRoomOwnershipService;
        jest.isolateModules(() => {
            jest.mock('../src/cluster/cluster-bootstrap', () =>
                makeSuccessfulBootstrap(() => { throw new Error('scope not ready'); }),
            );
            ({ getRoomOwnershipService } = require('../src/services/room-ownership-service'));
        });
        // MinimalLogger has no warn
        await expect(getRoomOwnershipService({ logger: new MinimalLogger(), bootstrapOptions: { redisClient: {} } })).resolves.toBeDefined();
    });
});

// ---------------------------------------------------------------------------
// L513: _resetForTests — singleton.detach() throws → catch swallowed
// ---------------------------------------------------------------------------

describe('_resetForTests — detach() throws is swallowed (L513)', () => {
    test('no crash when singleton detach() throws', async () => {
        let getRoomOwnershipService, resetForTests;
        jest.isolateModules(() => {
            jest.mock('../src/cluster/cluster-bootstrap', () => ({
                bootstrapGatewayCluster: jest.fn().mockRejectedValue(new Error('no cluster')),
            }));
            ({ getRoomOwnershipService, _resetForTests: resetForTests } =
                require('../src/services/room-ownership-service'));
        });
        // Bootstrap fails → NullRoomOwnershipService, which has a noop detach()
        // Monkey-patch it to throw so the catch block fires
        const svc = await getRoomOwnershipService({ logger: new NoopLogger() });
        svc.detach = () => { throw new Error('detach failed'); };
        expect(() => resetForTests()).not.toThrow();
    });
});
