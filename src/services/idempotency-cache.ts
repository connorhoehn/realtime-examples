// src/services/idempotency-cache.ts
//
// Wave 8 Phase 3 — in-memory LRU cache for the optional
// `Idempotency-Key` header on POST /api/channels/:id/messages.
//
// Wire contract (server-to-server only):
//   Same (serviceId, idempotencyKey) repeated within the TTL window
//   replays the cached response verbatim — same status code + body —
//   without re-dispatching to the message router. Different key, or
//   the same key after the TTL elapses, treats the request as fresh.
//
// Scope:
//   - This cache is process-local. A multi-replica deployment can have
//     the SAME idempotency-key land on a different pod and re-execute;
//     a Redis-backed cache is the obvious next step but the per-process
//     LRU already solves the dominant retry-storm pattern (proxy retries
//     under transient network failure usually hit the same pod via L4
//     session affinity).
//   - Entries are bounded by both a hard `maxEntries` cap AND a TTL
//     (default 24h). The LRU eviction order is recency-of-set;
//     `get()` does NOT promote (we want stable ordering for tests +
//     predictable memory ceilings).
//   - Body is stored verbatim as a string. Callers serialize the
//     response once and pass it in — no JSON re-serialization on hit.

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

/**
 * Single-process LRU cache for idempotency-key dedup. Keys are composed
 * by the caller as `${serviceId}::${idempotencyKey}` so a key from
 * service A cannot satisfy a request from service B even if they pick
 * the same opaque value.
 *
 * Eviction order: insertion-order map; oldest entry is evicted when
 * `maxEntries` is exceeded. `get()` returns null for expired entries
 * (and proactively deletes them) so callers don't need to age-check.
 */
export class IdempotencyCache {
    private readonly entries: Map<string, CachedResponse>;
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

    /** Current number of cached entries. Useful for tests + ops dashboards. */
    size(): number {
        return this.entries.size;
    }

    /** Drop every cached entry. Used by tests / graceful shutdown. */
    clear(): void {
        this.entries.clear();
    }
}

export default IdempotencyCache;
