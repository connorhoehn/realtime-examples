// cell-router/src/cell-resolver.ts
//
// The routing decision: shard key -> owning cell, via DC's ConsistentHashRing.
//
// DC-first consolidation (Constitution Principle 8): we reuse DC's existing
// `ConsistentHashRing` (distributed-core v0.40.3, src/routing/) rather than
// rolling our own hash ring. We build a ring of *cell IDs* and call
// `getNode(shardKey)` to find the owning cell.
//
// ConsistentHashRing API (studied from the installed dep):
//   - new ConsistentHashRing(virtualNodesPerNode?)  default vnodes
//   - addNode(nodeId) / removeNode(nodeId)
//   - getNode(key): string | null   <- the lookup we use
//   - getNodes(key, count): string[]  (replication; unused here)
//   - rebuild(members)               (membership-table rebuild; Phase-2 path)
//   - getAllNodes() / getStats()
//   - SHA-256 hashing internally; deterministic within a version. Consistent
//     hashing => adding a cell remaps only ~1/(N+1) of keys (minimal reshuffle).

import { ConsistentHashRing } from 'distributed-core/routing';
import { CellDescriptor, CellResolution, ShardRegistry } from './types';
import { extractShardKey, readCellPin, ExtractableRequest } from './shard-key';

/**
 * Duck-typed check for a {@link MutableShardRegistry} (Phase-2 dynamic
 * backend). We avoid an `instanceof` import cycle by sniffing the `onChange`
 * method — only the mutable/dynamic registry exposes it.
 */
function isMutableRegistry(
    reg: ShardRegistry,
): reg is ShardRegistry & { onChange(listener: () => void): () => void } {
    return typeof (reg as { onChange?: unknown }).onChange === 'function';
}

/**
 * Default virtual-nodes-per-cell. Higher = smoother key distribution across a
 * small number of cells (Phase-1 has only 2-3). 100 keeps per-cell load within
 * a few percent of even at 3 cells while staying cheap to build.
 */
export const DEFAULT_VIRTUAL_NODES = 100;

export interface CellResolverOptions {
    /** Virtual nodes per cell in the ring. Default {@link DEFAULT_VIRTUAL_NODES}. */
    virtualNodesPerCell?: number;
    /**
     * When `true` and the registry is a mutable/dynamic backend, subscribe to
     * its change events and {@link CellResolver.rebuild} the ring automatically.
     * Default `true`. Static registries never fire changes, so this is a no-op
     * for them (back-compat preserved).
     */
    autoRebuild?: boolean;
}

export class CellResolver {
    private readonly registry: ShardRegistry;
    private readonly ring: ConsistentHashRing;
    private cellById: Map<string, CellDescriptor>;
    private unsubscribe: (() => void) | null = null;
    /** Monotonic counter of how many times the ring was rebuilt (diagnostics/tests). */
    private rebuildCount = 0;

    constructor(
        registry: ShardRegistry,
        opts: number | CellResolverOptions = {},
    ) {
        // Back-compat: the Phase-1 signature was `(registry, virtualNodes?: number)`.
        const options: CellResolverOptions =
            typeof opts === 'number' ? { virtualNodesPerCell: opts } : opts;
        const virtualNodesPerCell = options.virtualNodesPerCell ?? DEFAULT_VIRTUAL_NODES;
        const autoRebuild = options.autoRebuild ?? true;

        this.registry = registry;
        this.ring = new ConsistentHashRing(virtualNodesPerCell);
        this.cellById = new Map();

        this.buildRing();

        // Phase-2: when backed by a dynamic registry, rebuild the ring whenever
        // the registry's routable set changes (cell added / drainStatus flips —
        // e.g. the saturation poller marking a cell 'saturated'). The design
        // noted the ring was built once in the constructor; THIS is the
        // rebuild trigger that makes the ring track live registry state.
        if (autoRebuild && isMutableRegistry(registry)) {
            this.unsubscribe = registry.onChange(() => this.rebuild());
        }
    }

    /**
     * (Re)populate the ring + cell index from the registry's CURRENT routable
     * cells. Uses DC's `ConsistentHashRing.rebuild(members)` so an existing
     * resolver picks up registry changes without reconstruction — and because
     * consistent hashing means a single cell entering/leaving remaps only
     * ~1/N of keys (existing orgs on UNAFFECTED cells keep their mapping).
     */
    private buildRing(): void {
        const routable = this.registry.listRoutableCells();
        if (routable.length === 0) {
            throw new Error('CellResolver: registry has no routable (active) cells');
        }
        // rebuild() only reads member.id + member.status==='ALIVE'; supply a
        // MembershipEntry-shaped record per routable cell.
        const now = Date.now();
        this.ring.rebuild(
            routable.map((c) => ({
                id: c.cellId,
                status: 'ALIVE' as const,
                lastSeen: now,
                version: 1,
                lastUpdated: now,
            })),
        );
        const nextIndex = new Map<string, CellDescriptor>();
        for (const cell of routable) nextIndex.set(cell.cellId, cell);
        this.cellById = nextIndex;
    }

