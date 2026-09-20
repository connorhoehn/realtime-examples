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
 *   - Explicitly disabled ownership routing: the gateway predicate returns
 *     `true` for every channelId. Otherwise N=1 uses its actual local owner.
 *
 *   - Multi-node, owner replica: `isLocal(channelId) === true` → write
 *     forwards to the inner store. One owner per channel per interval.
 *
 *   - Non-owner or unknown ownership: reject the write. SnapshotManager must
 *     not acknowledge a named version or clear dirty state for bytes that
 *     never reached durable storage. Its periodic/debounced loops catch this
 *     rejection and retry later; metrics/logging remain best-effort.
 *
 * This is an admission check, not storage fencing. Ownership can change while
 * an admitted network write is in flight. Strict concurrent-owner correctness
 * still requires the backing store to reject stale owners atomically.
 */

import type {
    SnapshotStore,
    VersionMeta,
} from '@connorhoehn/realtime-modules/server';

export type IsLocalFn = (channelId: string) => boolean;

/** A null service can mean failed bootstrap, not an explicit single-node opt-out. */
export function snapshotOwnerIsLocal(
    service: { isEnabled(): boolean; getOwner(channelId: string): { isLocal?: boolean } | null } | null,
    channelId: string,
    ownershipRoutingEnabled: boolean,
): boolean {
    if (!ownershipRoutingEnabled) return true;
    if (!service || service.isEnabled() !== true) return false;
    return service.getOwner(channelId)?.isLocal === true;
}

export interface OwnershipGatedSnapshotStoreOpts {
    /**
     * Inner store the wrapper delegates to on owner replicas. Typically
     * `DdbSnapshotStore`, but any `SnapshotStore` implementation works
     * (this is what makes the wrapper unit-testable without DDB).
     */
    inner: SnapshotStore;
    /**
     * Synchronous predicate returning `true` when the local node is the
     * owner of `channelId`, or routing is explicitly disabled. Unknown
     * ownership must never be treated as local.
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
        let owns: boolean;
        try {
            owns = this.isLocal(channelId) === true;
        } catch {
            throw new Error('Snapshot ownership is unavailable; retry the save');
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
            throw new Error('Snapshot write rejected: this node is not the document owner');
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
