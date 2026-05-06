// test/ownership-cleanup-coordinator.test.js
//
// Tests for OwnershipCleanupCoordinator: registration guards, start/stop
// event wiring, ownership:lost/gained dispatch, error isolation, and the
// missing-roomId guard. Uses Node's EventEmitter as the mock ownership service.

const EventEmitter = require('events');
const {
    OwnershipCleanupCoordinator,
    _resetSingletonForTests,
} = require('../src/services/ownership-cleanup-coordinator');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeCoord(ownershipService) {
    return new OwnershipCleanupCoordinator({
        ownershipService: ownershipService || new EventEmitter(),
        logger: new NoopLogger(),
    });
}

// ─── constructor ──────────────────────────────────────────────────────────────

describe('OwnershipCleanupCoordinator — constructor', () => {
    test('throws when ownershipService is omitted', () => {
        expect(() => new OwnershipCleanupCoordinator({})).toThrow(/ownershipService is required/);
    });

    test('constructs successfully with a valid ownershipService', () => {
        expect(() => makeCoord()).not.toThrow();
    });
});

// ─── registerCleanupHandler ───────────────────────────────────────────────────

describe('OwnershipCleanupCoordinator — registerCleanupHandler', () => {
    test('throws for empty resourceType', () => {
        const coord = makeCoord();
        expect(() => coord.registerCleanupHandler('', {})).toThrow(/non-empty string/);
    });

    test('throws for crdt-editor', () => {
        const coord = makeCoord();
        expect(() => coord.registerCleanupHandler('crdt-editor', {})).toThrow(/intentionally excluded/);
    });

    test('throws when handlers is not an object', () => {
        const coord = makeCoord();
        expect(() => coord.registerCleanupHandler('chat', null)).toThrow(/handlers must be an object/);
    });

    test('registers a valid handler and reflects it in getRegisteredTypes', () => {
        const coord = makeCoord();
        coord.registerCleanupHandler('chat', { onLost: jest.fn() });
        expect(coord.getRegisteredTypes()).toContain('chat');
    });

    test('non-function onLost/onGained are stored as null (not called on dispatch)', async () => {
        const coord = makeCoord(new EventEmitter());
        coord.registerCleanupHandler('presence', { onLost: 'not-a-function' });
        coord.start();
        // Should not throw when dispatching
        coord.ownershipService.emit('ownership:lost', { roomId: 'r1' });
        await new Promise((r) => setTimeout(r, 20));
    });
});

// ─── start / stop ─────────────────────────────────────────────────────────────

describe('OwnershipCleanupCoordinator — start/stop', () => {
    test('start() wires ownership:lost and ownership:gained listeners', () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        coord.start();
        expect(svc.listenerCount('ownership:lost')).toBe(1);
        expect(svc.listenerCount('ownership:gained')).toBe(1);
    });

    test('start() is idempotent — second call does not add duplicate listeners', () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        coord.start();
        coord.start();
        expect(svc.listenerCount('ownership:lost')).toBe(1);
    });

    test('start() is a no-op when ownershipService has no .on()', () => {
        const stubSvc = {}; // no .on()
        const coord = makeCoord(stubSvc);
        expect(() => coord.start()).not.toThrow();
        expect(coord._started).toBe(false);
    });

    test('stop() removes listeners and marks as not started', () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        coord.start();
        coord.stop();
        expect(svc.listenerCount('ownership:lost')).toBe(0);
        expect(svc.listenerCount('ownership:gained')).toBe(0);
        expect(coord._started).toBe(false);
    });

    test('stop() is a no-op when not started', () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        expect(() => coord.stop()).not.toThrow();
    });
});

// ─── dispatch ─────────────────────────────────────────────────────────────────

describe('OwnershipCleanupCoordinator — dispatch', () => {
    afterEach(() => _resetSingletonForTests());

    test('ownership:lost triggers onLost for all registered handlers', async () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        const chatLost = jest.fn().mockResolvedValue();
        const presenceLost = jest.fn().mockResolvedValue();
        coord.registerCleanupHandler('chat', { onLost: chatLost });
        coord.registerCleanupHandler('presence', { onLost: presenceLost });
        coord.start();

        svc.emit('ownership:lost', { roomId: 'room-1' });
        await new Promise((r) => setTimeout(r, 20));

        expect(chatLost).toHaveBeenCalledWith('room-1', { roomId: 'room-1' });
        expect(presenceLost).toHaveBeenCalledWith('room-1', { roomId: 'room-1' });
    });

    test('ownership:gained triggers onGained for all registered handlers', async () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        const onGained = jest.fn().mockResolvedValue();
        coord.registerCleanupHandler('reactions', { onGained });
        coord.start();

        svc.emit('ownership:gained', { roomId: 'room-2' });
        await new Promise((r) => setTimeout(r, 20));

        expect(onGained).toHaveBeenCalledWith('room-2', { roomId: 'room-2' });
    });

    test('accepts resourceId as fallback when roomId is absent', async () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        const fn = jest.fn().mockResolvedValue();
        coord.registerCleanupHandler('cursors', { onLost: fn });
        coord.start();

        svc.emit('ownership:lost', { resourceId: 'r-alt' });
        await new Promise((r) => setTimeout(r, 20));

        expect(fn).toHaveBeenCalledWith('r-alt', expect.objectContaining({ resourceId: 'r-alt' }));
    });

    test('error in one handler does not prevent others from running', async () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        const throwing = jest.fn().mockRejectedValue(new Error('boom'));
        const safe = jest.fn().mockResolvedValue();
        coord.registerCleanupHandler('chat', { onLost: throwing });
        coord.registerCleanupHandler('presence', { onLost: safe });
        coord.start();

        svc.emit('ownership:lost', { roomId: 'room-3' });
        await new Promise((r) => setTimeout(r, 20));

        expect(throwing).toHaveBeenCalled();
        expect(safe).toHaveBeenCalled();
    });

    test('missing roomId in payload skips dispatch (no handler calls)', async () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        const fn = jest.fn();
        coord.registerCleanupHandler('chat', { onLost: fn });
        coord.start();

        svc.emit('ownership:lost', { someOtherField: 'x' });
        await new Promise((r) => setTimeout(r, 20));

        expect(fn).not.toHaveBeenCalled();
    });

    test('handlers registered after start() still receive dispatched events', async () => {
        const svc = new EventEmitter();
        const coord = makeCoord(svc);
        coord.start();
        const fn = jest.fn().mockResolvedValue();
        coord.registerCleanupHandler('chat', { onLost: fn });

        svc.emit('ownership:lost', { roomId: 'room-4' });
        await new Promise((r) => setTimeout(r, 20));

        expect(fn).toHaveBeenCalled();
    });
});
