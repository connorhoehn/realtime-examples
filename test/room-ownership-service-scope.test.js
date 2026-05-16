// test/room-ownership-service-scope.test.js
//
// Covers the ClusterScope path (_useScope=true) for RoomOwnershipService.
// The companion suite only exercises the raw-deps path (rebalanceManager +
// registry + router). When scope is supplied the service routes all
// claim/release/getOwner/getEntity/isLocal calls through the scope object
// and subscribes ownership + registry events via scope.on().

const EventEmitter = require('events');
const {
    RoomOwnershipService,
    _resetForTests,
} = require('../src/services/room-ownership-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeScope(overrides = {}) {
    const ee = new EventEmitter();
    return Object.assign(ee, {
        claim: jest.fn().mockResolvedValue({ resourceId: 'room-1' }),
        release: jest.fn().mockResolvedValue(),
        getEntity: jest.fn().mockReturnValue(null),
        isLocal: jest.fn().mockReturnValue(false),
        ...overrides,
    });
}

function makeService(scopeOverrides = {}, serviceOverrides = {}) {
    const scope = makeScope(scopeOverrides);
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const svc = new RoomOwnershipService({
        scope,
        nodeId: 'node-local',
        logger,
        ...serviceOverrides,
    });
    return { svc, scope, logger };
}

afterEach(() => _resetForTests());

// ─── construction ─────────────────────────────────────────────────────────────

describe('RoomOwnershipService — scope path construction', () => {
    test('isEnabled() returns true and _useScope is true when scope is provided', () => {
        const { svc } = makeService();
        expect(svc.isEnabled()).toBe(true);
        expect(svc._useScope).toBe(true);
    });

    test('scope.on() is called for all 6 event subscriptions during construction', () => {
        const scope = makeScope();
        const onSpy = jest.spyOn(scope, 'on');
        new RoomOwnershipService({ scope, nodeId: 'n1', logger: new NoopLogger() });
        const events = onSpy.mock.calls.map((c) => c[0]);
        expect(events).toContain('ownership:gained');
        expect(events).toContain('ownership:lost');
        expect(events).toContain('entity:created');
        expect(events).toContain('entity:transferred');
        expect(events).toContain('entity:updated');
        expect(events).toContain('entity:deleted');
    });
});

// ─── event wiring ─────────────────────────────────────────────────────────────

describe('RoomOwnershipService — scope ownership events', () => {
    test('scope ownership:gained updates lastKnownOwnerMap and emits public event', () => {
        const { svc, scope } = makeService();
        const gained = jest.fn();
        svc.on('ownership:gained', gained);
        scope.emit('ownership:gained', { resourceId: 'room-1', newOwnerId: 'node-local', previousOwnerId: null });
        expect(gained).toHaveBeenCalledWith(expect.objectContaining({ roomId: 'room-1', isLocal: true }));
        expect(svc.lastKnownOwnerMap.get('room-1')).toBe('node-local');
    });

    test('scope ownership:lost falls back to lastKnownOwnerMap when newOwnerId is absent', () => {
        const { svc, scope } = makeService();
        svc.lastKnownOwnerMap.set('room-5', 'node-remote');
        const lost = jest.fn();
        svc.on('ownership:lost', lost);
        scope.emit('ownership:lost', { resourceId: 'room-5' }); // no newOwnerId
        expect(lost).toHaveBeenCalledWith(expect.objectContaining({ roomId: 'room-5', ownerId: 'node-remote' }));
    });

    test('scope.on() error for ownership events is caught and logs warn', () => {
        const scope = new EventEmitter();
        let callCount = 0;
        scope.on = jest.fn((event) => {
            if (event === 'ownership:gained') {
                callCount++;
                throw new Error('scope not ready');
            }
        });
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        expect(() => new RoomOwnershipService({ scope, nodeId: 'n1', logger })).not.toThrow();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Failed to subscribe to scope ownership events'),
            expect.any(Object),
        );
    });

    test('scope.on() error for registry events is caught and logs warn', () => {
        const scope = new EventEmitter();
        let ownershipDone = false;
        scope.on = jest.fn((event) => {
            if (!ownershipDone && (event === 'ownership:gained' || event === 'ownership:lost')) {
                ownershipDone = event === 'ownership:lost';
                return;
            }
            if (event === 'entity:created') throw new Error('registry blocked');
        });
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        expect(() => new RoomOwnershipService({ scope, nodeId: 'n1', logger })).not.toThrow();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Failed to subscribe to scope registry events'),
            expect.any(Object),
        );
    });
});

