'use strict';
// test/event-bus-subscriber-auth.test.js
//
// Pins the service-auth wiring on outbound MQ calls from
// src/pipeline-bridge/event-bus-subscriber.ts.
//
// Module-scope env reads (SERVICE_AUTH_SECRET, SERVICE_AUTH_SERVICE_ID) mean
// each test must isolate via jest.resetModules() + per-test process.env
// mutation BEFORE requiring the subscriber. We restore env in afterEach so
// the rest of the suite (and parallel files) see the original values.
//
// What we pin:
//   1. Secret UNSET → no X-Service-Auth header on any outbound call,
//      lifecycle warn logged once at subscriber start.
//   2. Secret SET → every outbound (probe, receive, delete) carries
//      X-Service-Auth header with the v1 envelope format (and the body
//      handed to signEnvelope is the empty-string canonical for GET/DELETE).
//   3. Custom SERVICE_AUTH_SERVICE_ID overrides the default 'realtime-examples'.

const EventEmitter = require('events');

const SECRET = 'test-secret-for-mq-auth';
const SERVICE_AUTH_HEADER_LOWER = 'x-service-auth';

/**
 * Sync setTimeout shim so cancelable-sleep backoffs resolve on the microtask
 * queue. Matches the pattern from pipeline-event-bus-subscriber.test.js.
 */
function makeSyncSetTimeout() {
    return (cb) => {
        Promise.resolve().then(() => {
            try { cb(); } catch (_e) { /* swallow */ }
        });
        return { unref() {} };
    };
}

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

/**
 * Build a fake fetch that records every call's url/method/headers and
 * returns a scripted message for the first receive, then idles.
 */
function makeRecordingFetch(busEvent) {
    const calls = [];
    let receiveCount = 0;
    async function fakeFetch(url, opts = {}) {
        const method = (opts.method || 'GET').toUpperCase();
        const headers = opts.headers || {};
        calls.push({ url, method, headers });

        if (url.includes('/attributes')) {
            return { ok: true, status: 200, async json() { return {}; } };
        }
        if (url.includes('/messages/') && method === 'DELETE') {
            return { ok: true, status: 200, async json() { return {}; } };
        }
        if (url.includes('/messages') && method === 'GET') {
            receiveCount += 1;
            if (receiveCount === 1) {
                return {
                    ok: true,
                    status: 200,
                    async json() {
                        return {
                            messages: [{
                                message_id: 'srv-1',
                                body: JSON.stringify(busEvent),
                                receipt_handle: 'rh-1',
                            }],
                        };
                    },
                };
            }
            // Yield to macrotask queue so drainOnce() can interleave stop().
            await new Promise((r) => setImmediate(r));
            return { ok: true, status: 200, async json() { return { messages: [] }; } };
        }
        throw new Error(`fakeFetch: unhandled ${method} ${url}`);
    }
    return { fakeFetch, calls };
}

async function drainOnce(subscriber) {
    for (let i = 0; i < 20; i++) {
        await new Promise((r) => setImmediate(r));
    }
    await subscriber.stop();
}

