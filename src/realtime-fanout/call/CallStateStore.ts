// CallStateStore — abstracts the in-memory ActiveCallState Maps from
// CallService so we can plug in a Redis-backed implementation for
// multi-replica safety (W11).
//
// Two implementations:
//   - InMemoryCallStateStore: today's behavior, used in tests + when
//     Redis is unavailable. State per-node, lost on restart.
//   - RedisCallStateStore: state shared across the cluster + survives
//     restart. Per-call hash + per-client set, with TTL safety net.

export interface ActiveCallStateView {
    callerId: string;
    lobbyName: string;
    targetUserIds: string[];
    participantClientIds: string[];
    /**
     * Wall-clock millis when the call's `invite` envelope first registered
     * a participant. Populated lazily by registerParticipant; null when the
     * store didn't capture it (older entries pre-dating this field, or
     * synthetic registrations from tests).
     */
    invitedAt?: number | null;
    /** Optional human-readable caller name captured at invite time. */
    callerName?: string | null;
}

export interface CallStateStore {
    /** Add a participant to a call. Creates the call entry if missing. */
    registerParticipant(
        callId: string,
        clientId: string,
        callerId: string,
        lobbyName: string,
        targetUserIds: string[],
    ): Promise<void>;

    /** Remove one participant. Returns the remaining count post-removal,
     *  or null when the call doesn't exist. */
    removeParticipant(
        callId: string,
        clientId: string,
    ): Promise<{ remaining: number } | null>;

    /** Snapshot of a call's state. Returns null when not active. */
    getCall(callId: string): Promise<ActiveCallStateView | null>;

    /** All callIds this client is a participant of (across the cluster). */
    getCallIdsByClient(clientId: string): Promise<string[]>;

    /** Forget a call entirely. Idempotent. */
    forgetCall(callId: string): Promise<void>;

    /** Diagnostics — counts for /metrics. */
    stats(): Promise<{ activeCalls: number; trackedClients: number }>;

    /**
     * Optional capture of when this call's `invite` registered (millis
     * since epoch) plus the caller's display name (when known). Called
     * once after registerParticipant on `invite`. Implementations that
     * don't track this surface it as a no-op + null/undefined on the
     * getCall view; the resume endpoint then falls back to `now`.
     */
    setInviteMetadata?(
        callId: string,
        meta: { invitedAt?: number; callerName?: string },
    ): Promise<void>;
}

// ---------------------------------------------------------------------------
// In-memory implementation (today's behavior, preserved)
// ---------------------------------------------------------------------------

interface InMemoryActiveCall {
    callerId: string;
    lobbyName: string;
    targetUserIds: string[];
    participantClientIds: Set<string>;
    /** Resume-dialog metadata captured at invite time. */
    invitedAt?: number;
    callerName?: string;
}

export class InMemoryCallStateStore implements CallStateStore {
    private activeCalls = new Map<string, InMemoryActiveCall>();
    private clientToCalls = new Map<string, Set<string>>();

    async registerParticipant(callId: string, clientId: string, callerId: string, lobbyName: string, targetUserIds: string[]): Promise<void> {
        let state = this.activeCalls.get(callId);
        if (!state) {
            state = { callerId, lobbyName, targetUserIds, participantClientIds: new Set() };
            this.activeCalls.set(callId, state);
        }
        state.participantClientIds.add(clientId);
        let calls = this.clientToCalls.get(clientId);
        if (!calls) { calls = new Set(); this.clientToCalls.set(clientId, calls); }
        calls.add(callId);
    }

    async removeParticipant(callId: string, clientId: string): Promise<{ remaining: number } | null> {
        const state = this.activeCalls.get(callId);
        if (!state) return null;
        state.participantClientIds.delete(clientId);
        const calls = this.clientToCalls.get(clientId);
        if (calls) {
            calls.delete(callId);
            if (calls.size === 0) this.clientToCalls.delete(clientId);
        }
        if (state.participantClientIds.size === 0) this.activeCalls.delete(callId);
        return { remaining: state.participantClientIds.size };
    }

