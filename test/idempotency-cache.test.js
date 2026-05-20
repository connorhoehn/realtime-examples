// test/idempotency-cache.test.js
//
// Unit tests for src/services/idempotency-cache.ts
//
// Key implementation details verified before writing:
//   - size() is a METHOD (not a property getter)
//   - TTL check uses strict > (not >=): expired when now() - insertedAt > ttlMs
//     so at exactly ttlMs the entry is still live
//   - set() on an existing key: delete-then-set, moving it to end of insertion order
//   - get() does NOT promote entries (insertion order is stable across reads)

'use strict';

const { IdempotencyCache } = require('../src/services/idempotency-cache');

// ---------------------------------------------------------------------------
// 1. Basic get / set
// ---------------------------------------------------------------------------

describe('IdempotencyCache — basic get/set', () => {
    test('set then get returns the stored entry with correct fields', () => {
        const cache = new IdempotencyCache();
        cache.set('k1', 200, '{"ok":true}');
        const entry = cache.get('k1');
        expect(entry).not.toBeNull();
        expect(entry.status).toBe(200);
        expect(entry.body).toBe('{"ok":true}');
        expect(typeof entry.insertedAt).toBe('number');
    });

    test('get for missing key returns null', () => {
        const cache = new IdempotencyCache();
        expect(cache.get('nonexistent')).toBeNull();
    });

    test('size() increments on each unique set', () => {
        const cache = new IdempotencyCache();
        expect(cache.size()).toBe(0);
        cache.set('a', 200, '{}');
        expect(cache.size()).toBe(1);
        cache.set('b', 201, '{}');
        expect(cache.size()).toBe(2);
    });

    test('size() reflects actual entry count after multiple sets', () => {
        const cache = new IdempotencyCache();
        cache.set('x', 200, 'body-x');
        cache.set('y', 204, 'body-y');
        cache.set('z', 422, 'body-z');
        expect(cache.size()).toBe(3);
    });

    test('insertedAt is captured at set() time using the clock override', () => {
        let clock = 5000;
        const cache = new IdempotencyCache({ now: () => clock });
        cache.set('ts-key', 200, 'body');
        const entry = cache.get('ts-key');
        expect(entry.insertedAt).toBe(5000);
    });
});

// ---------------------------------------------------------------------------
// 2. TTL expiry
// ---------------------------------------------------------------------------

describe('IdempotencyCache — TTL expiry', () => {
    test('entry is accessible before TTL elapses', () => {
        let clock = 0;
        const cache = new IdempotencyCache({ ttlMs: 1000, now: () => clock });
        cache.set('key1', 200, '{"ok":1}');
        clock = 999;
        expect(cache.get('key1')).not.toBeNull();
    });

    test('entry is still live at exactly ttlMs (boundary: strict >)', () => {
        let clock = 0;
        const cache = new IdempotencyCache({ ttlMs: 1000, now: () => clock });
        cache.set('key1', 200, '{"ok":1}');
        clock = 1000;
        // now() - insertedAt = 1000 which is NOT > 1000, so still live
        expect(cache.get('key1')).not.toBeNull();
    });

    test('entry returns null one ms after TTL elapses', () => {
        let clock = 0;
        const cache = new IdempotencyCache({ ttlMs: 1000, now: () => clock });
        cache.set('key1', 200, '{"ok":1}');
        clock = 1001;
        expect(cache.get('key1')).toBeNull();
    });

    test('expired entry is removed from cache (size decreases)', () => {
        let clock = 0;
        const cache = new IdempotencyCache({ ttlMs: 500, now: () => clock });
        cache.set('expiring', 200, 'body');
        expect(cache.size()).toBe(1);
        clock = 501; // past TTL
        cache.get('expiring'); // triggers deletion
        expect(cache.size()).toBe(0);
    });

    test('getting a non-expired entry while another is expired does not cross-evict', () => {
        let clock = 0;
        const cache = new IdempotencyCache({ ttlMs: 500, now: () => clock });
        cache.set('short', 200, 'gone-soon');
        clock = 200;
        cache.set('long', 200, 'stays');
        clock = 501; // short is expired, long is not (200+300 = 500 elapsed, not > 500)
        // Accessing 'long' should work
        const longEntry = cache.get('long');
        expect(longEntry).not.toBeNull();
        expect(longEntry.body).toBe('stays');
        // Accessing 'short' should evict it
        expect(cache.get('short')).toBeNull();
        expect(cache.size()).toBe(1);
    });
});

