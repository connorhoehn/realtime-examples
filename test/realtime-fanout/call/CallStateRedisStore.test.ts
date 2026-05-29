// test/realtime-fanout/call/CallStateRedisStore.test.ts
//
// PR-W2.1 (completion) — unit tests for the new explicit write-through
// methods on RedisCallStateStore:
//   - setCall(callId, state, ttlSec)            — HSET + SADD + EXPIRE
//   - addClientToCall(clientId, callId, ttlSec) — SADD + EXPIRE
//   - removeClientFromCall(clientId, callId)    — SREM
//   - getCallsForClient(clientId)               — SMEMBERS
//
// Plus a round-trip assertion: setCall → getCall returns the same view,
// and addClientToCall → getCallsForClient surfaces the edge.
//
// Uses the same fake-redis stub as call-state-store-hsetnx.test.ts.

'use strict';

import {
    RedisCallStateStore,
    type CallStateRedis,
    type ActiveCallStateView,
} from '../../../src/realtime-fanout/call/CallStateStore';

interface Hash { [field: string]: string; }

function makeFakeRedis(): CallStateRedis & {
    hashes: Record<string, Hash>;
    sets: Record<string, Set<string>>;
    expireCalls: Array<[string, number]>;
} {
    const hashes: Record<string, Hash> = {};
    const sets: Record<string, Set<string>> = {};
    const expireCalls: Array<[string, number]> = [];

    const redis = {
        hashes,
        sets,
        expireCalls,
        async hset(key: string, field: string, value: string) {
            hashes[key] = hashes[key] ?? {};
            hashes[key][field] = value;
            return 1;
        },
        async hSet(key: string, field: string, value: string) {
            hashes[key] = hashes[key] ?? {};
            hashes[key][field] = value;
            return 1;
        },
        async hSetNX(key: string, field: string, value: string): Promise<number> {
            hashes[key] = hashes[key] ?? {};
            if (Object.prototype.hasOwnProperty.call(hashes[key], field)) return 0;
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
            for (const k of keys) {
                if (delete hashes[k]) n++;
                if (delete (sets as any)[k]) n++;
            }
            return n;
        },
        async expire(key: string, seconds: number) {
            expireCalls.push([key, seconds]);
            return 1;
        },
    };
    return redis;
}

