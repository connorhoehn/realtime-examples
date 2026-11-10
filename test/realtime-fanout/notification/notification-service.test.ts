// test/realtime-fanout/notification/notification-service.test.ts
//
// Unit coverage for the gateway-side NotificationService + its Redis store +
// the /api/notify producer route.
//
// Covers (per the ship spec):
//   1. publish → delivery to a connected user across MULTIPLE tabs
//   2. replay-on-connect (unread bulk-update to the freshly-connected tab)
//   3. markRead echo to the user's other tabs + persistence
//   4. cap / TTL behaviour of the Redis store
//   5. HTTP /api/notify route (body validation + dispatch; auth is wrapped
//      by requireServiceAuthRawHttp in server.ts and is exercised there)
//
// Wire-contract assertions are EXACT — frame shapes must match
// realtime-modules/src/client/useNotifications.ts:9-21.

'use strict';

import { EventEmitter } from 'events';
import { NotificationService } from '../../../src/realtime-fanout/notification/NotificationService';
import { RedisNotificationStore } from '../../../src/realtime-fanout/notification/RedisNotificationStore';
import {
    handleNotifyRoute,
    isNotifyRoute,
} from '../../../src/realtime-fanout/notification/notify-route';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

const noopLogger = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
};

interface ZMember { score: number; value: string; }

/** Fake node-redis (v4) supporting the ZSET + HASH ops the store uses. */
function makeFakeRedis() {
    const zsets: Record<string, ZMember[]> = {};
    const hashes: Record<string, Record<string, string>> = {};
    const expireCalls: Array<[string, number]> = [];

    function sort(key: string) {
        zsets[key].sort((a, b) => (a.score - b.score) || a.value.localeCompare(b.value));
    }

    return {
        zsets,
        hashes,
        expireCalls,
        async zAdd(key: string, member: { score: number; value: string }) {
            zsets[key] = zsets[key] ?? [];
            // Replace existing member with the same value (ZSET semantics).
            const existing = zsets[key].findIndex((m) => m.value === member.value);
            if (existing >= 0) zsets[key][existing] = member;
            else zsets[key].push(member);
            sort(key);
            return 1;
        },
        async zRange(key: string, start: number, stop: number): Promise<string[]> {
            const arr = zsets[key] ?? [];
            const norm = (i: number) => (i < 0 ? arr.length + i : i);
            const s = norm(start);
            const e = norm(stop);
            return arr.slice(s, e + 1).map((m) => m.value);
        },
        async zCard(key: string) {
            return (zsets[key] ?? []).length;
        },
        async zRemRangeByRank(key: string, start: number, stop: number) {
            const arr = zsets[key] ?? [];
            const norm = (i: number) => (i < 0 ? arr.length + i : i);
            const s = norm(start);
            const e = norm(stop);
            if (s > e) return 0;
            const removed = arr.splice(s, e - s + 1);
            return removed.length;
        },
        async hSet(key: string, field: string, value: string) {
            hashes[key] = hashes[key] ?? {};
            const had = Object.prototype.hasOwnProperty.call(hashes[key], field);
            hashes[key][field] = value;
            return had ? 0 : 1;
        },
        async hGetAll(key: string): Promise<Record<string, string>> {
            return { ...(hashes[key] ?? {}) };
        },
        async expire(key: string, seconds: number) {
            expireCalls.push([key, seconds]);
            return 1;
        },
        async del(key: string) {
            delete zsets[key];
            delete hashes[key];
            return 1;
        },
    };
}

/**
 * Fake MessageRouter: a registry of clientId→userId, and a per-client capture
 * of every frame sent. Mirrors the seam NotificationService depends on.
 */