// ---------------------------------------------------------------------------
// 3. LRU eviction on capacity
// ---------------------------------------------------------------------------

describe('IdempotencyCache — LRU eviction on capacity', () => {
    test('inserting beyond maxEntries evicts the oldest entry', () => {
        const cache = new IdempotencyCache({ maxEntries: 3, ttlMs: 9999999 });
        cache.set('first', 200, 'first-body');
        cache.set('second', 200, 'second-body');
        cache.set('third', 200, 'third-body');
        // At capacity — inserting a 4th evicts 'first'
        cache.set('fourth', 200, 'fourth-body');
        expect(cache.get('first')).toBeNull();
    });

    test('the 3 most recently inserted entries survive after eviction', () => {
        const cache = new IdempotencyCache({ maxEntries: 3, ttlMs: 9999999 });
        cache.set('first', 200, 'first-body');
        cache.set('second', 200, 'second-body');
        cache.set('third', 200, 'third-body');
        cache.set('fourth', 200, 'fourth-body');
        expect(cache.get('second')).not.toBeNull();
        expect(cache.get('third')).not.toBeNull();
        expect(cache.get('fourth')).not.toBeNull();
    });

    test('size stays at maxEntries after eviction', () => {
        const cache = new IdempotencyCache({ maxEntries: 3, ttlMs: 9999999 });
        cache.set('a', 200, 'a');
        cache.set('b', 200, 'b');
        cache.set('c', 200, 'c');
        cache.set('d', 200, 'd'); // evicts 'a'
        expect(cache.size()).toBe(3);
    });

    test('multiple overflows evict in insertion order', () => {
        const cache = new IdempotencyCache({ maxEntries: 2, ttlMs: 9999999 });
        cache.set('alpha', 200, 'alpha');
        cache.set('beta', 200, 'beta');
        cache.set('gamma', 200, 'gamma'); // evicts alpha
        cache.set('delta', 200, 'delta'); // evicts beta
        expect(cache.get('alpha')).toBeNull();
        expect(cache.get('beta')).toBeNull();
        expect(cache.get('gamma')).not.toBeNull();
        expect(cache.get('delta')).not.toBeNull();
        expect(cache.size()).toBe(2);
    });
});

// ---------------------------------------------------------------------------
// 4. Clock override for tests
// ---------------------------------------------------------------------------

describe('IdempotencyCache — clock override', () => {
    test('now() override controls insertedAt and expiry', () => {
        let clock = 0;
        const cache = new IdempotencyCache({ maxEntries: 10, ttlMs: 1000, now: () => clock });
        cache.set('key1', 200, '{"ok":1}');
        clock = 999;
        expect(cache.get('key1')).not.toBeNull();  // not yet expired
        clock = 1000;
        expect(cache.get('key1')).not.toBeNull();  // exactly at TTL — still live (strict >)
        clock = 1001;
        expect(cache.get('key1')).toBeNull();       // one ms past TTL — expired
    });

    test('multiple keys each expire relative to their own insertedAt', () => {
        let clock = 0;
        const cache = new IdempotencyCache({ ttlMs: 100, now: () => clock });
        cache.set('early', 200, 'early');
        clock = 50;
        cache.set('late', 200, 'late');
        clock = 101; // early expired (101 > 100), late is not (51 ≤ 100)
        expect(cache.get('early')).toBeNull();
        expect(cache.get('late')).not.toBeNull();
    });
});

