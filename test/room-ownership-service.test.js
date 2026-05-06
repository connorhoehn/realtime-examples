// test/room-ownership-service.test.js
//
// Tests for RoomOwnershipService and NullRoomOwnershipService.
// Uses the raw-deps constructor path (mocked EventEmitter rebalanceManager +
// registry + router) so no cluster bootstrap is involved.

const EventEmitter = require('events');
const {
    RoomOwnershipService,
    NullRoomOwnershipService,
    _resetForTests,
} = require('../src/services/room-ownership-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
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

function makeService(overrides = {}) {
    const deps = makeRawDeps(overrides);
    const svc = new RoomOwnershipService({ ...deps, logger: new NoopLogger() });
    return { svc, ...deps };
}

afterEach(() => _resetForTests());

// ─── NullRoomOwnershipService ─────────────────────────────────────────────────

describe('NullRoomOwnershipService', () => {
    let svc;
    beforeEach(() => { svc = new NullRoomOwnershipService({ logger: new NoopLogger() }); });

    test('isEnabled() returns false', () => {
        expect(svc.isEnabled()).toBe(false);
    });

    test('claim() returns null', async () => {
        expect(await svc.claim('room-1')).toBeNull();
    });

    test('release() is a no-op (no throw)', async () => {
        await expect(svc.release('room-1')).resolves.toBeUndefined();
    });

    test('getOwner() returns null', () => {
        expect(svc.getOwner('room-1')).toBeNull();
    });

    test('getStats() returns zero counters', () => {
        expect(svc.getStats()).toEqual({ ownedRoomCount: 0, knownRoomCount: 0 });
    });

    test('presenceRegistry is null', () => {
        expect(svc.presenceRegistry).toBeNull();
    });

    test('getPeerMessaging() returns null', () => {
        expect(svc.getPeerMessaging()).toBeNull();
    });
});

// ─── RoomOwnershipService — disabled path ─────────────────────────────────────

describe('RoomOwnershipService — disabled (no deps)', () => {
    test('isEnabled() is false without rebalanceManager/router/registry', () => {
        const svc = new RoomOwnershipService({ logger: new NoopLogger() });
        expect(svc.isEnabled()).toBe(false);
    });

    test('claim() returns null when disabled', async () => {
        const svc = new RoomOwnershipService({ logger: new NoopLogger() });
        expect(await svc.claim('room-x')).toBeNull();
    });

    test('getOwner() returns null when disabled', () => {
        const svc = new RoomOwnershipService({ logger: new NoopLogger() });
        expect(svc.getOwner('room-x')).toBeNull();
    });

    test('getStats() returns zeros when disabled', () => {
        const svc = new RoomOwnershipService({ logger: new NoopLogger() });
        expect(svc.getStats()).toEqual({ ownedRoomCount: 0, knownRoomCount: 0 });
    });
});

// ─── RoomOwnershipService — enabled (raw deps) ────────────────────────────────

describe('RoomOwnershipService — enabled', () => {
    test('isEnabled() is true with raw deps', () => {
        const { svc } = makeService();
        expect(svc.isEnabled()).toBe(true);
    });

    test('ownership:gained on rebalanceManager emits correct shape', (done) => {
        const { svc, rebalanceManager } = makeService();
        svc.once('ownership:gained', (out) => {
            expect(out.roomId).toBe('room-1');
            expect(out.ownerId).toBe('node-2');
            expect(out.previousOwnerId).toBe('node-0');
            expect(out.isLocal).toBe(true);
            done();
        });
        rebalanceManager.emit('ownership:gained', {
            resourceId: 'room-1',
            newOwnerId: 'node-2',
            previousOwnerId: 'node-0',
        });
    });

    test('ownership:lost on rebalanceManager emits correct shape', (done) => {
        const { svc, rebalanceManager } = makeService();
        svc.once('ownership:lost', (out) => {
            expect(out.roomId).toBe('room-1');
            expect(out.ownerId).toBe('node-2');
            expect(out.isLocal).toBe(false);
            done();
        });
        rebalanceManager.emit('ownership:lost', {
            resourceId: 'room-1',
            newOwnerId: 'node-2',
        });
    });

    test('ownership:gained with missing resourceId does not emit', () => {
        const { svc, rebalanceManager } = makeService();
        const spy = jest.fn();
        svc.on('ownership:gained', spy);
        rebalanceManager.emit('ownership:gained', {});
        expect(spy).not.toHaveBeenCalled();
    });
});

// ─── claim / release ──────────────────────────────────────────────────────────

describe('RoomOwnershipService — claim / release', () => {
    test('claim() delegates to router.claim and primes lastKnownOwnerMap', async () => {
        const { svc, router } = makeService();
        const result = await svc.claim('room-42');
        expect(router.claim).toHaveBeenCalledWith('room-42', { metadata: { resourceType: 'room' } });
        expect(svc.lastKnownOwnerMap.get('room-42')).toBe('node-1');
        expect(svc.ownedRooms.has('room-42')).toBe(true);
        expect(result).toBe('r-1');
    });

    test('claim() with no roomId throws', async () => {
        const { svc } = makeService();
        await expect(svc.claim('')).rejects.toThrow(/requires a roomId/);
    });

    test('release() delegates to router.release and removes from ownedRooms', async () => {
        const { svc, router } = makeService();
        await svc.claim('room-5');
        await svc.release('room-5');
        expect(router.release).toHaveBeenCalledWith('room-5');
        expect(svc.ownedRooms.has('room-5')).toBe(false);
    });

    test('release() with no roomId is a no-op', async () => {
        const { svc } = makeService();
        await expect(svc.release('')).resolves.toBeUndefined();
    });
});

// ─── getOwner ─────────────────────────────────────────────────────────────────

describe('RoomOwnershipService — getOwner', () => {
    test('returns registry entity when available', () => {
        const { svc, registry } = makeService();
        registry.getEntity.mockReturnValue({ ownerNodeId: 'node-3', entityId: 'room-9' });
        const result = svc.getOwner('room-9');
        expect(result).toEqual({ ownerId: 'node-3', isLocal: false });
    });

    test('falls back to lastKnownOwnerMap when registry returns null', async () => {
        const { svc } = makeService();
        await svc.claim('room-7');
        const result = svc.getOwner('room-7');
        expect(result).toEqual({ ownerId: 'node-1', isLocal: true });
    });

    test('returns null when no registry entry and no cache', () => {
        const { svc } = makeService();
        expect(svc.getOwner('room-unknown')).toBeNull();
    });
});

// ─── getStats ─────────────────────────────────────────────────────────────────

describe('RoomOwnershipService — getStats', () => {
    test('reflects ownedRooms and lastKnownOwnerMap after claim', async () => {
        const { svc } = makeService();
        await svc.claim('room-a');
        await svc.claim('room-b');
        const stats = svc.getStats();
        expect(stats.ownedRoomCount).toBe(2);
        expect(stats.knownRoomCount).toBe(2);
    });

    test('ownedRoomCount decrements after release', async () => {
        const { svc } = makeService();
        await svc.claim('room-a');
        await svc.release('room-a');
        expect(svc.getStats().ownedRoomCount).toBe(0);
    });
});

// ─── registry events update lastKnownOwnerMap ────────────────────────────────

describe('RoomOwnershipService — registry event cache updates', () => {
    test('entity:created updates lastKnownOwnerMap', () => {
        const { svc, registry } = makeService();
        registry.emit('entity:created', { entityId: 'room-z', ownerNodeId: 'node-9' });
        expect(svc.lastKnownOwnerMap.get('room-z')).toBe('node-9');
    });

    test('entity:deleted removes from lastKnownOwnerMap and ownedRooms', async () => {
        const { svc, registry } = makeService();
        await svc.claim('room-d');
        registry.emit('entity:deleted', { entityId: 'room-d' });
        expect(svc.lastKnownOwnerMap.has('room-d')).toBe(false);
        expect(svc.ownedRooms.has('room-d')).toBe(false);
    });
});

// ─── detach ───────────────────────────────────────────────────────────────────

describe('RoomOwnershipService — detach', () => {
    test('detach() removes rebalanceManager listeners', () => {
        const { svc, rebalanceManager } = makeService();
        expect(rebalanceManager.listenerCount('ownership:gained')).toBe(1);
        svc.detach();
        expect(rebalanceManager.listenerCount('ownership:gained')).toBe(0);
        expect(rebalanceManager.listenerCount('ownership:lost')).toBe(0);
    });

    test('detach() is idempotent', () => {
        const { svc } = makeService();
        expect(() => { svc.detach(); svc.detach(); }).not.toThrow();
    });
});
