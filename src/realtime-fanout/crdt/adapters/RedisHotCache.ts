// realtime-fanout/crdt/adapters/RedisHotCache.ts
/**
 * Redis-backed implementation of `HotCache` from
 * `@connorhoehn/realtime-modules/server`.
 *
 * Wire format preserved from gateway-origin SnapshotManager:
 *
 *   - Key prefix:  `crdt:snapshot:<channelId>`
 *   - Value:       base64-encoded raw (uncompressed) Y.js update bytes
 *   - TTL:         caller-provided (gateway-origin used 1 hour)
 *
 * The `HotCache` contract is Buffer-in / Buffer-out (per Cut 1 interface
 * decision); this adapter encodes/decodes base64 internally so existing
 * Redis entries written by the legacy SnapshotManager (which stored
 * base64 strings) round-trip cleanly. If a new deployment wants raw-bytes
 * storage, the gateway-origin entries should be flushed first; for the
 * cutover we keep base64 to avoid invalidating live hot-cache state.
 *
 * Redis-not-available behavior: silently no-op (gateway-origin pattern
 * via `_isRedisAvailable` guard). The orchestrator already tolerates
 * absent hot-cache hits via the SnapshotStore fallback path, so dropping
 * cache writes when the client is missing is safe.
 */

import type { HotCache } from '@connorhoehn/realtime-modules/server';

export interface RedisHotCacheOpts {
    /**
     * `node-redis` v4+ client surface — must expose `get`, `setEx`, `del`.
     * Pass the same instance the gateway already uses; the adapter does
     * not own connection lifecycle.
     */
    redisClient: any;
    /** Optional override for the connectivity probe. Defaults to truthy-client. */
    isAvailable?: () => boolean;
}

export class RedisHotCache implements HotCache {
    private readonly redisClient: any;
    private readonly isAvailable: () => boolean;

    constructor(opts: RedisHotCacheOpts) {
        this.redisClient = opts.redisClient;
        this.isAvailable = opts.isAvailable || (() => !!this.redisClient);
    }

    async get(key: string): Promise<Buffer | null> {
        if (!this.isAvailable()) return null;
        try {
            const data = await this.redisClient.get(key);
            if (data === null || data === undefined) return null;
            // Gateway-origin format: base64 string. Decode at boundary so
            // the HotCache contract surfaces raw bytes to the orchestrator.
            return Buffer.from(data, 'base64');
        } catch (_err) {
            // Match gateway-origin error semantics: log-and-continue is
            // the caller's responsibility; the adapter just returns null
            // so the orchestrator falls back to the durable store.
            return null;
        }
    }

    async setEx(key: string, ttlSec: number, value: Buffer): Promise<void> {
        if (!this.isAvailable()) return;
        // Match gateway-origin Redis wire encoding (base64 string).
        const base64 = value.toString('base64');
        await this.redisClient.setEx(key, ttlSec, base64);
    }

    async del(key: string): Promise<void> {
        if (!this.isAvailable()) return;
        await this.redisClient.del(key);
    }
}
