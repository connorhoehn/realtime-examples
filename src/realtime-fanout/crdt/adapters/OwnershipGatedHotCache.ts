// realtime-fanout/crdt/adapters/OwnershipGatedHotCache.ts
/**
 * Gateway-side `HotCache` decorator that gates `setEx` on
 * RoomOwnershipService. `get` and `del` always pass through to the
 * inner cache.
 *
 * Why this exists (PR-W2.10 — 2026-05-28)
 *
 * The realtime-modules CRDTService applies every inbound `crdt update`
 * (both WS-direct and remote-forwarded) to its in-memory `state.ydoc`
 * AND immediately writes the post-apply encoded state to the hot cache
 * via `snapshotManager.saveSnapshotToRedis(...)`. Under N>1 that means
 * every replica (not just the owner) races to overwrite the same Redis
 * key with its own view of the doc — last-write-wins, with per-update
 * write-amp ≈ N.
 *
 * PR-W2.2 already closed the DDB snapshot leak via
 * `OwnershipGatedSnapshotStore`. The DDB write is the durable surface
 * and the one that needs strict at-most-one-writer semantics; the
 * Redis hot cache is "best-effort speedup for hydrate" — but on N>1
 * Redis throughput is still a real concern, and non-owner writes there
 * are pure waste.
 *
 * Same pattern as the snapshot gate: wrap at the adapter boundary, gate
 * the write surface, leave reads untouched so non-owner replicas can
 * still serve hydrate from cache.
 *
 * Semantics
 *
 *   - Single-node / ownership disabled: predicate returns `true` for
 *     every channelId; all writes proceed. Preserves N=1 contract.
 *
 *   - Multi-node, owner replica: `isLocal(channelId) === true` → write
 *     forwards to the inner cache.
 *
 *   - Multi-node, non-owner replica: `isLocal(channelId) === false` →
 *     write is a silent no-op. Emits `crdt_hotcache_writes_skipped_total
 *     {reason="not_owner"}` and a debug breadcrumb. Resolves with
 *     `undefined` to match the `HotCache.setEx` contract — the library's
 *     `_saveSnapshotToHotCache` already wraps in try/catch and treats
 *     any silent return as success.
 *
 * Key → channelId extraction
 *
 *   The library calls `setEx("crdt:snapshot:<channelId>", ttl, bytes)`.
 *   We parse the channelId out of the key so we can call
 *   `isLocal(channelId)` with the same input the ownership service
 *   expects. If the key doesn't match the known prefix we fail-OPEN
 *   (forward the write) so a future hot-cache use-case can't be silently
 *   black-holed by a stale gate.
 */

import type { HotCache } from '@connorhoehn/realtime-modules/server';

export type IsLocalFn = (channelId: string) => boolean;

const SNAPSHOT_KEY_PREFIX = 'crdt:snapshot:';

export interface OwnershipGatedHotCacheOpts {
    /**
     * Inner cache the wrapper delegates to on owner replicas. Typically
     * `RedisHotCache`, but any `HotCache` implementation works (this is
     * what makes the wrapper unit-testable without Redis).
     */
    inner: HotCache;
    /**
     * Synchronous predicate returning `true` when the local node is the
     * owner of `channelId` (or when ownership is undetermined / disabled
     * — see "Semantics" above for fail-open rationale).
     *
     * MUST NOT throw. MUST NOT do I/O.
     */
    isLocal: IsLocalFn;
    /**
     * Optional metric hook. Defaulted to the gateway's
     * `recordCrdtHotCacheSkipped('not_owner')` Prometheus counter.
     */
    onSkip?: (reason: 'not_owner', channelId: string) => void;
    /**
     * Optional logger. Quiet by default — per-update non-owner skips
     * would spam logs.
     */
    logger?: {
        debug?: (msg: string, ctx?: Record<string, unknown>) => void;
    };
}

function extractChannelId(key: string): string | null {
    if (typeof key !== 'string' || !key.startsWith(SNAPSHOT_KEY_PREFIX)) {
        return null;
    }
    const channelId = key.slice(SNAPSHOT_KEY_PREFIX.length);
    return channelId.length > 0 ? channelId : null;
}

export class OwnershipGatedHotCache implements HotCache {
    private readonly inner: HotCache;
    private readonly isLocal: IsLocalFn;
    private readonly onSkip?: (reason: 'not_owner', channelId: string) => void;
    private readonly logger?: OwnershipGatedHotCacheOpts['logger'];

    constructor(opts: OwnershipGatedHotCacheOpts) {
        if (!opts || !opts.inner) {
            throw new Error('OwnershipGatedHotCache: opts.inner is required');
        }
        if (typeof opts.isLocal !== 'function') {
            throw new Error('OwnershipGatedHotCache: opts.isLocal must be a function');
        }
        this.inner = opts.inner;
        this.isLocal = opts.isLocal;
        this.onSkip = opts.onSkip;
        this.logger = opts.logger;
    }

    async setEx(key: string, ttlSec: number, value: Buffer): Promise<void> {
        const channelId = extractChannelId(key);

        // Unknown key shape → fail OPEN so future hot-cache uses can't
        // be silently black-holed.
        if (channelId === null) {
            await this.inner.setEx(key, ttlSec, value);
            return;
        }

        let owns: boolean;
        try {
            owns = this.isLocal(channelId) !== false;
        } catch {
            owns = true;
        }

        if (!owns) {
            if (this.onSkip) {
                try { this.onSkip('not_owner', channelId); } catch { /* metric must never break the apply loop */ }
            }
            if (this.logger && typeof this.logger.debug === 'function') {
                try {
                    this.logger.debug('crdt-hotcache: skipped non-owner write', {
                        channelId,
                        reason: 'not_owner',
                    });
                } catch { /* logging must never break the apply loop */ }
            }
            return;
        }

        await this.inner.setEx(key, ttlSec, value);
    }

    // ---- read / del paths: pure pass-through ------------------------------
    // Reads are safe on any replica (cache hit on non-owner is a perf win,
    // miss falls through to the DDB store). `del` runs during cleanup and
    // is idempotent across replicas.

    get(key: string): Promise<Buffer | null> {
        return this.inner.get(key);
    }

    del(key: string): Promise<void> {
        return this.inner.del(key);
    }
}
