// test/call-state-store-hsetnx.test.ts
//
// Covers the W11 atomicity contract for RedisCallStateStore.registerParticipant:
// two concurrent registrations against the same callId MUST NOT
// clobber each other's callerId. Implementation uses HSETNX so the
// first-write wins; this test asserts that contract by recording the
// HSETNX/HSET calls a fake redis client receives.

'use strict';

import { RedisCallStateStore, type CallStateRedis } from '../src/realtime-fanout/call/CallStateStore';

interface Hash { [field: string]: string; }

function makeFakeRedis(): CallStateRedis & { hashes: Record<string, Hash>; sets: Record<string, Set<string>>; hsetnxCalls: Array<[string, string, string]> } {
    const hashes: Record<string, Hash> = {};
    const sets: Record<string, Set<string>> = {};
    const hsetnxCalls: Array<[string, string, string]> = [];

    const redis = {
        hashes,
        sets,
        hsetnxCalls,
        async hset(key: string, field: string, value: string) {
            hashes[key] = hashes[key] ?? {};
            hashes[key][field] = value;
            return 1;
        },
        // node-redis v4 capitalised form
        async hSetNX(key: string, field: string, value: string): Promise<number> {
            hsetnxCalls.push([key, field, value]);
            hashes[key] = hashes[key] ?? {};
            if (Object.prototype.hasOwnProperty.call(hashes[key], field)) {
                return 0; // existing field — NOT overwritten
            }
            hashes[key][field] = value;
            return 1;
        },
        async hgetall(key: string): Promise<Record<string, string>> {
            return { ...(hashes[key] ?? {}) };
        },
        async hdel(_key: string, ..._fields: string[]) { return 0; },
        async sadd(key: string, ...members: string[]) {
            sets[key] = sets[key] ?? new Set<string>();
            let added = 0;
            for (const m of members) { if (!sets[key].has(m)) { sets[key].add(m); added++; } }
            return added;
        },
        async srem(key: string, ...members: string[]) {
            const s = sets[key];
            if (!s) return 0;
            let removed = 0;
            for (const m of members) { if (s.delete(m)) removed++; }
            return removed;
        },
        async smembers(key: string): Promise<string[]> {
            return sets[key] ? Array.from(sets[key]) : [];
        },
        async del(...keys: string[]) {
            let n = 0;
            for (const k of keys) { if (delete hashes[k]) n++; if (delete (sets as any)[k]) n++; }
            return n;
        },
        async expire(_key: string, _seconds: number) { return 1; },
    };
    return redis;
}

describe('RedisCallStateStore — HSETNX atomicity', () => {
    test('concurrent registerParticipant for same callId: only first callerId wins', async () => {
        const redis = makeFakeRedis();
        const store = new RedisCallStateStore(redis);

        // Two participants race to register on the same callId. They each
        // bring their own (different!) callerId. With a naive HSET both
        // would clobber each other; with HSETNX the first one wins.
        await Promise.all([
            store.registerParticipant('c1', 'client-a', 'u-hank',  'lobby-x', ['u-carol']),
            store.registerParticipant('c1', 'client-b', 'u-carol', 'lobby-y', ['u-hank']),
        ]);

        // Inspect the stored hash. Whichever caller landed first wins
        // — the second's value is dropped silently by HSETNX.
        const hash = await redis.hgetall('call:active:c1');
        expect(['u-hank', 'u-carol']).toContain(hash.callerId);

        // Sanity: every assignment for callerId went through hSetNX
        // (so a sneak HSET regression would fail this).
        const callerIdAttempts = redis.hsetnxCalls.filter(([_k, f]) => f === 'callerId');
        expect(callerIdAttempts.length).toBe(2);

        // Both participants must still be in the participants set —
        // HSETNX only gates the metadata, not the set membership.
        const participants = await redis.smembers('call:active:c1:participants');
        expect(new Set(participants)).toEqual(new Set(['client-a', 'client-b']));
    });
});
