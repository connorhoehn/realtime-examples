// src/realtime-fanout/call/documentCallWiring.ts
//
// Gateway glue for in-document calls (docs/design/document-calls/SPEC.md §4.2
// and §4.3). The library CallService owns the protocol; these three pieces
// connect it to what only the gateway has:
//
//   adaptMetaRedis        node-redis v4 client → the lowercase surface
//                         RedisDocumentCallMetaStore calls (hgetall/hset/…).
//                         v4 only has camelCase (hGetAll/hSet); passing the raw
//                         client throws on the first write.
//   makeIsClientAlive     "is this socket provably dead?" for the sweep
//                         leader's roster prune: `websocket:client:<c>:node`
//                         names the serving node, `websocket:node:<id>:heartbeat`
//                         (90 s TTL) says whether that node is alive.
//   makeOfflineInviteNotifier
//                         an invitee with no connected client gets a
//                         NotificationService entry (`notif:list:<uid>`, 30 d),
//                         replayed as `notification:bulk-update` on next connect.

import type { DocumentCallMetaRedis, DocumentCallOfflineInvite } from '@connorhoehn/realtime-modules/call';

type AnyRedis = Record<string, any>;

function pick(r: AnyRedis, ...names: string[]): (...args: any[]) => Promise<any> {
    for (const n of names) {
        if (typeof r[n] === 'function') return r[n].bind(r);
    }
    return () => Promise.reject(new Error(`redis client has none of ${names.join('/')}`));
}

/** Lowercase meta-store surface over either node-redis v4 or ioredis. */
export function adaptMetaRedis(client: AnyRedis): DocumentCallMetaRedis {
    const hGetAll = pick(client, 'hGetAll', 'hgetall');
    const hSet = pick(client, 'hSet', 'hset');
    const hGet = pick(client, 'hGet', 'hget');
    const hDel = pick(client, 'hDel', 'hdel');
    const sAdd = pick(client, 'sAdd', 'sadd');
    const sRem = pick(client, 'sRem', 'srem');
    const sMembers = pick(client, 'sMembers', 'smembers');
    const del = pick(client, 'del', 'DEL');
    const expire = pick(client, 'expire', 'EXPIRE');
    return {
        hgetall: async (key) => (await hGetAll(key)) ?? {},
        hset: (key, field, value) => hSet(key, field, value),
        hget: async (key, field) => (await hGet(key, field)) ?? null,
        // node-redis v4 takes arrays for variadic members; ioredis takes spread.
        hdel: (key, ...fields) => hDel(key, fields),
        sadd: (key, ...members) => sAdd(key, members),
        srem: (key, ...members) => sRem(key, members),
        smembers: async (key) => (await sMembers(key)) ?? [],
        del: (...keys) => del(keys),
        expire: (key, seconds) => expire(key, seconds),
    };
}

export interface IsClientAliveDeps {
    redis: AnyRedis | null;
    /** This replica's node id. */
    nodeId: string;
    /** Is the socket connected to THIS replica? */
    isLocalClient: (clientId: string) => boolean;
}

/**
 * False only when the client is provably dead: its node key is gone (clean
 * disconnect or reaped), it names this node but the socket is not here, or
 * it names a node whose heartbeat has expired. Any Redis error answers true —
 * a blip must never prune a live roster.
 */
export function makeIsClientAlive(deps: IsClientAliveDeps): (clientId: string) => Promise<boolean> {
    return async (clientId: string) => {
        if (deps.isLocalClient(clientId)) return true;
        if (!deps.redis) return true;
        try {
            const get = pick(deps.redis, 'get', 'GET');
            const exists = pick(deps.redis, 'exists', 'EXISTS');
            const nodeId = await get(`websocket:client:${clientId}:node`);
            if (!nodeId) return false;
            if (nodeId === deps.nodeId) return false;
            return Number(await exists(`websocket:node:${nodeId}:heartbeat`)) > 0;
        } catch {
            return true;
        }
    };
}

export interface NotifierLike {
    notifyUser(userId: string, input: {
        type: string; title: string; body?: string; payload?: Record<string, unknown>;
        action?: { label: string; href?: string };
    }): Promise<unknown>;
}