// ---------------------------------------------------------------------------
// 5. Concurrent-style (sequential) set/get
// ---------------------------------------------------------------------------

describe('IdempotencyCache — sequential overwrite and isolation', () => {
    test('second set on same key overwrites and moves to end of insertion order', () => {
        const cache = new IdempotencyCache({ maxEntries: 2, ttlMs: 9999999 });
        cache.set('shared', 200, 'first-value');
        cache.set('other', 201, 'other-value');
        // Re-set 'shared' — it moves to end, so 'other' is now oldest
        cache.set('shared', 202, 'second-value');
        // Adding a 4th entry (maxEntries=2) evicts oldest, which should now be 'other'
        cache.set('new', 200, 'new-value');
        expect(cache.get('other')).toBeNull();    // evicted
        expect(cache.get('shared')).not.toBeNull(); // survived (was re-set last)
        expect(cache.get('shared').status).toBe(202);
        expect(cache.get('shared').body).toBe('second-value');
    });

    test('second set on same key replaces status and body', () => {
        const cache = new IdempotencyCache({ ttlMs: 9999999 });
        cache.set('key', 200, 'original');
        cache.set('key', 409, 'overwritten');
        const entry = cache.get('key');
        expect(entry.status).toBe(409);
        expect(entry.body).toBe('overwritten');
    });

    test('re-setting same key does not grow size beyond 1', () => {
        const cache = new IdempotencyCache();
        cache.set('dup', 200, 'v1');
        cache.set('dup', 200, 'v2');
        expect(cache.size()).toBe(1);
    });

    test('different keys do not interfere with each other', () => {
        const cache = new IdempotencyCache();
        cache.set('key-a', 200, 'body-a');
        cache.set('key-b', 404, 'body-b');
        const a = cache.get('key-a');
        const b = cache.get('key-b');
        expect(a.status).toBe(200);
        expect(a.body).toBe('body-a');
        expect(b.status).toBe(404);
        expect(b.body).toBe('body-b');
    });
});

// ---------------------------------------------------------------------------
// 6. Edge cases
// ---------------------------------------------------------------------------

describe('IdempotencyCache — edge cases', () => {
    test('empty string key is accepted and round-trips correctly', () => {
        const cache = new IdempotencyCache({ ttlMs: 9999999 });
        cache.set('', 200, 'empty-key-body');
        const entry = cache.get('');
        expect(entry).not.toBeNull();
        expect(entry.body).toBe('empty-key-body');
    });

    test('integer status codes round-trip exactly (100, 201, 409, 500)', () => {
        const cache = new IdempotencyCache({ ttlMs: 9999999 });
        for (const status of [100, 201, 409, 500]) {
            cache.set(`s${status}`, status, `body-${status}`);
            expect(cache.get(`s${status}`).status).toBe(status);
        }
    });

    test('unicode body round-trips exactly', () => {
        const cache = new IdempotencyCache({ ttlMs: 9999999 });
        const unicode = '{"msg":"héllo wörld 🌍 中文"}';
        cache.set('uni', 200, unicode);
        expect(cache.get('uni').body).toBe(unicode);
    });

    test('clear() empties the cache', () => {
        const cache = new IdempotencyCache({ ttlMs: 9999999 });
        cache.set('a', 200, 'a');
        cache.set('b', 200, 'b');
        cache.clear();
        expect(cache.size()).toBe(0);
        expect(cache.get('a')).toBeNull();
        expect(cache.get('b')).toBeNull();
    });

    test('default options (no opts) produce a working cache', () => {
        const cache = new IdempotencyCache();
        cache.set('default-test', 200, 'works');
        expect(cache.get('default-test')).not.toBeNull();
        expect(cache.size()).toBe(1);
    });
});