// ─── claim / release via scope ────────────────────────────────────────────────

describe('RoomOwnershipService — scope claim/release', () => {
    test('claim() calls scope.claim() and primes lastKnownOwnerMap', async () => {
        const { svc, scope } = makeService({
            claim: jest.fn().mockResolvedValue({ resourceId: 'room-42' }),
        });
        const result = await svc.claim('room-42');
        expect(scope.claim).toHaveBeenCalledWith('room-42', expect.objectContaining({ metadata: { resourceType: 'room' } }));
        expect(result).toBe('room-42');
        expect(svc.lastKnownOwnerMap.get('room-42')).toBe('node-local');
        expect(svc.ownedRooms.has('room-42')).toBe(true);
    });

    test('release() calls scope.release() and removes from ownedRooms', async () => {
        const { svc, scope } = makeService();
        svc.ownedRooms.add('room-1');
        await svc.release('room-1');
        expect(scope.release).toHaveBeenCalledWith('room-1');
        expect(svc.ownedRooms.has('room-1')).toBe(false);
    });
});

// ─── getOwner via scope ───────────────────────────────────────────────────────

describe('RoomOwnershipService — scope getOwner', () => {
    test('returns ownerId from scope.getEntity() when entity exists', () => {
        const { svc } = makeService({
            getEntity: jest.fn().mockReturnValue({ ownerNodeId: 'node-remote' }),
        });
        const result = svc.getOwner('room-1');
        expect(result).toEqual({ ownerId: 'node-remote', isLocal: false });
    });

    test('falls back to scope.isLocal() when registry and cache both miss', () => {
        const { svc } = makeService({
            getEntity: jest.fn().mockReturnValue(null),
            isLocal: jest.fn().mockReturnValue(true),
        });
        const result = svc.getOwner('room-x');
        expect(result).toEqual({ ownerId: 'node-local', isLocal: true });
    });

    test('returns null when scope.getEntity(), cache, and scope.isLocal() all miss', () => {
        const { svc } = makeService({
            getEntity: jest.fn().mockReturnValue(null),
            isLocal: jest.fn().mockReturnValue(false),
        });
        expect(svc.getOwner('no-such-room')).toBeNull();
    });
});

// ─── detach via scope ─────────────────────────────────────────────────────────

describe('RoomOwnershipService — scope detach', () => {
    test('detach() calls scope.off() for all 6 subscriptions', () => {
        const { svc, scope } = makeService();
        const offSpy = jest.spyOn(scope, 'off');
        svc.detach();
        const events = offSpy.mock.calls.map((c) => c[0]);
        expect(events).toContain('ownership:gained');
        expect(events).toContain('ownership:lost');
        expect(events).toContain('entity:created');
        expect(events).toContain('entity:transferred');
        expect(events).toContain('entity:updated');
        expect(events).toContain('entity:deleted');
        expect(svc._listenersAttached).toBe(false);
    });
});

// ─── getPeerMessaging ─────────────────────────────────────────────────────────

describe('RoomOwnershipService — getPeerMessaging', () => {
    test('returns the injected peerMessaging instance', () => {
        const pm = { send: jest.fn() };
        const { svc } = makeService({}, { peerMessaging: pm });
        expect(svc.getPeerMessaging()).toBe(pm);
    });
});
