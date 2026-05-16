// test/ownership-cleanup-coordinator-singleton.test.js
//
// Covers branches not reached by the two existing suites:
//   1. start() catch — ownershipService.on() throws → listeners nulled, logger.warn
//   2. stop() removeListener fallback — ownershipService exposes removeListener but not off
//   3. stop() off() throws → logger.warn, _started still set to false
//   4. getOwnershipCleanupCoordinator() singleton — second call returns same instance;
//      factory registers the 4 stub resource types (chat/presence/reactions/cursors).

const EventEmitter = require('events');
const {
    OwnershipCleanupCoordinator,
    getOwnershipCleanupCoordinator,
    _resetSingletonForTests,
} = require('../src/services/ownership-cleanup-coordinator');

function silentLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

afterEach(() => _resetSingletonForTests());

// ─── start() error branch ─────────────────────────────────────────────────────

describe('OwnershipCleanupCoordinator — start() catch branch', () => {
    test('when ownershipService.on() throws, logs warn and nulls listeners', () => {
        const stubSvc = {
            on: jest.fn(() => { throw new Error('service not ready'); }),
        };
        const logger = silentLogger();
        const coord = new OwnershipCleanupCoordinator({ ownershipService: stubSvc, logger });
        expect(() => coord.start()).not.toThrow();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('failed to subscribe to ownership events'),
            expect.any(Object),
        );
        expect(coord._onLostListener).toBeNull();
        expect(coord._onGainedListener).toBeNull();
        expect(coord._started).toBe(false);
    });
});

// ─── stop() removeListener fallback ──────────────────────────────────────────

describe('OwnershipCleanupCoordinator — stop() removeListener fallback', () => {
    test('uses removeListener when off is absent', () => {
        const ee = new EventEmitter();
        // Strip .off so the else-if branch fires
        const stubSvc = {
            on: ee.on.bind(ee),
            removeListener: jest.fn(),
            // no .off
        };
        const logger = silentLogger();
        const coord = new OwnershipCleanupCoordinator({ ownershipService: stubSvc, logger });
        coord.start();
        coord.stop();
        expect(stubSvc.removeListener).toHaveBeenCalledWith('ownership:lost', expect.any(Function));
        expect(stubSvc.removeListener).toHaveBeenCalledWith('ownership:gained', expect.any(Function));
        expect(coord._started).toBe(false);
    });

    test('removeListener throws → logs warn, _started still becomes false', () => {
        const ee = new EventEmitter();
        const stubSvc = {
            on: ee.on.bind(ee),
            removeListener: jest.fn(() => { throw new Error('remove failed'); }),
        };
        const logger = silentLogger();
        const coord = new OwnershipCleanupCoordinator({ ownershipService: stubSvc, logger });
        coord.start();
        expect(() => coord.stop()).not.toThrow();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('failed to unsubscribe'),
            expect.any(Object),
        );
        expect(coord._started).toBe(false);
    });
});

// ─── stop() off() throws ──────────────────────────────────────────────────────

describe('OwnershipCleanupCoordinator — stop() off() error branch', () => {
    test('when off() throws, logs warn and still marks _started false', () => {
        const ee = new EventEmitter();
        const stubSvc = {
            on: ee.on.bind(ee),
            off: jest.fn(() => { throw new Error('off blew up'); }),
        };
        const logger = silentLogger();
        const coord = new OwnershipCleanupCoordinator({ ownershipService: stubSvc, logger });
        coord.start();
        expect(() => coord.stop()).not.toThrow();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('failed to unsubscribe'),
            expect.any(Object),
        );
        expect(coord._started).toBe(false);
    });
});

// ─── getOwnershipCleanupCoordinator() singleton ───────────────────────────────

describe('getOwnershipCleanupCoordinator — singleton accessor', () => {
    test('returns the same instance on repeated calls', () => {
        const svc = new EventEmitter();
        const logger = silentLogger();
        const first = getOwnershipCleanupCoordinator({ ownershipService: svc, logger });
        const second = getOwnershipCleanupCoordinator({ ownershipService: svc, logger });
        expect(second).toBe(first);
    });

    test('registers chat, presence, reactions, and cursors stub handlers', () => {
        const svc = new EventEmitter();
        const logger = silentLogger();
        const coord = getOwnershipCleanupCoordinator({ ownershipService: svc, logger });
        const types = coord.getRegisteredTypes();
        expect(types).toContain('chat');
        expect(types).toContain('presence');
        expect(types).toContain('reactions');
        expect(types).toContain('cursors');
        expect(types).not.toContain('crdt-editor');
    });
});