function makeFakeRouter() {
    const clients = new Map<string, string>(); // clientId -> userId
    const sent = new Map<string, any[]>(); // clientId -> frames[]
    const dead = new Set<string>(); // clientIds reported as dead-local

    return {
        clients,
        sent,
        dead,
        register(clientId: string, userId: string) {
            clients.set(clientId, userId);
        },
        framesFor(clientId: string): any[] {
            return sent.get(clientId) ?? [];
        },
        // --- router contract ---
        getClientsByUserId(userIds: string[], _exclude: string) {
            const want = new Set(userIds);
            const out: Array<{ clientId: string; userId: string }> = [];
            for (const [clientId, userId] of clients) {
                if (want.has(userId)) out.push({ clientId, userId });
            }
            return out;
        },
        getUserIdForClient(clientId: string): string | null {
            return clients.get(clientId) ?? null;
        },
        isClientLive(clientId: string): boolean | null {
            if (dead.has(clientId)) return false;
            return clients.has(clientId) ? true : null;
        },
        async sendToClient(clientId: string, message: any) {
            const arr = sent.get(clientId) ?? [];
            arr.push(message);
            sent.set(clientId, arr);
            return true;
        },
    };
}

// ---------------------------------------------------------------------------
// 1. publish → multi-tab delivery + EXACT frame shape
// ---------------------------------------------------------------------------

describe('NotificationService.notifyUser — delivery', () => {
    test('delivers notification:new to ALL of a user\'s connected tabs with the exact wire shape', async () => {
        const redis = makeFakeRedis();
        const router = makeFakeRouter();
        router.register('tab-a', 'u-alice');
        router.register('tab-b', 'u-alice');
        router.register('tab-other', 'u-bob'); // different user — must NOT receive

        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: redis as any });

        const { record, delivered } = await svc.notifyUser('u-alice', {
            type: 'mention',
            title: 'You were mentioned',
            body: 'in #general',
            channel: 'general',
            action: { label: 'View', href: '/c/general' },
        });

        expect(delivered).toBe(2);
        expect(record.id).toBeTruthy();
        expect(record.timestamp).toBeTruthy();

        for (const tab of ['tab-a', 'tab-b']) {
            const frames = router.framesFor(tab);
            expect(frames).toHaveLength(1);
            // EXACT shape: { type:'notification:new', service:'notification', payload:{...} }
            expect(frames[0]).toEqual({
                type: 'notification:new',
                service: 'notification',
                payload: expect.objectContaining({
                    id: record.id,
                    type: 'mention',
                    title: 'You were mentioned',
                    body: 'in #general',
                    timestamp: record.timestamp,
                    channel: 'general',
                    action: { label: 'View', href: '/c/general' },
                }),
            });
        }
        // Other user untouched.
        expect(router.framesFor('tab-other')).toHaveLength(0);
    });

    test('generates id + timestamp when the producer omits them', async () => {
        const router = makeFakeRouter();
        router.register('t1', 'u1');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: makeFakeRedis() as any });
        const { record } = await svc.notifyUser('u1', { type: 'system', title: 'Hello' });
        expect(typeof record.id).toBe('string');
        expect(record.id.length).toBeGreaterThan(0);
        expect(() => new Date(record.timestamp).toISOString()).not.toThrow();
    });

    test('skips dead-local tabs but still delivers to live ones', async () => {
        const router = makeFakeRouter();
        router.register('live', 'u1');
        router.register('zombie', 'u1');
        router.dead.add('zombie');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: makeFakeRedis() as any });
        const { delivered } = await svc.notifyUser('u1', { type: 'system', title: 'Hi' });
        expect(delivered).toBe(1);
        expect(router.framesFor('live')).toHaveLength(1);
        expect(router.framesFor('zombie')).toHaveLength(0);
    });

    test('persists every published notification to Redis', async () => {
        const redis = makeFakeRedis();
        const router = makeFakeRouter();
        router.register('t', 'u-pers');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: redis as any });
        await svc.notifyUser('u-pers', { type: 'system', title: 'one' });
        await svc.notifyUser('u-pers', { type: 'system', title: 'two' });
        expect(redis.zsets['notif:list:u-pers']).toHaveLength(2);
    });
});