describe('RedisCallStateStore — PR-W2.1 explicit write-through methods', () => {
    test('setCall writes hash + participants set + per-client reverse-index, all with TTL', async () => {
        const redis = makeFakeRedis();
        const store = new RedisCallStateStore(redis);

        const state: ActiveCallStateView = {
            callerId: 'u-alice',
            lobbyName: 'lobby-room-42',
            targetUserIds: ['u-bob', 'u-carol'],
            participantClientIds: ['client-alice', 'client-bob'],
            invitedAt: 1716941234567,
            callerName: 'Alice Acceptance',
        };

        await store.setCall('c-set-1', state, 60);

        // Hash content.
        expect(redis.hashes['call:active:c-set-1']).toMatchObject({
            callerId: 'u-alice',
            lobbyName: 'lobby-room-42',
            targetUserIds: JSON.stringify(['u-bob', 'u-carol']),
            invitedAt: '1716941234567',
            callerName: 'Alice Acceptance',
        });

        // Participants set.
        expect(redis.sets['call:active:c-set-1:participants']).toEqual(
            new Set(['client-alice', 'client-bob']),
        );

        // Per-client reverse-index sets.
        expect(redis.sets['client:calls:client-alice']).toEqual(new Set(['c-set-1']));
        expect(redis.sets['client:calls:client-bob']).toEqual(new Set(['c-set-1']));

        // TTL fired on every key.
        const expiredKeys = new Set(redis.expireCalls.map(([k]) => k));
        expect(expiredKeys.has('call:active:c-set-1')).toBe(true);
        expect(expiredKeys.has('call:active:c-set-1:participants')).toBe(true);
        expect(expiredKeys.has('client:calls:client-alice')).toBe(true);
        expect(expiredKeys.has('client:calls:client-bob')).toBe(true);
        // All TTLs are the requested 60s.
        for (const [, sec] of redis.expireCalls) expect(sec).toBe(60);
    });

    test('setCall → getCall round-trip preserves callerId/lobby/participants/invitedAt/callerName', async () => {
        const redis = makeFakeRedis();
        const store = new RedisCallStateStore(redis);

        const state: ActiveCallStateView = {
            callerId: 'u-alice',
            lobbyName: 'lobby-roundtrip',
            targetUserIds: ['u-bob'],
            participantClientIds: ['client-alice'],
            invitedAt: 1717000000000,
            callerName: 'Round Trip',
        };

        await store.setCall('c-rt', state, 60);
        const view = await store.getCall('c-rt');

        expect(view).not.toBeNull();
        expect(view!.callerId).toBe('u-alice');
        expect(view!.lobbyName).toBe('lobby-roundtrip');
        expect(view!.targetUserIds).toEqual(['u-bob']);
        expect(view!.participantClientIds).toEqual(['client-alice']);
        expect(view!.invitedAt).toBe(1717000000000);
        expect(view!.callerName).toBe('Round Trip');
    });

    test('addClientToCall + getCallsForClient round-trip', async () => {
        const redis = makeFakeRedis();
        const store = new RedisCallStateStore(redis);

        await store.addClientToCall('client-bob', 'c-add-1', 60);
        await store.addClientToCall('client-bob', 'c-add-2', 60);
        await store.addClientToCall('client-bob', 'c-add-2', 60); // idempotent

        const calls = await store.getCallsForClient('client-bob');
        expect(new Set(calls)).toEqual(new Set(['c-add-1', 'c-add-2']));

        // TTL refreshed on every add.
        const expires = redis.expireCalls.filter(([k]) => k === 'client:calls:client-bob');
        expect(expires.length).toBeGreaterThanOrEqual(3);
    });

    test('removeClientFromCall drops the edge but leaves siblings intact', async () => {
        const redis = makeFakeRedis();
        const store = new RedisCallStateStore(redis);

        await store.addClientToCall('client-bob', 'c-rm-1', 60);
        await store.addClientToCall('client-bob', 'c-rm-2', 60);

        await store.removeClientFromCall('client-bob', 'c-rm-1');

        const calls = await store.getCallsForClient('client-bob');
        expect(calls).toEqual(['c-rm-2']);
    });

    test('removeClientFromCall is idempotent (no error when edge missing)', async () => {
        const redis = makeFakeRedis();
        const store = new RedisCallStateStore(redis);

        await expect(
            store.removeClientFromCall('client-ghost', 'c-never-existed'),
        ).resolves.toBeUndefined();
    });

    test('getCallsForClient returns [] for unknown clientId', async () => {
        const redis = makeFakeRedis();
        const store = new RedisCallStateStore(redis);
        const calls = await store.getCallsForClient('client-nope');
        expect(calls).toEqual([]);
    });

    test('forgetCall cleans the hash + participants set + per-client reverse-index entries', async () => {
        const redis = makeFakeRedis();
        const store = new RedisCallStateStore(redis);

        await store.setCall('c-forget', {
            callerId: 'u-alice',
            lobbyName: 'lobby-x',
            targetUserIds: ['u-bob'],
            participantClientIds: ['client-alice', 'client-bob'],
        }, 60);

        await store.forgetCall('c-forget');

        // Hash + participants set deleted.
        expect(redis.hashes['call:active:c-forget']).toBeUndefined();
        expect(redis.sets['call:active:c-forget:participants']).toBeUndefined();
        // Per-client reverse-index entries cleared.
        const aliceCalls = await store.getCallsForClient('client-alice');
        const bobCalls = await store.getCallsForClient('client-bob');
        expect(aliceCalls).toEqual([]);
        expect(bobCalls).toEqual([]);
    });
});