    async getCall(callId: string): Promise<ActiveCallStateView | null> {
        const state = this.activeCalls.get(callId);
        if (!state) return null;
        return {
            callerId: state.callerId,
            lobbyName: state.lobbyName,
            targetUserIds: state.targetUserIds,
            participantClientIds: Array.from(state.participantClientIds),
            invitedAt: state.invitedAt ?? null,
            callerName: state.callerName ?? null,
        };
    }

    async getCallIdsByClient(clientId: string): Promise<string[]> {
        const calls = this.clientToCalls.get(clientId);
        return calls ? Array.from(calls) : [];
    }

    async setInviteMetadata(
        callId: string,
        meta: { invitedAt?: number; callerName?: string },
    ): Promise<void> {
        const state = this.activeCalls.get(callId);
        if (!state) return;
        if (typeof meta.invitedAt === 'number') state.invitedAt = meta.invitedAt;
        if (typeof meta.callerName === 'string' && meta.callerName.length) {
            state.callerName = meta.callerName;
        }
    }

    async forgetCall(callId: string): Promise<void> {
        const state = this.activeCalls.get(callId);
        if (!state) return;
        for (const cid of state.participantClientIds) {
            const calls = this.clientToCalls.get(cid);
            if (calls) {
                calls.delete(callId);
                if (calls.size === 0) this.clientToCalls.delete(cid);
            }
        }
        this.activeCalls.delete(callId);
    }

    async stats(): Promise<{ activeCalls: number; trackedClients: number }> {
        return { activeCalls: this.activeCalls.size, trackedClients: this.clientToCalls.size };
    }
}

// ---------------------------------------------------------------------------
// Redis implementation
// ---------------------------------------------------------------------------

// Minimal Redis interface — narrowed to the ops we need so tests can
// pass a stub without dragging in the real client. Matches the
// surface of distributed-core's Redis client wrapper.
export interface CallStateRedis {
    hset(key: string, field: string, value: string): Promise<unknown>;
    hSetNX?(key: string, field: string, value: string): Promise<unknown>;
    hsetnx?(key: string, field: string, value: string): Promise<unknown>;
    hgetall(key: string): Promise<Record<string, string>>;
    hdel(key: string, ...fields: string[]): Promise<unknown>;
    sadd(key: string, ...members: string[]): Promise<unknown>;
    srem(key: string, ...members: string[]): Promise<unknown>;
    smembers(key: string): Promise<string[]>;
    del(...keys: string[]): Promise<unknown>;
    expire(key: string, seconds: number): Promise<unknown>;
}

/**
 * Redis-backed call state. Two key shapes:
 *
 *   call:active:<callId> (hash)
 *     - callerId      (string)
 *     - lobbyName     (string)
 *     - targetUserIds (JSON array)
 *     - participants  (Redis set keyed under call:active:<callId>:participants)
 *
 *   client:calls:<clientId> (set)
 *     - members are callIds this client is a participant of
 *
 * TTL safety net: 4 hours on both keys, refreshed on every write.
 * Beyond that, the call is presumed dead — covers the "node OOM'd
 * without firing handleDisconnect" edge case where state would
 * otherwise leak forever.
 */
const CALL_KEY_PREFIX = 'call:active:';
const CLIENT_KEY_PREFIX = 'client:calls:';
const TTL_SECONDS = 4 * 60 * 60;

export class RedisCallStateStore implements CallStateStore {
    constructor(private redis: CallStateRedis) {}

    private callKey(callId: string): string { return `${CALL_KEY_PREFIX}${callId}`; }
    private participantsKey(callId: string): string { return `${CALL_KEY_PREFIX}${callId}:participants`; }
    private clientKey(clientId: string): string { return `${CLIENT_KEY_PREFIX}${clientId}`; }

