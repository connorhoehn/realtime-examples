// src/services/idempotency-cache.ts
//
// Wave 8 Phase 3 — in-memory LRU cache for the optional
// `Idempotency-Key` header on POST /api/channels/:id/messages.
//
// Wire contract (server-to-server only):
//   Same (serviceId, channel, idempotencyKey) repeated within the TTL window
//   replays the cached response verbatim — same status code + body —
//   without re-dispatching to the message router. Different key, or
//   the same key after the TTL elapses, treats the request as fresh.
//
// Scope:
//   - The in-memory (InMemoryIdempotencyCache) implementation is
//     process-local: a multi-replica deployment can have the SAME
//     idempotency-key land on a different pod and re-execute. Use
//     createIdempotencyCache(redisClient) to get the Redis-backed
//     implementation (RedisIdempotencyCache) which is shared across
//     all pods.
//   - The in-memory implementation is bounded by both a hard `maxEntries`
//     cap AND a TTL (default 24h). The LRU eviction order is
//     recency-of-set; `get()` does NOT promote (stable ordering for
//     tests + predictable memory ceilings).
//   - Body is stored verbatim as a string. Callers serialize the
//     response once and pass it in — no JSON re-serialization on hit.
//   - Key format: `${serviceId}::${channel}::${idempotencyKey}` — composed
//     by the caller so cross-service and cross-channel collisions are
//     impossible.

interface CachedResponse {
    /** HTTP status code to replay. */
    status: number;
    /** Response body (already JSON-serialized — passed straight to res.end). */
    body: string;
    /** Wall-clock ms when the entry was first set. */
    insertedAt: number;
}

export interface IdempotencyCacheOptions {
    /** Max entries before LRU eviction kicks in. Default 1024. */
    maxEntries?: number;
    /** Entry TTL in ms. Default 24h. */
    ttlMs?: number;
    /** Override the wall clock for tests. */
    now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 1024;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24h
/** A reservation outlives a slow publish but not a crashed process for long. */
const RESERVATION_TTL_MS = 30_000;

// ---------------------------------------------------------------------------
// In-memory implementation (process-local, single replica)
// ---------------------------------------------------------------------------

/**
 * Single-process LRU cache for idempotency-key dedup. Keys are composed
 * by the caller as `${serviceId}::${channel}::${idempotencyKey}` so a key from
 * service A cannot satisfy a request from service B even if they pick
 * the same opaque value.
 *
 * Eviction order: insertion-order map; oldest entry is evicted when
 * `maxEntries` is exceeded. `get()` returns null for expired entries
 * (and proactively deletes them) so callers don't need to age-check.
 */
export class InMemoryIdempotencyCache {
    private readonly entries: Map<string, CachedResponse>;
    private readonly reservations = new Map<string, number>();
    private readonly maxEntries: number;
    private readonly ttlMs: number;
    private readonly now: () => number;

    constructor(options: IdempotencyCacheOptions = {}) {
        this.entries = new Map();
        this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
        this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
        this.now = options.now ?? (() => Date.now());
    }

    /**
     * Look up a previously cached response. Returns `null` when:
     *   - the key was never set, OR
     *   - the entry has aged past `ttlMs` (the entry is deleted as a
     *     side effect so it stops counting against `maxEntries`).
     */
    get(key: string): CachedResponse | null {
        const entry = this.entries.get(key);
        if (!entry) return null;
        if (this.now() - entry.insertedAt > this.ttlMs) {
            this.entries.delete(key);
            return null;
        }
        return entry;
    }

    /**
     * Store a response under `key`. If the cache is at capacity, the
     * oldest entry (first map insertion order) is evicted.
     *
     * Setting an existing key replaces it AND moves it to the end of
     * the insertion order (delete-then-set) so it survives subsequent
     * evictions — the only realistic re-set path is a retry beating
     * the original to the cache, which is fine to refresh.
     */
    set(key: string, status: number, body: string): void {
        this.reservations.delete(key);
        if (this.entries.has(key)) this.entries.delete(key);
        this.entries.set(key, { status, body, insertedAt: this.now() });
        // Evict from the head until we're back under capacity. Map
        // iteration order is insertion order in V8, so the first key
        // is the oldest entry.
        while (this.entries.size > this.maxEntries) {
            const oldest = this.entries.keys().next().value;
            if (oldest === undefined) break;
            this.entries.delete(oldest);
        }
    }

    /** Claim `key` for the request about to do the work; false if it is claimed. */
    reserve(key: string): boolean {
        if (this.get(key) || (this.reservations.get(key) ?? 0) > this.now()) return false;
        this.reservations.set(key, this.now() + RESERVATION_TTL_MS);
        return true;
    }