// ---------------------------------------------------------------------------
// 2. replay-on-connect
// ---------------------------------------------------------------------------

describe('NotificationService.replayUnreadForUser — replay-on-connect', () => {
    test('sends a bulk-update of UNREAD notifications to only the connecting tab', async () => {
        const redis = makeFakeRedis();
        const router = makeFakeRouter();
        router.register('old-tab', 'u-r');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: redis as any });

        // Seed three; mark one read. Explicit timestamps: same-millisecond
        // records tie-break lexically by member string (= random uuid) in
        // the ZSET, which made the oldest-first assertion below flaky.
        const a = await svc.notifyUser('u-r', { type: 'system', title: 'a', timestamp: '2026-08-16T00:00:01.000Z' });
        await svc.notifyUser('u-r', { type: 'system', title: 'b', timestamp: '2026-08-16T00:00:02.000Z' });
        await svc.notifyUser('u-r', { type: 'system', title: 'c', timestamp: '2026-08-16T00:00:03.000Z' });
        const store = new RedisNotificationStore({ redisClient: redis as any, logger: noopLogger });
        await store.markRead('u-r', a.record.id);

        // Clear the notify:new frames captured during seeding so we only
        // assert on the replay fan-out below.
        router.sent.clear();

        // A fresh tab connects.
        router.register('fresh-tab', 'u-r');
        await svc.replayUnreadForUser('fresh-tab', 'u-r');

        const frames = router.framesFor('fresh-tab');
        expect(frames).toHaveLength(1);
        expect(frames[0].type).toBe('notification:bulk-update');
        expect(frames[0].service).toBe('notification');
        const titles = frames[0].payload.notifications.map((n: any) => n.title);
        expect(titles).toEqual(['b', 'c']); // 'a' was read; oldest-first order
        // The already-connected tab does NOT get the replay.
        expect(router.framesFor('old-tab')).toHaveLength(0);
    });

    test('no-op when the user has no unread notifications', async () => {
        const router = makeFakeRouter();
        router.register('fresh', 'u-empty');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: makeFakeRedis() as any });
        await svc.replayUnreadForUser('fresh', 'u-empty');
        expect(router.framesFor('fresh')).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// 3. inbound actions — markRead / markAllRead echo + persistence
// ---------------------------------------------------------------------------

