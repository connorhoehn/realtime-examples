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
import type { PlacementStrategy } from 'distributed-core/routing';
import { CellDescriptor, ShardRegistry } from './types';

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
    /**
     * OPTIONAL pluggable new-org placement strategy (cell-architecture evolution
     * "Wave 0" seam — see .agent/CELL-ARCHITECTURE-DESIGN-2026-06-13.md). When
     * UNSET (the default), {@link CellResolver.resolveKey} uses the resolver's
     * own CACHED `ConsistentHashRing` — behaviour AND performance identical to
     * pre-seam (ring built once, rebuilt only on registry change; O(log N) per
     * resolve). This is the fast path for the common case.
     *
     * When SET, new-org placement delegates to `strategy.selectNode(shardKey,
     * '', routableCellIds())`. DC's `HashPlacement` reproduces the default ring
     * placement exactly (consistent hashing over the same ALIVE members at the
     * same vnode count), so switching to it never remaps an org. `LeastLoadedPlacement`
     * (fed per-cell load) corrects the measured 3+-cell skew by placing new orgs
     * on the emptiest active cell. `ZoneSpreadPlacement` enables AZ-aware spread.
     *
     * IMPORTANT: this ONLY governs NEW-org placement (`resolveKey`). Existing
     * orgs resolve via the sticky `resolveKnownCell` pin path, which is
     * deterministic and never consults the strategy — a load-time strategy must
     * not be allowed to re-home an org away from its live Redis/DDB state.
     *
     * Note: DC's `HashPlacement` rebuilds a ring per call, so injecting it
     * trades the cached-ring fast path for pluggability. Leave UNSET unless you
     * actually need an alternative strategy.
     */
    placement?: PlacementStrategy;
}

export class CellResolver {
    private readonly registry: ShardRegistry;
    private readonly ring: ConsistentHashRing;
    /** OPTIONAL new-org placement strategy; null => use the cached ring (default). */
    private readonly placement: PlacementStrategy | null;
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
        this.placement = options.placement ?? null;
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
     * Resolve a raw shard key (already extracted) to its owning cell — the
     * NEW-org placement path. Pure function of the ring/strategy + registry;
     * carries no per-connection state.
     *
     * Default (no injected strategy): the cached `ConsistentHashRing.getNode`
     * (O(log N), ring rebuilt only on registry change). When a `placement`
     * strategy is injected, delegate to it over the CURRENT routable cell set;
     * the ring still tracks WHICH cells are routable, the strategy decides which
     * among them gets the new org.
     */
    resolveKey(shardKey: string): CellDescriptor {
        const cellId = this.placement
            ? this.placement.selectNode(shardKey, '', this.routableCellIds())
            : this.ring.getNode(shardKey);
        if (!cellId) {
            // Should not happen given the constructor guards a non-empty ring.
            throw new Error(`CellResolver: ring returned no cell for key "${shardKey}"`);
        }
        const cell = this.cellById.get(cellId);
        if (!cell) {
            throw new Error(`CellResolver: resolved unknown cell "${cellId}"`);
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

    // NOTE: request -> shard-key -> cell orchestration (the old
    // `resolveRequest`) was lifted OUT to the gateway-side `resolve-request.ts`
    // so this resolver carries no WS/JWT/HTTP knowledge and stays lift-ready
    // for a future `distributed-core/cell` promotion. Callers compose the pure
    // `resolveKey` / `resolveKnownCell` methods above via that orchestrator.

    /** Ring statistics passthrough (for diagnostics / metrics). */
    ringStats(): { totalVirtualNodes: number; uniqueNodes: number; averageVirtualNodes: number } {
        return this.ring.getStats();
    }

    /**
     * Name of the active new-org placement strategy: `'hash-ring'` (default —
     * the cached ConsistentHashRing) or the injected strategy's class name (e.g.
     * `'LoadWeightedPlacement'`). Surfaced in /fleet + /healthz so an operator
     * can CONFIRM a CELL_PLACEMENT change actually took effect.
     */
    placementName(): string {
        return this.placement ? this.placement.constructor.name : 'hash-ring';
    }
}