describe('event-bus-subscriber service-auth wiring', () => {
    const originalSecret = process.env.SERVICE_AUTH_SECRET;
    const originalServiceId = process.env.SERVICE_AUTH_SERVICE_ID;

    afterEach(() => {
        // Restore env to whatever it was before this suite mutated it.
        if (originalSecret === undefined) delete process.env.SERVICE_AUTH_SECRET;
        else process.env.SERVICE_AUTH_SECRET = originalSecret;
        if (originalServiceId === undefined) delete process.env.SERVICE_AUTH_SERVICE_ID;
        else process.env.SERVICE_AUTH_SERVICE_ID = originalServiceId;
        jest.resetModules();
    });

    test('with secret UNSET: no X-Service-Auth header on any outbound; warn logged once at start', async () => {
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.SERVICE_AUTH_SERVICE_ID;
        jest.resetModules();

        // Re-require AFTER env mutation so module-scope reads see unset.
        const { startEventBusSubscriber } = require('../src/pipeline-bridge/event-bus-subscriber');

        const eventSource = new EventEmitter();
        const received = [];
        eventSource.on('event', (e) => received.push(e));
        const logger = makeLogger();

        const busEvent = { type: 'pipeline.run.completed', payload: { runId: 'r1' }, timestamp: 1, version: 1 };
        const { fakeFetch, calls } = makeRecordingFetch(busEvent);

        const sub = startEventBusSubscriber({
            eventSource,
            queueServiceUrl: 'http://message-queue:3100',
            logger,
            _fetch: fakeFetch,
            _setTimeout: makeSyncSetTimeout(),
        });

        await drainOnce(sub);

        // Sanity: the loop ran through probe → receive → delete.
        expect(received).toHaveLength(1);
        expect(calls.length).toBeGreaterThanOrEqual(3);

        // No outbound call carried X-Service-Auth (case-insensitive).
        for (const c of calls) {
            const headerKeys = Object.keys(c.headers || {}).map((k) => k.toLowerCase());
            expect(headerKeys).not.toContain(SERVICE_AUTH_HEADER_LOWER);
        }

        // Lifecycle warn fired exactly once at subscriber boot.
        const unsetWarnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('SERVICE_AUTH_SECRET unset'),
        );
        expect(unsetWarnCalls).toHaveLength(1);
    });

    test('with secret SET: every outbound carries X-Service-Auth header in v1 envelope format', async () => {
        process.env.SERVICE_AUTH_SECRET = SECRET;
        delete process.env.SERVICE_AUTH_SERVICE_ID;
        jest.resetModules();

        const { startEventBusSubscriber } = require('../src/pipeline-bridge/event-bus-subscriber');

        const eventSource = new EventEmitter();
        const received = [];
        eventSource.on('event', (e) => received.push(e));
        const logger = makeLogger();

        const busEvent = { type: 'pipeline.run.completed', payload: { runId: 'r2' }, timestamp: 2, version: 2 };
        const { fakeFetch, calls } = makeRecordingFetch(busEvent);

        const sub = startEventBusSubscriber({
            eventSource,
            queueServiceUrl: 'http://message-queue:3100',
            logger,
            _fetch: fakeFetch,
            _setTimeout: makeSyncSetTimeout(),
        });

        await drainOnce(sub);

        // We expect: probe (GET /attributes) + receive (GET /messages) + delete
        // (DELETE /messages/rh-1) — plus subsequent idle long-polls. Every one
        // must carry an X-Service-Auth header.
        expect(received).toHaveLength(1);
        const probeCalls = calls.filter((c) => c.url.includes('/attributes'));
        const receiveCalls = calls.filter((c) => c.url.includes('/messages') && c.method === 'GET');
        const deleteCalls = calls.filter((c) => c.url.includes('/messages/') && c.method === 'DELETE');
        expect(probeCalls.length).toBeGreaterThanOrEqual(1);
        expect(receiveCalls.length).toBeGreaterThanOrEqual(1);
        expect(deleteCalls.length).toBe(1);

        for (const c of calls) {
            const header = c.headers[SERVICE_AUTH_HEADER_LOWER] ?? c.headers['X-Service-Auth'];
            expect(header).toBeDefined();
            // v1.<serviceId>.<unixTsSec>.<base64url-mac>
            expect(header).toMatch(/^v1\.realtime-examples\.\d+\.[A-Za-z0-9_-]+$/);
        }

        // No unset-secret warn when secret is configured.
        const unsetWarnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('SERVICE_AUTH_SECRET unset'),
        );
        expect(unsetWarnCalls).toHaveLength(0);
    });

    test('with secret SET + custom SERVICE_AUTH_SERVICE_ID: header carries the override service id', async () => {
        process.env.SERVICE_AUTH_SECRET = SECRET;
        process.env.SERVICE_AUTH_SERVICE_ID = 'edge-gateway-east';
        jest.resetModules();

        const { startEventBusSubscriber } = require('../src/pipeline-bridge/event-bus-subscriber');

        const eventSource = new EventEmitter();
        eventSource.on('event', () => { /* sink */ });
        const logger = makeLogger();

        const busEvent = { type: 'pipeline.run.completed', payload: { runId: 'r3' }, timestamp: 3, version: 3 };
        const { fakeFetch, calls } = makeRecordingFetch(busEvent);

        const sub = startEventBusSubscriber({
            eventSource,
            queueServiceUrl: 'http://message-queue:3100',
            logger,
            _fetch: fakeFetch,
            _setTimeout: makeSyncSetTimeout(),
        });

        await drainOnce(sub);

        // At least one outbound must encode the custom service id between
        // the v1 prefix and the timestamp.
        const probe = calls.find((c) => c.url.includes('/attributes'));
        expect(probe).toBeDefined();
        const header = probe.headers[SERVICE_AUTH_HEADER_LOWER] ?? probe.headers['X-Service-Auth'];
        expect(header).toMatch(/^v1\.edge-gateway-east\.\d+\.[A-Za-z0-9_-]+$/);
    });

    test('with secret SET: signature is verifiable end-to-end via verifyEnvelope (canonical body = empty string)', async () => {
        // Forward-compat pin: when MQ enables verifyEnvelope on inbound
        // requests, our signature must verify against the same empty-string
        // body that GET/DELETE carry. This test fails the day someone
        // refactors buildAuthHeaders to sign a non-empty payload without
        // also updating MQ-side verification.
        process.env.SERVICE_AUTH_SECRET = SECRET;
        delete process.env.SERVICE_AUTH_SERVICE_ID;
        jest.resetModules();

        const { startEventBusSubscriber } = require('../src/pipeline-bridge/event-bus-subscriber');
        const { verifyEnvelope } = require('@connorhoehn/service-runtime');

        const eventSource = new EventEmitter();
        eventSource.on('event', () => { /* sink */ });

        const busEvent = { type: 'pipeline.run.completed', payload: {}, timestamp: 1, version: 1 };
        const { fakeFetch, calls } = makeRecordingFetch(busEvent);

        const sub = startEventBusSubscriber({
            eventSource,
            queueServiceUrl: 'http://message-queue:3100',
            logger: makeLogger(),
            _fetch: fakeFetch,
            _setTimeout: makeSyncSetTimeout(),
        });

        await drainOnce(sub);

        const probe = calls.find((c) => c.url.includes('/attributes'));
        const header = probe.headers[SERVICE_AUTH_HEADER_LOWER] ?? probe.headers['X-Service-Auth'];

        const result = verifyEnvelope(header, {
            secret: SECRET,
            allowedServices: ['realtime-examples'],
            payload: '', // matches the empty-string body that GET/DELETE sign
        });
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.serviceId).toBe('realtime-examples');
    });
});