describe('NotificationService.handleAction — markRead / markAllRead', () => {
    test('markRead persists + echoes notification:read to the user\'s OTHER tabs', async () => {
        const redis = makeFakeRedis();
        const router = makeFakeRouter();
        router.register('tab-1', 'u-m');
        router.register('tab-2', 'u-m');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: redis as any });

        const { record } = await svc.notifyUser('u-m', { type: 'system', title: 'x' });
        // clear the notify:new frames so we only assert on the echo
        router.sent.clear();

        // tab-1 marks it read; userId is resolved server-side from the router.
        await svc.handleAction('tab-1', 'markRead', { id: record.id });

        // Echo goes to BOTH tabs (including sender — idempotent on the client).
        const expected = { type: 'notification:read', service: 'notification', payload: { id: record.id } };
        expect(router.framesFor('tab-1')).toContainEqual(expected);
        expect(router.framesFor('tab-2')).toContainEqual(expected);

        // Persisted: read-state hash has the id.
        expect(redis.hashes['notif:read:u-m']).toEqual({ [record.id]: '1' });
    });

    test('markAllRead persists all + echoes one notification:read per id', async () => {
        const redis = makeFakeRedis();
        const router = makeFakeRouter();
        router.register('only-tab', 'u-all');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: redis as any });

        const r1 = await svc.notifyUser('u-all', { type: 'system', title: '1' });
        const r2 = await svc.notifyUser('u-all', { type: 'system', title: '2' });
        router.sent.clear();

        await svc.handleAction('only-tab', 'markAllRead', {});

        const ids = router.framesFor('only-tab')
            .filter((f) => f.type === 'notification:read')
            .map((f) => f.payload.id)
            .sort();
        expect(ids).toEqual([r1.record.id, r2.record.id].sort());
        expect(Object.keys(redis.hashes['notif:read:u-all']).sort()).toEqual([r1.record.id, r2.record.id].sort());
    });

    test('rejects actions when no userId can be resolved (spoof-safe)', async () => {
        const router = makeFakeRouter(); // 'ghost' not registered → getUserIdForClient returns null
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: makeFakeRedis() as any });
        // Even if the client SUPPLIES a userId, the unregistered client can't act.
        await svc.handleAction('ghost', 'markRead', { id: 'n1', userId: 'u-victim' });
        const frames = router.framesFor('ghost');
        // Only an error frame (no notification:read echo).
        expect(frames.some((f) => f.type === 'error')).toBe(true);
        expect(frames.some((f) => f.type === 'notification:read')).toBe(false);
    });

    test('uses the router\'s authoritative userId, not a client-supplied one', async () => {
        const redis = makeFakeRedis();
        const router = makeFakeRouter();
        router.register('attacker-tab', 'u-attacker');
        router.register('victim-tab', 'u-victim');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: redis as any });
        const victimNote = await svc.notifyUser('u-victim', { type: 'system', title: 'secret' });
        router.sent.clear();

        // Attacker tries to mark the victim's notification read by spoofing userId.
        await svc.handleAction('attacker-tab', 'markRead', { id: victimNote.record.id, userId: 'u-victim' });

        // The mark landed on the ATTACKER's own read-state, not the victim's.
        expect(redis.hashes['notif:read:u-victim']).toBeUndefined();
        expect(redis.hashes['notif:read:u-attacker']).toEqual({ [victimNote.record.id]: '1' });
        // Victim tab got no echo.
        expect(router.framesFor('victim-tab')).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// 4. cap + TTL behaviour (Redis store)
// ---------------------------------------------------------------------------

describe('RedisNotificationStore — cap + TTL', () => {
    test('caps the per-user list to maxPerUser, dropping the OLDEST', async () => {
        const redis = makeFakeRedis();
        const store = new RedisNotificationStore({ redisClient: redis as any, logger: noopLogger, maxPerUser: 3 });
        for (let i = 0; i < 5; i++) {
            await store.append('u-cap', {
                id: `n${i}`,
                type: 'system',
                title: `t${i}`,
                timestamp: new Date(2026, 0, 1, 0, 0, i).toISOString(),
            });
        }
        const list = await store.list('u-cap');
        expect(list.map((n) => n.id)).toEqual(['n2', 'n3', 'n4']); // oldest two dropped
    });

    test('refreshes TTL on every write (append + markRead)', async () => {
        const redis = makeFakeRedis();
        const store = new RedisNotificationStore({ redisClient: redis as any, logger: noopLogger, ttlSec: 12345 });
        await store.append('u-ttl', { id: 'n1', type: 'system', title: 't', timestamp: new Date().toISOString() });
        await store.markRead('u-ttl', 'n1');
        const listExpire = redis.expireCalls.find(([k]) => k === 'notif:list:u-ttl');
        const readExpire = redis.expireCalls.find(([k]) => k === 'notif:read:u-ttl');
        expect(listExpire).toEqual(['notif:list:u-ttl', 12345]);
        expect(readExpire).toEqual(['notif:read:u-ttl', 12345]);
    });

    test('list reconciles read-state — read entries carry read:true', async () => {
        const redis = makeFakeRedis();
        const store = new RedisNotificationStore({ redisClient: redis as any, logger: noopLogger });
        await store.append('u', { id: 'a', type: 'system', title: 'a', timestamp: '2026-01-01T00:00:00.000Z' });
        await store.append('u', { id: 'b', type: 'system', title: 'b', timestamp: '2026-01-01T00:00:01.000Z' });
        await store.markRead('u', 'a');
        const list = await store.list('u');
        expect(list.find((n) => n.id === 'a')!.read).toBe(true);
        expect(list.find((n) => n.id === 'b')!.read).toBeUndefined();
        const unread = await store.listUnread('u');
        expect(unread.map((n) => n.id)).toEqual(['b']);
    });

    test('null redis client → store is a no-op (append silent, list empty)', async () => {
        const store = new RedisNotificationStore({ redisClient: null, logger: noopLogger });
        await expect(store.append('u', { id: 'n', type: 'system', title: 't', timestamp: new Date().toISOString() })).resolves.toBeUndefined();
        await expect(store.list('u')).resolves.toEqual([]);
        await expect(store.markAllRead('u')).resolves.toEqual([]);
    });

    test('service still delivers to live tabs when Redis is absent', async () => {
        const router = makeFakeRouter();
        router.register('t', 'u-nostore');
        const svc = new NotificationService({ authorize: () => true, admit: () => true, messageRouter: router as any, logger: noopLogger, redisClient: null });
        const { delivered } = await svc.notifyUser('u-nostore', { type: 'system', title: 'live-only' });
        expect(delivered).toBe(1);
        expect(router.framesFor('t')[0].type).toBe('notification:new');
    });
});