    async registerParticipant(callId: string, clientId: string, callerId: string, lobbyName: string, targetUserIds: string[]): Promise<void> {
        const callKey = this.callKey(callId);
        const participantsKey = this.participantsKey(callId);
        const clientKey = this.clientKey(clientId);
        // HSETNX is atomic + only-if-not-exists, so the first-write
        // values for callerId/lobby/targetUserIds win without a
        // racy hgetall→hset compare.
        await this.hsetnx(callKey, 'callerId', callerId);
        await this.hsetnx(callKey, 'lobbyName', lobbyName);
        await this.hsetnx(callKey, 'targetUserIds', JSON.stringify(targetUserIds));
        await this.sadd(participantsKey, clientId);
        await this.sadd(clientKey, callId);
        // Refresh TTLs. Order matters here — set TTL on every key we
        // wrote in this call so a concurrent `removeParticipant` that
        // raced past its own SCARD/DEL window can't leave us with an
        // orphaned key that has no expiry. If another node DEL'd the
        // hash between our HSETNX and EXPIRE, EXPIRE on a missing key
        // is a no-op (returns 0) — the next register attempt will
        // recreate it, and the safety-net 4h TTL kicks in regardless.
        await this.expire(callKey, TTL_SECONDS);
        await this.expire(participantsKey, TTL_SECONDS);
        await this.expire(clientKey, TTL_SECONDS);
    }

