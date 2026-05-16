'use strict';
// test/ingest-bridge-extra-edge.test.js
//
// Covers branches not reached by ingest-bridge-edge-branches.test.js:
//   1. L70 else-if false: neither .off nor .removeListener on eventSource → falls through silently
//   2. L74 binary-expr branch 1: err?.message || err — err has no .message (plain string/object throw)
//   3. L109 if-false: maybePromise falsy or non-thenable — emitEvent returns undefined
//   4. L113 binary-expr branch 1: rejected promise with non-Error → err?.message falsy → || err
//   5. L120 binary-expr branch 1: sync throw with non-Error → err?.message falsy → || err

'use strict';

const { EventEmitter } = require('events');
const { IngestBridge } = require('../src/ingest-bridge/ingest-bridge');

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

// ── L70 else-if false: eventSource has no .off and no .removeListener ────────

describe('IngestBridge — stop() with eventSource missing both .off and .removeListener (L70 else-if false)', () => {
    test('stop() completes without throwing when neither off nor removeListener exists', () => {
        const logger = makeLogger();
        // Minimal eventSource: has .on (required by start) but nothing to remove
        const bareSource = {
            on: jest.fn(),
            // no .off, no .removeListener → both typeof checks fail → falls through silently
        };
        const bridge = new IngestBridge({
            eventSource: bareSource,
            ingestService: { emitEvent: jest.fn() },
            logger,
        });
        bridge.start();
        expect(() => bridge.stop()).not.toThrow();
        // No warn logged — the silence is correct (no listener was attached via EventEmitter)
        expect(logger.warn).not.toHaveBeenCalled();
    });
});

// ── L74 binary-expr branch 1: err without .message in stop() catch ───────────

describe('IngestBridge — stop() catch block with messageless error (L74 branch 1)', () => {
    test('off() throwing a plain string → err?.message is undefined → || err used', () => {
        const logger = makeLogger();
        const ee = new EventEmitter();
        // Throw a plain string — strings have no .message property
        ee.off = () => { throw 'plain string error'; };  // eslint-disable-line no-throw-literal

        const bridge = new IngestBridge({ eventSource: ee, ingestService: { emitEvent: jest.fn() }, logger });
        bridge.start();
        expect(() => bridge.stop()).not.toThrow();
        // err?.message is undefined, so the fallback `|| err` fires → logs the string itself
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('[ingest-bridge] error during stop()'),
            'plain string error',
        );
    });

    test('off() throwing a plain object without .message → || err used', () => {
        const logger = makeLogger();
        const ee = new EventEmitter();
        const errObj = { code: 42 }; // no .message
        ee.off = () => { throw errObj; };  // eslint-disable-line no-throw-literal

        const bridge = new IngestBridge({ eventSource: ee, ingestService: { emitEvent: jest.fn() }, logger });
        bridge.start();
        expect(() => bridge.stop()).not.toThrow();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('[ingest-bridge] error during stop()'),
            errObj,
        );
    });
});

// ── L109 if-false: emitEvent returns undefined (non-promise) ─────────────────

describe('IngestBridge — _emit when emitEvent returns undefined (L109 if-false)', () => {
    test('emitEvent returning undefined → if(maybePromise && ...) is false → no .catch called', () => {
        const logger = makeLogger();
        const service = {
            emitEvent: jest.fn().mockReturnValue(undefined), // returns void/undefined
        };
        const ee = new EventEmitter();
        const bridge = new IngestBridge({ eventSource: ee, ingestService: service, logger });
        bridge.start();

        expect(() => ee.emit('event', { type: 'ingest.started' })).not.toThrow();
        // No error should be logged — undefined is just skipped
        expect(logger.error).not.toHaveBeenCalled();
        bridge.stop();
    });

    test('emitEvent returning a plain object without .catch → if(obj && typeof obj.catch != function) → false', () => {
        const logger = makeLogger();
        const service = {
            emitEvent: jest.fn().mockReturnValue({ notAPromise: true }), // truthy but no .catch
        };
        const ee = new EventEmitter();
        const bridge = new IngestBridge({ eventSource: ee, ingestService: service, logger });
        bridge.start();

        expect(() => ee.emit('event', { type: 'ingest.started' })).not.toThrow();
        expect(logger.error).not.toHaveBeenCalled();
        bridge.stop();
    });
});

// ── L113 binary-expr branch 1: rejected promise with no .message ─────────────

describe('IngestBridge — _emit async rejection with messageless value (L113 branch 1)', () => {
    test('rejected promise with plain string → err?.message falsy → || err used', async () => {
        const logger = makeLogger();
        const service = {
            // reject with a plain string, not an Error
            emitEvent: jest.fn().mockReturnValue(Promise.reject('network gone')),  // eslint-disable-line prefer-promise-reject-errors
        };
        const ee = new EventEmitter();
        const bridge = new IngestBridge({ eventSource: ee, ingestService: service, logger });
        bridge.start();

        ee.emit('event', { type: 'ingest.started' });

        await new Promise((r) => setImmediate(r));

        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('emitEvent rejected for channel=ingest:progress:'),
            'network gone',
        );
        bridge.stop();
    });

    test('rejected promise with object without .message → || err used', async () => {
        const logger = makeLogger();
        const errObj = { code: 503 };
        const service = {
            emitEvent: jest.fn().mockReturnValue(Promise.reject(errObj)),  // eslint-disable-line prefer-promise-reject-errors
        };
        const ee = new EventEmitter();
        const bridge = new IngestBridge({ eventSource: ee, ingestService: service, logger });
        bridge.start();

        ee.emit('event', { type: 'ingest.started' });

        await new Promise((r) => setImmediate(r));

        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('emitEvent rejected for channel=ingest:progress:'),
            errObj,
        );
        bridge.stop();
    });
});

// ── L120 binary-expr branch 1: sync throw with no .message ───────────────────

describe('IngestBridge — _emit sync throw with messageless value (L120 branch 1)', () => {
    test('emitEvent throws a plain string → err?.message falsy → || err used', () => {
        const logger = makeLogger();
        const service = {
            emitEvent: jest.fn().mockImplementation(() => { throw 'sync gone'; }),  // eslint-disable-line no-throw-literal
        };
        const ee = new EventEmitter();
        const bridge = new IngestBridge({ eventSource: ee, ingestService: service, logger });
        bridge.start();

        expect(() => ee.emit('event', { type: 'ingest.started' })).not.toThrow();
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('emitEvent threw for channel=ingest:progress:'),
            'sync gone',
        );
        bridge.stop();
    });

    test('emitEvent throws a plain object without .message → || err used', () => {
        const logger = makeLogger();
        const errObj = { reason: 'timeout' };
        const service = {
            emitEvent: jest.fn().mockImplementation(() => { throw errObj; }),  // eslint-disable-line no-throw-literal
        };
        const ee = new EventEmitter();
        const bridge = new IngestBridge({ eventSource: ee, ingestService: service, logger });
        bridge.start();

        expect(() => ee.emit('event', { type: 'ingest.started' })).not.toThrow();
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('emitEvent threw for channel=ingest:progress:'),
            errObj,
        );
        bridge.stop();
    });
});