// ---------------------------------------------------------------------------
// 5. HTTP /api/notify route
// ---------------------------------------------------------------------------

class FakeReq extends EventEmitter {
    method: string;
    url: string;
    constructor(method: string, url: string) {
        super();
        this.method = method;
        this.url = url;
    }
    send(body: string) {
        // Emit body on next tick so the handler's listeners are attached.
        setImmediate(() => {
            if (body) this.emit('data', Buffer.from(body));
            this.emit('end');
        });
    }
}

class FakeRes {
    statusCode = 0;
    headers: Record<string, string> = {};
    body = '';
    ended = false;
    writeHead(status: number, headers?: Record<string, string>) {
        this.statusCode = status;
        if (headers) this.headers = { ...this.headers, ...headers };
        return this;
    }
    end(chunk?: string) {
        if (chunk) this.body += chunk;
        this.ended = true;
    }
    json(): any {
        return this.body ? JSON.parse(this.body) : null;
    }
}

describe('POST /api/notify — producer route', () => {
    function makeServiceStub() {
        const calls: Array<{ userId: string; input: any }> = [];
        return {
            calls,
            async notifyUser(userId: string, input: any) {
                calls.push({ userId, input });
                return { record: { id: `id-${calls.length}` }, delivered: 1 };
            },
        };
    }

    test('isNotifyRoute matches POST/OPTIONS /api/notify only', () => {
        expect(isNotifyRoute('POST', '/api/notify')).toBe(true);
        expect(isNotifyRoute('OPTIONS', '/api/notify')).toBe(true);
        expect(isNotifyRoute('GET', '/api/notify')).toBe(false);
        expect(isNotifyRoute('POST', '/api/notifyx')).toBe(false);
    });

    test('valid single-user POST returns 202 and dispatches notifyUser', async () => {
        const service = makeServiceStub();
        const req = new FakeReq('POST', '/api/notify');
        const res = new FakeRes();
        const p = handleNotifyRoute(req as any, res as any, { service: service as any, logger: noopLogger });
        req.send(JSON.stringify({ userId: 'u1', notification: { type: 'mention', title: 'hey' } }));
        await p;
        expect(res.statusCode).toBe(202);
        expect(res.json()).toMatchObject({ accepted: 1, requested: 1 });
        expect(service.calls).toHaveLength(1);
        expect(service.calls[0]).toMatchObject({ userId: 'u1', input: { type: 'mention', title: 'hey' } });
    });

    test('fan-out userIds[] dispatches to each user', async () => {
        const service = makeServiceStub();
        const req = new FakeReq('POST', '/api/notify');
        const res = new FakeRes();
        const p = handleNotifyRoute(req as any, res as any, { service: service as any, logger: noopLogger });
        req.send(JSON.stringify({ userIds: ['a', 'b', 'c'], notification: { title: 'broadcast' } }));
        await p;
        expect(res.statusCode).toBe(202);
        expect(service.calls.map((c) => c.userId)).toEqual(['a', 'b', 'c']);
    });

    test('400 on missing notification.title', async () => {
        const service = makeServiceStub();
        const req = new FakeReq('POST', '/api/notify');
        const res = new FakeRes();
        const p = handleNotifyRoute(req as any, res as any, { service: service as any, logger: noopLogger });
        req.send(JSON.stringify({ userId: 'u1', notification: { type: 'mention' } }));
        await p;
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('INVALID_NOTIFICATION');
        expect(service.calls).toHaveLength(0);
    });

    test('400 on missing user target', async () => {
        const service = makeServiceStub();
        const req = new FakeReq('POST', '/api/notify');
        const res = new FakeRes();
        const p = handleNotifyRoute(req as any, res as any, { service: service as any, logger: noopLogger });
        req.send(JSON.stringify({ notification: { title: 'x' } }));
        await p;
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('MISSING_USER');
    });

    test('400 on invalid JSON', async () => {
        const service = makeServiceStub();
        const req = new FakeReq('POST', '/api/notify');
        const res = new FakeRes();
        const p = handleNotifyRoute(req as any, res as any, { service: service as any, logger: noopLogger });
        req.send('{not json');
        await p;
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('INVALID_JSON');
    });

    test('503 when the notification service is not enabled', async () => {
        const req = new FakeReq('POST', '/api/notify');
        const res = new FakeRes();
        const p = handleNotifyRoute(req as any, res as any, { service: null, logger: noopLogger });
        req.send(JSON.stringify({ userId: 'u1', notification: { title: 'x' } }));
        await p;
        expect(res.statusCode).toBe(503);
    });

    test('OPTIONS preflight returns 204', async () => {
        const service = makeServiceStub();
        const req = new FakeReq('OPTIONS', '/api/notify');
        const res = new FakeRes();
        await handleNotifyRoute(req as any, res as any, { service: service as any, logger: noopLogger });
        expect(res.statusCode).toBe(204);
    });
});