    private async hsetnx(key: string, field: string, value: string): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.hSetNX === 'function') return r.hSetNX(key, field, value);
        if (typeof r.hsetnx === 'function') return r.hsetnx(key, field, value);
        throw new Error('CallStateRedis: hSetNX/hsetnx not available on redis client');
    }

    // node-redis v4 uses camelCase (sAdd/sRem/sMembers/hGetAll); ioredis +
    // distributed-core's wrapper use snake_case (sadd/srem/...). Probe both
    // so the same store works against either client without injection plumbing.
    private async sadd(key: string, member: string): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.sAdd === 'function') return r.sAdd(key, member);
        if (typeof r.sadd === 'function') return r.sadd(key, member);
        throw new Error('CallStateRedis: sAdd/sadd not available on redis client');
    }
    private async srem(key: string, member: string): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.sRem === 'function') return r.sRem(key, member);
        if (typeof r.srem === 'function') return r.srem(key, member);
        throw new Error('CallStateRedis: sRem/srem not available on redis client');
    }
    private async smembers(key: string): Promise<string[]> {
        const r: any = this.redis as any;
        if (typeof r.sMembers === 'function') return r.sMembers(key);
        if (typeof r.smembers === 'function') return r.smembers(key);
        throw new Error('CallStateRedis: sMembers/smembers not available on redis client');
    }
    private async hgetall(key: string): Promise<Record<string, string>> {
        const r: any = this.redis as any;
        if (typeof r.hGetAll === 'function') return r.hGetAll(key);
        if (typeof r.hgetall === 'function') return r.hgetall(key);
        throw new Error('CallStateRedis: hGetAll/hgetall not available on redis client');
    }
    private async del(...keys: string[]): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.del === 'function') return r.del(...keys);
        if (typeof r.unlink === 'function') return r.unlink(...keys);
        throw new Error('CallStateRedis: del/unlink not available on redis client');
    }
    private async expire(key: string, seconds: number): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.expire === 'function') return r.expire(key, seconds);
        throw new Error('CallStateRedis: expire not available on redis client');
    }

    async removeParticipant(callId: string, clientId: string): Promise<{ remaining: number } | null> {
        const callKey = this.callKey(callId);
        const participantsKey = this.participantsKey(callId);
        const clientKey = this.clientKey(clientId);
        const existing = await this.hgetall(callKey);
        if (!existing || !existing.callerId) return null;
        await this.srem(participantsKey, clientId);
        await this.srem(clientKey, callId);
        const remainingMembers = await this.smembers(participantsKey);
        const remaining = remainingMembers.length;
        if (remaining === 0) {
            // Race-safety re-check: between the SREM above and the DEL
            // below another node could SADD a new participant. Without
            // this second read we'd nuke a call that just got a fresh
            // member, leaving a phantom entry in their clientKey. The
            // re-check narrows the race; the safety-net 4h TTL closes
            // anything we still get wrong.
            const recheck = await this.smembers(participantsKey);
            if (recheck.length === 0) {
                await this.del(callKey, participantsKey);
            } else {
                // Peer rejoined mid-removal — keep the call alive and
                // bump TTL so the new participant's expire wins.
                await this.expire(callKey, TTL_SECONDS);
                await this.expire(participantsKey, TTL_SECONDS);
            }
        } else {
            // Partial removal — refresh TTL on the surviving keys so a
            // long call (multi-hour support session) doesn't get reaped
            // mid-conversation just because everyone is reading rather
            // than churning membership.
            await this.expire(callKey, TTL_SECONDS);
            await this.expire(participantsKey, TTL_SECONDS);
        }
        return { remaining };
    }

    async getCall(callId: string): Promise<ActiveCallStateView | null> {
        const callKey = this.callKey(callId);
        const participantsKey = this.participantsKey(callId);
        const hash = await this.hgetall(callKey);
        if (!hash || !hash.callerId) return null;
        const participantClientIds = await this.smembers(participantsKey);
        let targetUserIds: string[] = [];
        try { targetUserIds = JSON.parse(hash.targetUserIds || '[]'); } catch { /* */ }
        // Bump TTL on read. Long calls (multi-hour) frequently have no
        // membership churn — only metadata reads — and would otherwise
        // be evicted by the 4h safety-net while users are still on
        // them. Best-effort: a failed EXPIRE shouldn't block the read.
        try {
            await this.expire(callKey, TTL_SECONDS);
            await this.expire(participantsKey, TTL_SECONDS);
        } catch { /* */ }
        // invitedAt was written by setInviteMetadata; legacy entries
        // pre-dating the field write absent.
        let invitedAt: number | null = null;
        if (typeof hash.invitedAt === 'string' && hash.invitedAt.length) {
            const parsed = Number.parseInt(hash.invitedAt, 10);
            if (Number.isFinite(parsed)) invitedAt = parsed;
        }
        const callerName = typeof hash.callerName === 'string' && hash.callerName.length
            ? hash.callerName
            : null;
        return {
            callerId: hash.callerId,
            lobbyName: hash.lobbyName ?? '',
            targetUserIds,
            participantClientIds,
            invitedAt,
            callerName,
        };
    }

    async setInviteMetadata(
        callId: string,
        meta: { invitedAt?: number; callerName?: string },
    ): Promise<void> {
        const callKey = this.callKey(callId);
        // Only write the hash when the call entry already exists — the
        // resume endpoint reads from the same hash and a phantom invitedAt
        // would leak after forgetCall().
        const hash = await this.hgetall(callKey);
        if (!hash || !hash.callerId) return;
        const r: any = this.redis as any;
        if (typeof meta.invitedAt === 'number') {
            try {
                if (typeof r.hSet === 'function') await r.hSet(callKey, 'invitedAt', String(meta.invitedAt));
                else if (typeof r.hset === 'function') await r.hset(callKey, 'invitedAt', String(meta.invitedAt));
            } catch { /* best-effort */ }
        }
        if (typeof meta.callerName === 'string' && meta.callerName.length) {
            try {
                if (typeof r.hSet === 'function') await r.hSet(callKey, 'callerName', meta.callerName);
                else if (typeof r.hset === 'function') await r.hset(callKey, 'callerName', meta.callerName);
            } catch { /* best-effort */ }
        }
        try { await this.expire(callKey, TTL_SECONDS); } catch { /* */ }
    }

    async getCallIdsByClient(clientId: string): Promise<string[]> {
        const clientKey = this.clientKey(clientId);
        const callIds = await this.smembers(clientKey);
        // Bump TTL on read so an idle-but-still-connected client's
        // reverse-index doesn't expire out from under them. Best-effort.
        if (callIds.length > 0) {
            try { await this.expire(clientKey, TTL_SECONDS); } catch { /* */ }
        }
        return callIds;
    }

    async forgetCall(callId: string): Promise<void> {
        const participants = await this.smembers(this.participantsKey(callId));
        for (const cid of participants) {
            await this.srem(this.clientKey(cid), callId);
        }
        await this.del(this.callKey(callId), this.participantsKey(callId));
    }

    async stats(): Promise<{ activeCalls: number; trackedClients: number }> {
        // SCAN-based counts would be O(N) over the keyspace. For the
        // /metrics path we just report -1 sentinels — operators
        // read activeCalls from the per-node InMemoryCallStateStore
        // gauge anyway. Could swap to a counter key later if needed.
        return { activeCalls: -1, trackedClients: -1 };
    }
}
