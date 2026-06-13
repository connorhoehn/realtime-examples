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
import { extractShardKey, ExtractableRequest } from './shard-key';

/**
 * Default virtual-nodes-per-cell. Higher = smoother key distribution across a
 * small number of cells (Phase-1 has only 2-3). 100 keeps per-cell load within
 * a few percent of even at 3 cells while staying cheap to build.
 */
export const DEFAULT_VIRTUAL_NODES = 100;

export class CellResolver {
    private readonly registry: ShardRegistry;
    private readonly ring: ConsistentHashRing;
    private readonly cellById: Map<string, CellDescriptor>;

    constructor(registry: ShardRegistry, virtualNodesPerCell: number = DEFAULT_VIRTUAL_NODES) {
        this.registry = registry;
        this.ring = new ConsistentHashRing(virtualNodesPerCell);
        this.cellById = new Map();

        // Only ROUTABLE (active) cells go into the ring. Draining / saturated
        // cells are excluded from placement (design §3 / types.ts). This is
        // exactly the "drain status excluded from routing" property.
        const routable = registry.listRoutableCells();
        if (routable.length === 0) {
            throw new Error('CellResolver: registry has no routable (active) cells');
        }
        for (const cell of routable) {
            this.ring.addNode(cell.cellId);
            this.cellById.set(cell.cellId, cell);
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
     * Full resolution from a request: extract the shard key (org/user/default),
     * then map to the owning cell. This is what the HTTP resolver endpoint calls.
     */
    resolveRequest(req: ExtractableRequest): CellResolution {
        const { key, source } = extractShardKey(req);
        const cell = this.resolveKey(key);
        return { shardKey: key, shardKeySource: source, cell };
    }

    /** Ring statistics passthrough (for diagnostics / metrics). */
    ringStats(): { totalVirtualNodes: number; uniqueNodes: number; averageVirtualNodes: number } {
        return this.ring.getStats();
    }
}
