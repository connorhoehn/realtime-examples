// services/sweeper-leader.ts
//
// PR-W2.4 — leader-election helper for cross-node sweeper coordination.
//
// Several gateway sweepers operate on cluster-wide state (Redis-backed call
// invite TTLs, presence shadow store, etc).  Under N>1, every node firing
// its own `setInterval` tick would produce N concurrent writes to the shared
// store and race against ongoing operations on other nodes.  The audit
// flagged this as findings #7, #10, #22.
//
// Strategy: each leader-elected sweeper claims a fixed sentinel via
// `RoomOwnershipService.claim(sentinel)` at startup.  On every tick, the
// sweeper consults `isLocal(sentinel)` (sync) — only the current owner
// proceeds; the other N-1 nodes skip the tick and bump a
// `cleanup_skipped_total` counter.  When the owner fails its lease, the
// underlying DC RebalanceManager hands the sentinel to a peer and that
// peer becomes the new leader on its very next tick.
//
// N=1 behavior:
//   - ownership flag OFF → svc.isEnabled()===false → isLeader() returns true
//     (every node is the leader; pre-PR behaviour is preserved bit-for-bit).
//   - ownership flag ON, N=1 → the single node owns every sentinel it
//     claims → isLeader() returns true on every tick.
//
// Sentinel naming:
//   `__leader:<feature>` — e.g. `__leader:call-sweep`, `__leader:presence-sweep`.
//   The `__leader:` prefix is reserved for leader-election sentinels so
//   nothing else in the room CRDT collides with it.  Per-feature suffix
//   means call-sweep and presence-sweep are independently leader-elected
//   — a node can be the call-sweep leader while a peer is the presence-
//   sweep leader, spreading load.
//
// This module is intentionally tiny and dependency-free (only imports
// types).  All consumers wire it the same way:
//   const leader = createSweeperLeader({ ownershipService, sentinel });
//   await leader.claim();                  // at startup, fire-and-forget
//   if (!leader.isLeader()) return;        // at every tick

export interface SweeperLeader {
    /** Sentinel channel string (e.g. `__leader:call-sweep`). */
    readonly sentinel: string;
    /**
     * Claim the sentinel in the underlying ownership service.  Idempotent
     * — repeated calls are safe.  When the ownership service is disabled
     * (Null shim), this resolves immediately as a no-op.  May throw if
     * the underlying claim fails on a real cluster; callers should
     * fire-and-forget at startup so a transient claim failure doesn't
     * block boot.  The next leader-loss event will trigger a re-claim
     * attempt automatically (caller responsibility — see CallService).
     */
    claim(): Promise<void>;
    /**
     * Sync leadership check.  Returns:
     *   - true  when ownership is disabled (every node is the leader)
     *   - true  when this node owns the sentinel
     *   - false when a peer node owns the sentinel
     *
     * Safe to call on a hot path — only consults in-process state in the
     * ownership service's `getOwner()` cache.
     */
    isLeader(): boolean;
    /**
     * Release the sentinel.  No-op when disabled or not claimed.  Used
     * by graceful shutdown so the next leader-claim from a peer doesn't
     * have to wait for a lease timeout.
     */
    release(): Promise<void>;
}

interface MinimalOwnershipService {
    isEnabled?(): boolean;
    claim?(roomId: string): Promise<string | null>;
    release?(roomId: string): Promise<void>;
    getOwner?(roomId: string): { ownerId: string; isLocal: boolean } | null;
}

/**
 * Build a SweeperLeader bound to a sentinel channel.
 *
 * @param deps.ownershipService - RoomOwnershipService singleton (or the
 *   NullRoomOwnershipService shim when the cluster flag is off).
 * @param deps.sentinel - sentinel channel string; conventionally
 *   `__leader:<feature>`.
 * @param deps.logger - optional pino-like logger; warnings only.
 */
export function createSweeperLeader(deps: {
    ownershipService: MinimalOwnershipService | null | undefined;
    sentinel: string;
    logger?: { warn?: (msg: string, meta?: unknown) => void };
}): SweeperLeader {
    const { ownershipService, sentinel, logger } = deps;
    if (!sentinel) throw new Error('createSweeperLeader: sentinel is required');

    const svc = ownershipService ?? null;
    const isOwnershipActive = !!(svc && typeof svc.isEnabled === 'function' && svc.isEnabled());

    return {
        sentinel,
        async claim(): Promise<void> {
            if (!isOwnershipActive || !svc || typeof svc.claim !== 'function') return;
            try {
                await svc.claim(sentinel);
            } catch (err: any) {
                logger?.warn?.(
                    `[sweeper-leader] claim(${sentinel}) failed`,
                    { error: err && err.message },
                );
            }
        },
        isLeader(): boolean {
            // Flag-off path: every node is the leader (N=1 / single-node
            // local-dev path stays unchanged).
            if (!isOwnershipActive || !svc || typeof svc.getOwner !== 'function') {
                return true;
            }
            const owner = svc.getOwner(sentinel);
            // No owner yet (claim hasn't propagated) → behave as leader.
            // This means there's a brief window after boot where multiple
            // nodes may both think they're leader; the underlying
            // RebalanceManager will resolve it on the next tick.  For
            // sweepers this is harmless because idempotent state-pruning
            // tolerates double-execution.
            if (!owner) return true;
            return owner.isLocal === true;
        },
        async release(): Promise<void> {
            if (!isOwnershipActive || !svc || typeof svc.release !== 'function') return;
            try {
                await svc.release(sentinel);
            } catch (err: any) {
                logger?.warn?.(
                    `[sweeper-leader] release(${sentinel}) failed`,
                    { error: err && err.message },
                );
            }
        },
    };
}

/** Sentinel naming convention — exported for call sites + tests. */
export const SWEEPER_SENTINELS = Object.freeze({
    CALL_INVITE: '__leader:call-sweep',
    PRESENCE_STALE: '__leader:presence-sweep',
});
