'use strict';
// test/writeback-dispatcher-constructor-events.test.js
//
// Covers branches not reached by writeback-dispatcher.test.js or
// writeback-dispatcher-edge.test.js:
//   1. Constructor throws for missing/invalid syncCursorLookup
//   2. Constructor throws for missing/invalid driverRegistry
//   3. Constructor throws for missing/invalid eventRepo
//   4. Constructor throws for missing/invalid conflictRepo
//   5. start() — driverRegistry.list absent (falls back to [])
//   6. stop() when _started=false — no-op early return
//   7. _handleEvent null/non-object event — silently returns
//   8. _handleEvent wrong eventType — silently returns
//   9. _handleEvent null payload — increments ignoredMalformed
//  10. _handleEvent non-object payload — increments ignoredMalformed

const EventEmitter = require('events');
const { WriteBackDispatcher } = require('../src/sync/writeback-dispatcher');

// ─── minimal stubs ────────────────────────────────────────────────────────────

function makeValidOpts(overrides = {}) {
    return {
        eventSource: new EventEmitter(),
        syncCursorLookup: { resolveByDocumentId: async () => null },
        driverRegistry: { get: () => null, list: () => [] },
        eventRepo: { createPending: async () => ({}), updateStatus: async () => {} },
        conflictRepo: { recordConflict: async () => {} },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        ...overrides,
    };
}

// ─── constructor validation ───────────────────────────────────────────────────

describe('WriteBackDispatcher — constructor validation', () => {
    test('throws when syncCursorLookup is missing', () => {
        expect(() => new WriteBackDispatcher(makeValidOpts({ syncCursorLookup: null }))).toThrow(
            /syncCursorLookup\.resolveByDocumentId is required/,
        );
    });

    test('throws when syncCursorLookup lacks resolveByDocumentId', () => {
        expect(() => new WriteBackDispatcher(makeValidOpts({ syncCursorLookup: {} }))).toThrow(
            /syncCursorLookup\.resolveByDocumentId is required/,
        );
    });

    test('throws when driverRegistry is missing', () => {
        expect(() => new WriteBackDispatcher(makeValidOpts({ driverRegistry: null }))).toThrow(
            /driverRegistry is required/,
        );
    });

    test('throws when driverRegistry lacks .get', () => {
        expect(() => new WriteBackDispatcher(makeValidOpts({ driverRegistry: { list: () => [] } }))).toThrow(
            /driverRegistry is required/,
        );
    });

    test('throws when eventRepo is missing', () => {
        expect(() => new WriteBackDispatcher(makeValidOpts({ eventRepo: null }))).toThrow(
            /eventRepo is required/,
        );
    });

    test('throws when eventRepo lacks createPending', () => {
        expect(() => new WriteBackDispatcher(makeValidOpts({ eventRepo: { updateStatus: async () => {} } }))).toThrow(
            /eventRepo is required/,
        );
    });

    test('throws when conflictRepo is missing', () => {
        expect(() => new WriteBackDispatcher(makeValidOpts({ conflictRepo: null }))).toThrow(
            /conflictRepo is required/,
        );
    });

    test('throws when conflictRepo lacks recordConflict', () => {
        expect(() => new WriteBackDispatcher(makeValidOpts({ conflictRepo: {} }))).toThrow(
            /conflictRepo is required/,
        );
    });
});

// ─── start() driverRegistry.list absent ──────────────────────────────────────

describe('WriteBackDispatcher — start() driverRegistry.list absent', () => {
    test('starts without error when driverRegistry has no .list method', () => {
        const registryNoList = { get: () => null }; // no .list
        const svc = new WriteBackDispatcher(makeValidOpts({ driverRegistry: registryNoList }));
        expect(() => svc.start()).not.toThrow();
        expect(svc._started).toBe(true);
    });
});

// ─── stop() when not started ──────────────────────────────────────────────────

describe('WriteBackDispatcher — stop() when not started', () => {
    test('returns immediately without calling eventSource.off or removeListener', async () => {
        const off = jest.fn();
        const removeListener = jest.fn();
        const src = new EventEmitter();
        src.off = off;
        src.removeListener = removeListener;
        const svc = new WriteBackDispatcher(makeValidOpts({ eventSource: src }));
        // Never call start() — _started remains false
        await svc.stop();
        expect(off).not.toHaveBeenCalled();
        expect(removeListener).not.toHaveBeenCalled();
    });
});

// ─── _handleEvent edge inputs ─────────────────────────────────────────────────

describe('WriteBackDispatcher — _handleEvent null/non-object event', () => {
    test('returns silently for null event', () => {
        const svc = new WriteBackDispatcher(makeValidOpts());
        expect(() => svc._handleEvent(null)).not.toThrow();
        expect(svc._stats.received).toBe(0);
    });

    test('returns silently for a number', () => {
        const svc = new WriteBackDispatcher(makeValidOpts());
        expect(() => svc._handleEvent(42)).not.toThrow();
        expect(svc._stats.received).toBe(0);
    });

    test('returns silently for a string', () => {
        const svc = new WriteBackDispatcher(makeValidOpts());
        expect(() => svc._handleEvent('not-an-object')).not.toThrow();
        expect(svc._stats.received).toBe(0);
    });
});

describe('WriteBackDispatcher — _handleEvent wrong eventType', () => {
    test('silently ignores events with a different eventType', () => {
        const svc = new WriteBackDispatcher(makeValidOpts());
        svc._handleEvent({ eventType: 'some.other.event', payload: { documentId: 'doc-1' } });
        expect(svc._stats.received).toBe(0);
    });

    test('silently ignores events whose .type does not match', () => {
        const svc = new WriteBackDispatcher(makeValidOpts());
        svc._handleEvent({ type: 'not.the.filter', payload: { documentId: 'doc-1' } });
        expect(svc._stats.received).toBe(0);
    });
});

describe('WriteBackDispatcher — _handleEvent null/missing payload', () => {
    test('increments ignoredMalformed when payload is null', () => {
        const svc = new WriteBackDispatcher(makeValidOpts());
        svc._handleEvent({ type: 'crdt.step.completed', payload: null });
        expect(svc._stats.received).toBe(1);
        expect(svc._stats.ignoredMalformed).toBe(1);
    });

    test('increments ignoredMalformed when payload is a string', () => {
        const svc = new WriteBackDispatcher(makeValidOpts());
        svc._handleEvent({ type: 'crdt.step.completed', payload: 'oops' });
        expect(svc._stats.received).toBe(1);
        expect(svc._stats.ignoredMalformed).toBe(1);
    });

    test('increments ignoredMalformed when payload lacks documentId', () => {
        const svc = new WriteBackDispatcher(makeValidOpts());
        svc._handleEvent({ type: 'crdt.step.completed', payload: { op: 'insert' } });
        expect(svc._stats.received).toBe(1);
        expect(svc._stats.ignoredMalformed).toBe(1);
    });
});
