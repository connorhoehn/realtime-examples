// test/frame-admission.test.js
//
// Security review 2026-11-07, package 17: an 8 MiB frame was JSON-parsed
// before any size or rate check, and a frame refused for bad JSON or a bad
// shape never touched the rate limiter — so a client could make the gateway
// parse 8 MiB of garbage as fast as its socket allowed. The raw length is now
// checked before JSON.parse, and every frame, accepted or refused, spends from
// the limiter first.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');
const { RATE_LIMITS, MAX_WS_FRAME_BYTES, MAX_PAYLOAD_SIZE_BYTES } = require('../src/config/constants');

class SilentLogger { debug() {} info() {} warn() {} error() {} }

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    return ee;
}

const routers = [];
function makeRouter() {
    const nodeManager = {
        nodeId: 'node-local',
        getNodesForChannel: jest.fn().mockResolvedValue([]),
        getClientNode: jest.fn().mockResolvedValue(null),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
    };
    const router = new MessageRouter(nodeManager, makeRedis(), makeRedis(), new SilentLogger());
    routers.push(router);
    const errors = [];
    router.sendError = (clientId, code, message) => { errors.push({ clientId, code, message }); };
    return { router, errors };
}

afterEach(async () => {
    while (routers.length) await routers.pop().cleanup();
    jest.restoreAllMocks();
});

// The limiter refills continuously; pin the clock so a slow loop cannot refill it mid-test.
function freezeClock() { const t = Date.now(); jest.spyOn(Date, 'now').mockReturnValue(t); }

const valid = JSON.stringify({ service: 'chat', action: 'history', channel: 'room:x' });

describe('frame admission before JSON.parse', () => {
    test('a frame over the socket cap is refused without being parsed', async () => {
        const { router, errors } = makeRouter();
        const parse = jest.spyOn(JSON, 'parse');
        const huge = '{"service":"crdt","action":"seedDocument","x":"' + 'a'.repeat(MAX_WS_FRAME_BYTES) + '"}';
        expect(await router.validateAndRateLimit('c1', huge)).toBeNull();
        expect(parse).not.toHaveBeenCalled();
        expect(errors.map((e) => e.code)).toEqual(['PAYLOAD_TOO_LARGE']);
    });

    test('large frames (over the 64 KiB message cap) have a tight budget of their own, spent before parsing', async () => {
        freezeClock();
        const { router, errors } = makeRouter();
        const big = '{"junk":"' + 'a'.repeat(MAX_PAYLOAD_SIZE_BYTES) + '"}';
        for (let i = 0; i < RATE_LIMITS['large-frame']; i++) await router.validateAndRateLimit('c1', big);
        const parse = jest.spyOn(JSON, 'parse');
        expect(await router.validateAndRateLimit('c1', big)).toBeNull();
        expect(parse).not.toHaveBeenCalled();
        expect(errors[errors.length - 1].code).toBe('RATE_LIMIT_EXCEEDED');
    });

    test('refused frames count: a burst of invalid JSON exhausts the budget for valid frames', async () => {
        freezeClock();
        const { router, errors } = makeRouter();
        for (let i = 0; i < RATE_LIMITS.frame; i++) await router.validateAndRateLimit('c1', '{not json');
        expect(errors.every((e) => e.code === 'INVALID_JSON')).toBe(true);
        expect(await router.validateAndRateLimit('c1', valid)).toBeNull();
        expect(errors[errors.length - 1].code).toBe('RATE_LIMIT_EXCEEDED');
    });

    test('admitRawFrame is what the server runs ahead of its ping fast path; a pre-admitted frame is not charged twice', async () => {
        freezeClock();
        const { router } = makeRouter();
        for (let i = 0; i < RATE_LIMITS.frame - 1; i++) expect(await router.admitRawFrame('c1', '{"type":"ping"}')).toBe(true);
        expect(await router.admitRawFrame('c1', valid)).toBe(true);
        expect(await router.validateAndRateLimit('c1', valid, { rawAdmitted: true })).not.toBeNull();
        expect(await router.admitRawFrame('c1', valid)).toBe(false);
    });
});

describe('pre-session queue', () => {
    const { PreSessionFrameQueue } = require('../src/core/pre-session-queue');

    test('is bounded in bytes as well as frames', () => {
        const q = new PreSessionFrameQueue({ max: 50, maxBytes: 1000 });
        q.offer('a'.repeat(600));
        q.offer('b'.repeat(600)); // would exceed 1000 bytes
        q.offer('c'.repeat(300));
        expect(q.queuedCount).toBe(2);
        expect(q.droppedCount).toBe(1);
    });

    test('takeFirstFrame hands over the next frame without queueing it, or null on timeout', async () => {
        const q = new PreSessionFrameQueue();
        const pending = q.takeFirstFrame(1000);
        q.offer('{"type":"resume","sessionToken":"t"}');
        expect(await pending).toBe('{"type":"resume","sessionToken":"t"}');
        expect(q.queuedCount).toBe(0);
        expect(await q.takeFirstFrame(5)).toBeNull();
    });
});