    /** Give up a claim after a failure, so a retry can do the work. */
    release(key: string): void {
        this.reservations.delete(key);
    }

    /** Current number of cached entries. Useful for tests + ops dashboards. */
    size(): number {
        return this.entries.size;
    }

    /** Drop every cached entry. Used by tests / graceful shutdown. */
    clear(): void {
        this.entries.clear();
        this.reservations.clear();
    }
}

// ---------------------------------------------------------------------------
// Redis-backed implementation (shared across replicas)
// ---------------------------------------------------------------------------

/** Minimal Redis client interface the Redis cache requires. */
export interface RedisClientLike {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, options: { PX: number; NX?: true }): Promise<unknown>;
    del?(key: string): Promise<unknown>;
}

/**
 * Redis-backed idempotency cache for multi-replica deployments.
 *
 * `get` and `set` are async; the `IdempotencyCacheLike` interface in
 * api-routes.ts declares both as sync/returning-null, so callers that
 * use Redis must `await` the results. The existing gateway wire-up in
 * api-routes.ts already awaits both operations via `await deps.idempotency.get(...)`.
 *
 * TTL is enforced by Redis's PX (milliseconds) option — no separate
 * insertion-time tracking is needed.
 *
 * Key format: `idem::${key}` where `key` is already composed by the
 * caller as `${serviceId}::${channel}::${idempotencyKey}`.
 */
export class RedisIdempotencyCache {
    private readonly redis: RedisClientLike;
    private readonly ttlMs: number;
    private readonly keyPrefix: string;

    constructor(redis: RedisClientLike, options: { ttlMs?: number; keyPrefix?: string } = {}) {
        this.redis = redis;
        this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
        this.keyPrefix = options.keyPrefix ?? 'idem::';
    }

    private redisKey(key: string): string {
        return `${this.keyPrefix}${key}`;
    }

    /**
     * Look up a cached response by key.
     * Returns null on miss or any Redis error (fail-open).
     */
    async get(key: string): Promise<CachedResponse | null> {
        try {
            const raw = await this.redis.get(this.redisKey(key));
            if (!raw) return null;
            return JSON.parse(raw) as CachedResponse;
        } catch {
            // Fail open — Redis errors should never block the request.
            return null;
        }
    }

    /** Claim `key` across all nodes; false if it is claimed. Fails open. */
    async reserve(key: string): Promise<boolean> {
        try {
            const claimed = await this.redis.set(`${this.redisKey(key)}::pending`, '1', { PX: RESERVATION_TTL_MS, NX: true });
            // An answer stored since the caller's first look wins.
            return claimed !== null && (await this.get(key)) === null;
        } catch {
            return true;
        }
    }

    async release(key: string): Promise<void> {
        try {
            await this.redis.del?.(`${this.redisKey(key)}::pending`);
        } catch {
            // The claim expires by itself.
        }
    }

    /**
     * Store a response under `key` with the configured TTL.
     * Errors are silently swallowed (fail-open).
     */
    async set(key: string, status: number, body: string): Promise<void> {
        try {
            const value: CachedResponse = { status, body, insertedAt: Date.now() };
            await this.redis.set(this.redisKey(key), JSON.stringify(value), { PX: this.ttlMs });
        } catch {
            // Fail open — Redis errors should never block the request.
        }
    }
}

// ---------------------------------------------------------------------------
// Factory: returns Redis-backed when available, in-memory otherwise
// ---------------------------------------------------------------------------

/**
 * Create an idempotency cache, preferring the Redis-backed implementation
 * when a Redis client is provided.
 *
 * @param redisClient - connected Redis client (from `redis.createClient()`).
 *   Pass null/undefined to fall back to the in-memory LRU.
 * @param options     - only applied to the in-memory fallback.
 */
export function createIdempotencyCache(
    redisClient?: RedisClientLike | null,
    options: IdempotencyCacheOptions = {},
): InMemoryIdempotencyCache | RedisIdempotencyCache {
    if (redisClient) {
        return new RedisIdempotencyCache(redisClient, { ttlMs: options.ttlMs });
    }
    return new InMemoryIdempotencyCache(options);
}

// ---------------------------------------------------------------------------
// Backward-compat aliases
// ---------------------------------------------------------------------------

/**
 * @deprecated Use InMemoryIdempotencyCache directly or createIdempotencyCache().
 */
export const IdempotencyCache = InMemoryIdempotencyCache;

export default InMemoryIdempotencyCache;
