// test/ownership-cleanup-coordinator-rewire.test.js
//
// F21 — OwnershipCleanupCoordinator.start() was never called anywhere in
// src/, and separately, getOwnershipCleanupCoordinator()'s default
// (no-args) path assigned the return value of the ASYNC
// getRoomOwnershipService() directly as `ownershipService` without
// awaiting it. A Promise has no `.on()`, so `start()` always fell into the
// "ownership service does not expose .on(); start() is a no-op (feature
// flag likely disabled)" branch — misreporting the flag as off even when a
// real service was one microtask away.
//
// The fix hands out a synchronous EventEmitter placeholder immediately
// (so callers registering handlers at service-init time never block), and
// swaps in the REAL resolved service via `_rewireOwnershipService()` once
// the async factory settles — re-subscribing automatically if `start()`
// had already run against the placeholder.

'use strict';

const EventEmitter = require('events');

function silentLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function flushMicrotasks() {
    return new Promise((resolve) => setImmediate(resolve));
}

describe('getOwnershipCleanupCoordinator — default path awaits the async factory (F21)', () => {
    test('does not throw synchronously even though getRoomOwnershipService() is async', () => {
        let coordinator;
        jest.isolateModules(() => {
            jest.mock('../src/services/room-ownership-service', () => ({
                getRoomOwnershipService: jest.fn().mockResolvedValue(new EventEmitter()),
            }), { virtual: false });
            const { getOwnershipCleanupCoordinator } = require('../src/services/ownership-cleanup-coordinator');
            expect(() => {
                coordinator = getOwnershipCleanupCoordinator({ logger: silentLogger() });
            }).not.toThrow();
        });
        expect(coordinator).toBeDefined();
    });

    test('start() called immediately against the placeholder does NOT misreport "no-op" (placeholder has .on())', () => {
        let logger;
        jest.isolateModules(() => {
            jest.mock('../src/services/room-ownership-service', () => ({
                getRoomOwnershipService: jest.fn().mockResolvedValue(new EventEmitter()),
            }), { virtual: false });
            const { getOwnershipCleanupCoordinator } = require('../src/services/ownership-cleanup-coordinator');
            logger = silentLogger();
            const coordinator = getOwnershipCleanupCoordinator({ logger });
            coordinator.start();
        });
        // Before the fix, this always logged the "does not expose .on()"
        // no-op message. After the fix, the placeholder is a real
        // EventEmitter, so start() subscribes successfully.
        const noOpLog = logger.info.mock.calls.find(
            (call) => typeof call[0] === 'string' && call[0].includes('start() is a no-op'),
        );
        expect(noOpLog).toBeUndefined();
        const startedLog = logger.info.mock.calls.find(
            (call) => typeof call[0] === 'string' && call[0].includes('started'),
        );
        expect(startedLog).toBeDefined();
    });

    test('rewires from the placeholder to the REAL resolved service once the promise settles, re-subscribing', async () => {
        let coordinator;
        let realService;
        let dispatched;
        await jest.isolateModulesAsync(async () => {
            realService = new EventEmitter();
            jest.mock('../src/services/room-ownership-service', () => ({
                getRoomOwnershipService: jest.fn().mockResolvedValue(realService),
            }), { virtual: false });
            const { getOwnershipCleanupCoordinator } = require('../src/services/ownership-cleanup-coordinator');
            coordinator = getOwnershipCleanupCoordinator({ logger: silentLogger() });
            coordinator.registerCleanupHandler('chat', {
                onLost: async (roomId) => { dispatched = roomId; },
            });
            coordinator.start();

            // Placeholder is still active immediately after start() — an
            // event on the REAL service (not yet wired) must NOT reach the
            // handler.
            realService.emit('ownership:lost', { roomId: 'too-early' });
            await flushMicrotasks();
            expect(dispatched).toBeUndefined();

            // Let the getRoomOwnershipService() promise resolve and the
            // rewire's own .then() run.
            await flushMicrotasks();
            await flushMicrotasks();

            // Now the coordinator must be listening on the REAL service.
            expect(coordinator.ownershipService).toBe(realService);
            realService.emit('ownership:lost', { roomId: 'room-42' });
            await flushMicrotasks();
        });
        expect(dispatched).toBe('room-42');
    });

    test('rewiring to the same service instance twice is a no-op (no double-subscribe)', async () => {
        let coordinator;
        let realService;
        const dispatches = [];
        await jest.isolateModulesAsync(async () => {
            realService = new EventEmitter();
            jest.mock('../src/services/room-ownership-service', () => ({
                getRoomOwnershipService: jest.fn().mockResolvedValue(realService),
            }), { virtual: false });
            const { getOwnershipCleanupCoordinator } = require('../src/services/ownership-cleanup-coordinator');
            coordinator = getOwnershipCleanupCoordinator({ logger: silentLogger() });
            coordinator.registerCleanupHandler('chat', {
                onLost: async (roomId) => { dispatches.push(roomId); },
            });
            coordinator.start();
            await flushMicrotasks();
            await flushMicrotasks();

            // Simulate a second resolution racing in (defensive — should be
            // a no-op since _rewireOwnershipService checks identity).
            coordinator._rewireOwnershipService(realService);

            realService.emit('ownership:lost', { roomId: 'room-1' });
            await flushMicrotasks();
        });
        expect(dispatches).toEqual(['room-1']);
    });
});
