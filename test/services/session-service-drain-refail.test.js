// test/services/session-service-drain-refail.test.js
//
// Targeted coverage for the ONE degraded-write-queue branch the existing
// SessionService suites don't reach: `_drainDegradedQueue` re-failing
// MID-DRAIN (src/services/session-service.ts:301-320).
//
// test/services/session-service-redis.test.js covers the happy drain
// (Redis returns → queue flushes to empty) and the bounded-queue eviction.
// What's uncovered is the flap-during-drain path: Redis comes back long
// enough to answer a read (triggering the opportunistic drain) but then
// fails again on a setEx PARTWAY through the queue. The contract there is:
//   - the failing op + all REMAINING ops are unshifted back to the FRONT of
//     the queue (ordering stability), and
//   - the drain bails immediately (no further setEx attempts), and
//   - a warn is logged.
// Audit #17 designed this so a Redis flap can't drop or reorder pending
// session writes.

'use strict';

const SessionService = require('../../src/services/session-service');

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

describe('SessionService — degraded-queue drain re-fails mid-flush (audit #17)', () => {
    test('re-queues the failing op + remainder at the front, in order, and bails', async () => {
        const redis = {
            // Read succeeds → kicks off the opportunistic drain.
            get: jest.fn().mockResolvedValue(null),
            // setEx: first write OK, second THROWS (Redis flapped again),
            // third must never be attempted.
            setEx: jest.fn()
                .mockResolvedValueOnce('OK')
                .mockRejectedValueOnce(new Error('ECONNRESET mid-drain')),
            del: jest.fn(),
        };
        const router = { redisAvailable: true };
        const svc = new SessionService(redis, makeLogger(), router);

        // Seed three pending degraded writes in a known order.
        svc.degradedWriteQueue = [
            { key: 'session:a', value: JSON.stringify({ clientId: 'a' }), ttl: 100 },
            { key: 'session:b', value: JSON.stringify({ clientId: 'b' }), ttl: 100 },
            { key: 'session:c', value: JSON.stringify({ clientId: 'c' }), ttl: 100 },
        ];

        await svc._drainDegradedQueue();

        // Op 'a' flushed; 'b' threw → 'b' and 'c' re-queued at the front, in order.
        expect(svc.degradedWriteQueue.map((op) => op.key)).toEqual(['session:b', 'session:c']);
        // Exactly two setEx attempts: 'a' (ok) + 'b' (threw). 'c' never tried.
        expect(redis.setEx).toHaveBeenCalledTimes(2);
        expect(redis.setEx.mock.calls[0][0]).toBe('session:a');
        expect(redis.setEx.mock.calls[1][0]).toBe('session:b');
        // Warn surfaced for the mid-drain re-failure.
        expect(svc.logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('re-failed mid-drain'),
        );
    });

    test('first op failing re-queues the WHOLE queue unchanged', async () => {
        const redis = {
            get: jest.fn().mockResolvedValue(null),
            setEx: jest.fn().mockRejectedValue(new Error('still down')),
            del: jest.fn(),
        };
        const svc = new SessionService(redis, makeLogger(), { redisAvailable: true });
        svc.degradedWriteQueue = [
            { key: 'session:x', value: '{}', ttl: 50 },
            { key: 'session:y', value: '{}', ttl: 50 },
        ];

        await svc._drainDegradedQueue();

        expect(svc.degradedWriteQueue.map((op) => op.key)).toEqual(['session:x', 'session:y']);
        expect(redis.setEx).toHaveBeenCalledTimes(1); // bailed after the first throw
    });

    test('no-op when queue empty or Redis unavailable', async () => {
        const redis = { setEx: jest.fn(), get: jest.fn(), del: jest.fn() };

        const emptySvc = new SessionService(redis, makeLogger(), { redisAvailable: true });
        await emptySvc._drainDegradedQueue();
        expect(redis.setEx).not.toHaveBeenCalled();

        const downSvc = new SessionService(redis, makeLogger(), { redisAvailable: false });
        downSvc.degradedWriteQueue = [{ key: 'session:z', value: '{}', ttl: 10 }];
        await downSvc._drainDegradedQueue();
        // Redis down → drain refuses to touch Redis; queue preserved.
        expect(redis.setEx).not.toHaveBeenCalled();
        expect(downSvc.degradedWriteQueue.length).toBe(1);
    });
});