/** The invite link: the host document with the call to join (SPEC §5.2). */
export function documentCallLink(documentId: string, callId: string): string {
    return `/documents/${encodeURIComponent(documentId)}?call=${encodeURIComponent(callId)}`;
}

export function makeOfflineInviteNotifier(deps: {
    /** Late-bound: NotificationService is constructed after CallService. */
    getNotificationService: () => NotifierLike | null | undefined;
    logger?: { warn?: (m: string, x?: unknown) => void };
}): (targetUserId: string, invite: DocumentCallOfflineInvite) => Promise<void> {
    return async (targetUserId, invite) => {
        const svc = deps.getNotificationService();
        if (!svc || typeof svc.notifyUser !== 'function') {
            deps.logger?.warn?.('[document-call] offline invite dropped: no notification service', { targetUserId, callId: invite.callId });
            return;
        }
        const link = documentCallLink(invite.documentId, invite.callId);
        const who = invite.callerName || 'Someone';
        await svc.notifyUser(targetUserId, {
            type: 'document-call-invite',
            title: `${who} invited you to ${invite.title || 'a review'}`,
            ...(invite.message ? { body: invite.message } : {}),
            payload: {
                kind: 'document-call-invite',
                callId: invite.callId,
                documentId: invite.documentId,
                documentIds: invite.documentIds,
                callerId: invite.callerId,
                media: invite.media,
                title: invite.title,
                link,
            },
            action: { label: 'Join call', href: link },
        });
    };
}

// ---------------------------------------------------------------------------
// Platform-api roster: a tab closed without Leave never calls PA's
// /sessions/:id/end, so the row stayed `active` until PA's stale-session
// reaper (~5 min+) and the document head offered "Join · 1" into an empty
// call. The gateway saw the socket drop; after RM's rejoin grace it reports
// the person gone, and when the call empties it reports the call over.
// ---------------------------------------------------------------------------

export interface DocumentCallPlatformReporter {
    left(lobbyName: string, sessionId: string, userId: string): Promise<void>;
    ended(lobbyName: string, sessionId: string, reason: string): Promise<void>;
}

export function makePlatformDocumentCallReporter(opts: {
    baseUrl: string;
    secret?: string;
    serviceId?: string;
    fetchImpl?: typeof fetch;
    logger?: { info?: (m: string, x?: unknown) => void; warn?: (m: string, x?: unknown) => void };
}): DocumentCallPlatformReporter {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { signEnvelope, SERVICE_AUTH_HEADER } = require('@connorhoehn/service-runtime');
    const base = opts.baseUrl.replace(/\/+$/, '');
    const secret = opts.secret ?? (process.env.SERVICE_AUTH_SECRET || '').trim();
    const serviceId = opts.serviceId ?? ((process.env.SERVICE_AUTH_SERVICE_ID || '').trim() || 'realtime-examples');
    const doFetch = opts.fetchImpl ?? fetch;
    const post = async (path: string, body: Record<string, string>): Promise<void> => {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const headers: Record<string, string> = { 'Content-Type': 'application/json' };
                if (secret) headers[SERVICE_AUTH_HEADER] = signEnvelope(body, { secret, serviceId });
                const res = await doFetch(`${base}/internal/video-sessions/${path}`, {
                    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(3000),
                });
                if (res.ok || (res.status >= 400 && res.status < 500)) {
                    if (!res.ok) opts.logger?.warn?.(`[document-call] platform ${path} refused ${res.status}`, body);
                    else opts.logger?.info?.(`[document-call] platform ${path}`, body);
                    return;
                }
            } catch (err: any) {
                if (attempt === 1) opts.logger?.warn?.(`[document-call] platform ${path} failed: ${err?.message ?? err}`, body);
            }
        }
    };
    return {
        left: (lobbyName, sessionId, userId) => post('leave', { lobbyName, sessionId, userId }),
        ended: (lobbyName, sessionId, reason) => post('end', { lobbyName, sessionId, reason }),
    };
}
