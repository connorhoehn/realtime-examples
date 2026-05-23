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
}

// ---------------------------------------------------------------------------
// In-memory implementation (today's behavior, preserved)
// ---------------------------------------------------------------------------

interface InMemoryActiveCall {
    callerId: string;
    lobbyName: string;
    targetUserIds: string[];
    participantClientIds: Set<string>;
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
        };
    }

    async getCallIdsByClient(clientId: string): Promise<string[]> {
        const calls = this.clientToCalls.get(clientId);
        return calls ? Array.from(calls) : [];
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
        await this.redis.sadd(participantsKey, clientId);
        await this.redis.sadd(clientKey, callId);
        // Refresh TTLs. Order matters here — set TTL on every key we
        // wrote in this call so a concurrent `removeParticipant` that
        // raced past its own SCARD/DEL window can't leave us with an
        // orphaned key that has no expiry. If another node DEL'd the
        // hash between our HSETNX and EXPIRE, EXPIRE on a missing key
        // is a no-op (returns 0) — the next register attempt will
        // recreate it, and the safety-net 4h TTL kicks in regardless.
        await this.redis.expire(callKey, TTL_SECONDS);
        await this.redis.expire(participantsKey, TTL_SECONDS);
        await this.redis.expire(clientKey, TTL_SECONDS);
    }

    private async hsetnx(key: string, field: string, value: string): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.hSetNX === 'function') return r.hSetNX(key, field, value);
        if (typeof r.hsetnx === 'function') return r.hsetnx(key, field, value);
        throw new Error('CallStateRedis: hSetNX/hsetnx not available on redis client');
    }

    async removeParticipant(callId: string, clientId: string): Promise<{ remaining: number } | null> {
        const callKey = this.callKey(callId);
        const participantsKey = this.participantsKey(callId);
        const clientKey = this.clientKey(clientId);
        const existing = await this.redis.hgetall(callKey);
        if (!existing || !existing.callerId) return null;
        await this.redis.srem(participantsKey, clientId);
        await this.redis.srem(clientKey, callId);
        const remainingMembers = await this.redis.smembers(participantsKey);
        const remaining = remainingMembers.length;
        if (remaining === 0) {
            // Race-safety re-check: between the SREM above and the DEL
            // below another node could SADD a new participant. Without
            // this second read we'd nuke a call that just got a fresh
            // member, leaving a phantom entry in their clientKey. The
            // re-check narrows the race; the safety-net 4h TTL closes
            // anything we still get wrong.
            const recheck = await this.redis.smembers(participantsKey);
            if (recheck.length === 0) {
                await this.redis.del(callKey, participantsKey);
            } else {
                // Peer rejoined mid-removal — keep the call alive and
                // bump TTL so the new participant's expire wins.
                await this.redis.expire(callKey, TTL_SECONDS);
                await this.redis.expire(participantsKey, TTL_SECONDS);
            }
        } else {
            // Partial removal — refresh TTL on the surviving keys so a
            // long call (multi-hour support session) doesn't get reaped
            // mid-conversation just because everyone is reading rather
            // than churning membership.
            await this.redis.expire(callKey, TTL_SECONDS);
            await this.redis.expire(participantsKey, TTL_SECONDS);
        }
        return { remaining };
    }

    async getCall(callId: string): Promise<ActiveCallStateView | null> {
        const callKey = this.callKey(callId);
        const participantsKey = this.participantsKey(callId);
        const hash = await this.redis.hgetall(callKey);
        if (!hash || !hash.callerId) return null;
        const participantClientIds = await this.redis.smembers(participantsKey);
        let targetUserIds: string[] = [];
        try { targetUserIds = JSON.parse(hash.targetUserIds || '[]'); } catch { /* */ }
        // Bump TTL on read. Long calls (multi-hour) frequently have no
        // membership churn — only metadata reads — and would otherwise
        // be evicted by the 4h safety-net while users are still on
        // them. Best-effort: a failed EXPIRE shouldn't block the read.
        try {
            await this.redis.expire(callKey, TTL_SECONDS);
            await this.redis.expire(participantsKey, TTL_SECONDS);
        } catch { /* */ }
        return {
            callerId: hash.callerId,
            lobbyName: hash.lobbyName ?? '',
            targetUserIds,
            participantClientIds,
        };
    }

    async getCallIdsByClient(clientId: string): Promise<string[]> {
        const clientKey = this.clientKey(clientId);
        const callIds = await this.redis.smembers(clientKey);
        // Bump TTL on read so an idle-but-still-connected client's
        // reverse-index doesn't expire out from under them. Best-effort.
        if (callIds.length > 0) {
            try { await this.redis.expire(clientKey, TTL_SECONDS); } catch { /* */ }
        }
        return callIds;
    }

    async forgetCall(callId: string): Promise<void> {
        const participants = await this.redis.smembers(this.participantsKey(callId));
        for (const cid of participants) {
            await this.redis.srem(this.clientKey(cid), callId);
        }
        await this.redis.del(this.callKey(callId), this.participantsKey(callId));
    }

    async stats(): Promise<{ activeCalls: number; trackedClients: number }> {
        // SCAN-based counts would be O(N) over the keyspace. For the
        // /metrics path we just report -1 sentinels — operators
        // read activeCalls from the per-node InMemoryCallStateStore
        // gauge anyway. Could swap to a counter key later if needed.
        return { activeCalls: -1, trackedClients: -1 };
    }
}