    /**
     * Rebuild the ring from the registry's current routable cells. Safe to call
     * any time; idempotent if nothing changed. If the registry has gone to ZERO
     * routable cells we keep the previous ring (refuse to brick routing) and
     * surface it via {@link CellResolver.routableCellIds} staying non-empty —
     * a fully-drained fleet is an operator error, not a per-request failure.
     */
    rebuild(): void {
        try {
            this.buildRing();
            this.rebuildCount += 1;
        } catch {
            // No routable cells right now — retain the last good ring rather than
            // throwing on a background change event. New routable cells will
            // rebuild cleanly on the next change.
        }
    }

    /** Number of successful ring rebuilds since construction (diagnostics/tests). */
    rebuildsApplied(): number {
        return this.rebuildCount;
    }

    /** Detach the change subscription (if any). Call on shutdown. */
    dispose(): void {
        if (this.unsubscribe) {
            this.unsubscribe();
            this.unsubscribe = null;
        }
    }

    /** The cell IDs currently in the routable ring. */
    routableCellIds(): string[] {
        return this.ring.getAllNodes();
    }

    /**
     * Resolve a raw shard key (already extracted) to its owning cell.
     * Pure function of the ring + registry; carries no per-connection state.
     */
    resolveKey(shardKey: string): CellDescriptor {
        const cellId = this.ring.getNode(shardKey);
        if (!cellId) {
            // Should not happen given the constructor guards a non-empty ring.
            throw new Error(`CellResolver: ring returned no cell for key "${shardKey}"`);
        }
        const cell = this.cellById.get(cellId);
        if (!cell) {
            throw new Error(`CellResolver: ring returned unknown cell "${cellId}"`);
        }
        return cell;
    }

    /**
     * SATURATION-AWARE PLACEMENT — the new-vs-existing-org distinction.
     * ------------------------------------------------------------------------
     * The ring (`resolveKey`) is the NEW-PLACEMENT path: it only contains
     * ACTIVE cells, so a saturated/draining cell never receives a *new* org.
     * This is the fleet-level roll-up of the per-pod finding-#18 readiness fix:
     * a drowning cell stops attracting new tenants instead of cascading.
     *
     * But an org that ALREADY lives on a cell must keep resolving there — its
     * chat rooms, presence, docs, CRDT state all live in that cell's Redis/DDB;
     * moving it on transient saturation would be the very reshuffle Phase-2
     * forbids (org migration is Phase-3 / RebalanceManager). The registry's
     * `getCell` still returns saturated cells (they are in `listCells`, only
     * excluded from `listRoutableCells`), so a client that already knows its
     * cellId (sticky-by-cell, design §3) presents it and we honor it REGARDLESS
     * of drain status — as long as the cell still exists.
     *
     * Returns the cell for a KNOWN cellId, or `undefined` if that cell no
     * longer exists (caller should then fall back to {@link resolveKey} for a
     * fresh placement). Does NOT consult the ring; pure registry lookup.
     */
    resolveKnownCell(cellId: string): CellDescriptor | undefined {
        return this.registry.getCell(cellId);
    }

    /**
     * Full resolution from a request: extract the shard key (org/user/default),
     * then map to the owning cell. This is what the HTTP resolver endpoint calls.
     *
     * Honors the new-vs-existing distinction: if the request carries a known,
     * still-existing cell pin (`?cell=<id>` or the `x-cell-id` header — set by
     * a client that has connected before), we resolve to THAT cell even if it
     * is now saturated/draining (sticky existing org). Otherwise we place via
     * the ring (active cells only — saturated cells skipped for new orgs).
     */
    resolveRequest(req: ExtractableRequest): CellResolution {
        const { key, source } = extractShardKey(req);
        const pinned = readCellPin(req);
        if (pinned) {
            const known = this.resolveKnownCell(pinned);
            if (known) {
                return { shardKey: key, shardKeySource: source, cell: known, pinned: true };
            }
            // Pinned cell vanished (e.g. drained + removed) — fall through to
            // a fresh ring placement.
        }
        const cell = this.resolveKey(key);
        return { shardKey: key, shardKeySource: source, cell, pinned: false };
    }

    /** Ring statistics passthrough (for diagnostics / metrics). */
    ringStats(): { totalVirtualNodes: number; uniqueNodes: number; averageVirtualNodes: number } {
        return this.ring.getStats();
    }
}