// ---------------------------------------------------------------------------
// 5b. HTTP route auth — the service-auth gate server.ts wraps the route in.
// Proves an unauthenticated request is rejected BEFORE the handler runs.
// ---------------------------------------------------------------------------

describe('POST /api/notify — service-auth gate', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { requireServiceAuthRawHttp } = require('@connorhoehn/service-runtime');

    function makeServiceStub() {
        const calls: any[] = [];
        return {
            calls,
            async notifyUser(userId: string, input: any) {
                calls.push({ userId, input });
                return { record: { id: 'x' }, delivered: 1 };
            },
        };
    }

    test('rejects an unauthenticated request when a secret is configured (handler never runs)', async () => {
        const service = makeServiceStub();
        // Mirror server.ts: wrap handleNotifyRoute in the same gate.
        const guarded = requireServiceAuthRawHttp(
            (gReq: any, gRes: any) => handleNotifyRoute(gReq, gRes, { service: service as any, logger: noopLogger }),
            {
                secret: 'test-secret-padded-to-32-byte-minimum-0123',
                allowedServices: ['platform-api'],
                logger: noopLogger,
                audience: 'realtime-gateway',
                nodeEnv: 'production', // enforce posture
                readBody: async () => '', // no auth envelope present
            },
        );

        const req = new FakeReq('POST', '/api/notify');
        const res = new FakeRes();
        const done = guarded(req as any, res as any);
        req.send(JSON.stringify({ userId: 'u1', notification: { title: 'should not arrive' } }));
        await done;

        // Gate rejected (4xx/5xx) and the producer was never invoked.
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(service.calls).toHaveLength(0);
    });
});
