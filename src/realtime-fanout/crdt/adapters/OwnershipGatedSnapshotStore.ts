// realtime-fanout/crdt/adapters/OwnershipGatedSnapshotStore.ts
/**
 * Gateway-side `SnapshotStore` decorator that gates `putSnapshot` on
 * RoomOwnershipService. Reads (`getLatestSnapshot`, `listVersions`,
 * `getVersion`) always pass through to the inner store.
 *
 * Wave 4 lifted `CRDTService` / `SnapshotManager` into
 * `@connorhoehn/realtime-modules/server`, so the snapshot-writer loop
 * itself lives in the library. Adding a "this node is the owner" check
 * inside the library would require an RM bump + cluster-aware contract on
 * a package that today knows nothing about room ownership. Instead, we
 * gate at the gateway → adapter boundary: when the library's putSnapshot
 * call hits this wrapper, we consult the local RoomOwnershipService and
 * short-circuit on non-owners.
 *
 * Semantics
 *
 *   - Single-node / ownership disabled: the predicate returns `true` for
 *     every channelId (the wrapper's `isLocal` callback is expected to
 *     fail-OPEN when the service is the NullRoomOwnershipService). All
 *     writes proceed. This preserves the N=1 contract.
 *
 *   - Multi-node, owner replica: `isLocal(channelId) === true` → write
 *     forwards to the inner store. One owner per channel per interval.
 *
 *   - Multi-node, non-owner replica: `isLocal(channelId) === false` →
 *     write is a silent no-op. We emit a Prometheus counter
 *     (`crdt_snapshot_writes_skipped_total{reason="not_owner"}`) and a
 *     debug breadcrumb so 2-node testing can confirm the gate fired.
 *     Resolves with `undefined` to match the `SnapshotStore.putSnapshot`
 *     contract — the library's writer sees a successful write and moves
 *     on, exactly the behavior we want for "this node should not be
 *     writing right now."
 *
 * Race safety under owner handoff
 *
 *   The gate is consulted once at call time, BEFORE the underlying
 *   network round-trip. If ownership transfers mid-write, the inner
 *   putSnapshot is already in flight and completes against DDB as
 *   normal — DDB sort-key `timestamp` makes a same-millisecond collision
 *   from the new owner extremely improbable and (when it does happen) is
 *   a last-write-wins overwrite on the same row, not a corrupted blob.
 *   The new owner takes the next interval. We never block the write
 *   loop on Redis or any ownership-service I/O.
 *
 *   Explicitly NOT supported: cross-replica lease/lock semantics. If
 *   you need strict at-most-one-writer-ever guarantees, do that in the
 *   library; this wrapper is the gateway-side leak-stopper.
 */

import type {
    SnapshotStore,
    VersionMeta,
} from '@connorhoehn/realtime-modules/server';

export type IsLocalFn = (channelId: string) => boolean;

export interface OwnershipGatedSnapshotStoreOpts {
    /**
     * Inner store the wrapper delegates to on owner replicas. Typically
     * `DdbSnapshotStore`, but any `SnapshotStore` implementation works
     * (this is what makes the wrapper unit-testable without DDB).
     */
    inner: SnapshotStore;
    /**
     * Synchronous predicate returning `true` when the local node is the
     * owner of `channelId` (or when ownership is undetermined / disabled —
     * see "Semantics" above for the fail-open rationale).
     *
     * MUST NOT throw. MUST NOT do I/O. Callers compose this from the
     * already-bootstrapped `RoomOwnershipService` singleton at wire time.
     */
    isLocal: IsLocalFn;
    /**
     * Optional metric hook. Defaulted to the gateway's
     * `recordCrdtSnapshotSkipped('not_owner')` Prometheus counter at the
     * server.ts wire-up site. Left injectable so the unit tests can
     * assert the metric was incremented without touching the global
     * registry.
     */
    onSkip?: (reason: 'not_owner', channelId: string) => void;
    /**
     * Optional logger. When provided, the wrapper emits a single debug
     * breadcrumb on skip. Quiet by default so production logs are not
     * spammed by per-interval non-owner skips.
     */
    logger?: {
        debug?: (msg: string, ctx?: Record<string, unknown>) => void;
    };
}

export class OwnershipGatedSnapshotStore implements SnapshotStore {
    private readonly inner: SnapshotStore;
    private readonly isLocal: IsLocalFn;
    private readonly onSkip?: (reason: 'not_owner', channelId: string) => void;
    private readonly logger?: OwnershipGatedSnapshotStoreOpts['logger'];

    constructor(opts: OwnershipGatedSnapshotStoreOpts) {
        if (!opts || !opts.inner) {
            throw new Error('OwnershipGatedSnapshotStore: opts.inner is required');
        }
        if (typeof opts.isLocal !== 'function') {
            throw new Error('OwnershipGatedSnapshotStore: opts.isLocal must be a function');
        }
        this.inner = opts.inner;
        this.isLocal = opts.isLocal;
        this.onSkip = opts.onSkip;
        this.logger = opts.logger;
    }

    async putSnapshot(
        channelId: string,
        gzippedBytes: Buffer,
        meta: { timestamp: number; versionName?: string }
    ): Promise<void> {
        // Predicate must be defensive — a thrown predicate would crash
        // the library's snapshot-writer interval. Treat any throw as
        // fail-OPEN: better to write a few extra snapshots than to halt
        // the writer entirely on a transient ownership-service error.
        let owns: boolean;
        try {
            owns = this.isLocal(channelId) !== false;
        } catch {
            owns = true;
        }

        if (!owns) {
            if (this.onSkip) {
                try { this.onSkip('not_owner', channelId); } catch { /* metric must never break the loop */ }
            }
            if (this.logger && typeof this.logger.debug === 'function') {
                try {
                    this.logger.debug('crdt-snapshot: skipped non-owner write', {
                        channelId,
                        timestamp: meta && meta.timestamp,
                        reason: 'not_owner',
                    });
                } catch { /* logging must never break the loop */ }
            }
            return;
        }

        await this.inner.putSnapshot(channelId, gzippedBytes, meta);
    }

    // ---- read paths: pure pass-through, no gating -------------------------

    getLatestSnapshot(
        channelId: string,
    ): Promise<{ bytes: Buffer; timestamp: number; versionName?: string } | null> {
        return this.inner.getLatestSnapshot(channelId);
    }

    listVersions(channelId: string, limit: number): Promise<VersionMeta[]> {
        return this.inner.listVersions(channelId, limit);
    }

    getVersion(channelId: string, timestamp: number): Promise<Buffer | null> {
        return this.inner.getVersion(channelId, timestamp);
    }
}
