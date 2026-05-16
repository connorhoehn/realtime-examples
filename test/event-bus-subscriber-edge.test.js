'use strict';
// test/event-bus-subscriber-edge.test.js
//
// Covers branches not reached by pipeline-event-bus-subscriber.test.js:
//   1. cancelableSleep — _setTimeout returns timer without .unref (L44 branch 1)
//   2. startEventBusSubscriber() with no args — exercises default {} arg (L64 branch 0)
//   3. receiveMessages — JSON body with null messages → returns [] (L111 branch 1)
//   4. message loop — if (stopped) break when sub is stopped mid-iteration (L166 branch 0)

const EventEmitter = require('events');
const {
    startEventBusSubscriber,
} = require('../src/pipeline-bridge/event-bus-subscriber');

// ── helpers ──────────────────────────────────────────────────────────────────

/** setTimeout shim that resolves on microtask queue, returns timer WITHOUT .unref */
function makeNoUnrefSetTimeout() {
    return (cb) => {
        Promise.resolve().then(() => {
            try { cb(); } catch (_) {}
        });
        return {}; // plain object — no .unref method
    };
}

/** setTimeout shim that returns timer WITH .unref */
function makeUnrefSetTimeout() {
    return (cb) => {
        Promise.resolve().then(() => {
            try { cb(); } catch (_) {}
        });
        return { unref() {} };
    };
}

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

async function drain(sub, rounds = 20) {
    for (let i = 0; i < rounds; i++) {
        await new Promise((r) => setImmediate(r));
    }
    await sub.stop();
}

function makeFetch(receiveScripts = []) {
    let receiveCall = 0;
    return async (url, opts = {}) => {
        const method = (opts.method || 'GET').toUpperCase();
        if (url.includes('/attributes')) {
            return { ok: true, status: 200, async json() { return {}; } };
        }
        if (url.includes('/messages/') && method === 'DELETE') {
            return { ok: true, status: 200, async json() { return {}; } };
        }
        if (url.includes('/messages') && method === 'GET') {
            const entry = receiveScripts[receiveCall++];
            if (entry !== undefined) {
                return { ok: true, status: 200, async json() { return entry; } };
            }
            await new Promise((r) => setImmediate(r));
            return { ok: true, status: 200, async json() { return { messages: [] }; } };
        }
        throw new Error(`unhandled ${method} ${url}`);
    };
}

// ── L44 branch 1: timer has no .unref ────────────────────────────────────────

describe('cancelableSleep — timer without .unref (L44 branch 1)', () => {
    test('subscriber runs without crashing when _setTimeout returns plain object without .unref', async () => {
        const es = new EventEmitter();
        const received = [];
        es.on('event', (e) => received.push(e));

        const busEvent = { type: 'test.event', payload: {}, timestamp: 1, version: 1 };
        const sub = startEventBusSubscriber({
            eventSource: es,
            queueServiceUrl: 'http://q',
            _fetch: makeFetch([{ messages: [{ message_id: 'm1', body: JSON.stringify(busEvent), receipt_handle: 'rh-1' }] }]),
            _setTimeout: makeNoUnrefSetTimeout(), // timer without .unref
            logger: makeLogger(),
        });

        await drain(sub);
        expect(received).toHaveLength(1);
        expect(received[0].type).toBe('test.event');
    });
});

// ── L64 branch 0: startEventBusSubscriber() with no args ─────────────────────

describe('startEventBusSubscriber — default-arg when called with no args (L64 branch 0)', () => {
    test('throws "eventSource" error (exercises the = {} default parameter)', () => {
        expect(() => startEventBusSubscriber()).toThrow(/eventSource/);
    });
});

// ── L111 branch 1: receiveMessages with null messages → returns [] ────────────

describe('receiveMessages — null messages body (L111 branch 1)', () => {
    test('body.messages = null → poll returns empty and loop continues without crash', async () => {
        const logger = makeLogger();
        const es = new EventEmitter();

        const sub = startEventBusSubscriber({
            eventSource: es,
            queueServiceUrl: 'http://q',
            _fetch: makeFetch([{ messages: null }, { /* no messages key */ }]),
            _setTimeout: makeUnrefSetTimeout(),
            logger,
        });

        await drain(sub);
        // No crash, no events emitted (body had null messages)
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('body has no messages key at all → returns [] and loop continues', async () => {
        const es = new EventEmitter();
        const sub = startEventBusSubscriber({
            eventSource: es,
            queueServiceUrl: 'http://q',
            _fetch: makeFetch([{}]),
            _setTimeout: makeUnrefSetTimeout(),
            logger: makeLogger(),
        });
        await drain(sub);
        // No crash
    });
});

// ── L166 branch 0: if (stopped) break mid-iteration ──────────────────────────

describe('message loop — if (stopped) break when stopped mid-batch (L166 branch 0)', () => {
    test('stops processing remaining messages when subscriber is stopped during iteration', async () => {
        const logger = makeLogger();
        const es = new EventEmitter();
        const received = [];
        let sub;

        // Stop the subscriber when the FIRST message is emitted — so the second
        // message in the same batch hits `if (stopped) break`.
        // Note: stop() is called without await from inside the synchronous emit handler;
        // it sets stopped=true which the next for-loop iteration sees.
        es.on('event', () => {
            received.push(1);
            if (sub) sub.stop(); // sets stopped=true; promise not awaited here
        });

        const busEvent1 = { type: 'ev.a', payload: {}, timestamp: 1, version: 1 };
        const busEvent2 = { type: 'ev.b', payload: {}, timestamp: 2, version: 1 };

        sub = startEventBusSubscriber({
            eventSource: es,
            queueServiceUrl: 'http://q',
            _fetch: makeFetch([{
                messages: [
                    { message_id: 'm1', body: JSON.stringify(busEvent1), receipt_handle: 'rh-1' },
                    { message_id: 'm2', body: JSON.stringify(busEvent2), receipt_handle: 'rh-2' },
                ],
            }]),
            _setTimeout: makeUnrefSetTimeout(),
            logger,
        });

        // Give the loop time to process messages before drain finalizes.
        await drain(sub, 30);
        // Only first message was emitted; second was skipped via `if (stopped) break`.
        expect(received).toHaveLength(1);
    });
});
