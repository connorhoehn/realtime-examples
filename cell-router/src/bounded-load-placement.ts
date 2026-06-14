// cell-router/src/bounded-load-placement.ts
//
// Consistent Hashing with Bounded Loads (CH-BL) placement (PlacementStrategy).
//
// The CORRECT load-aware placement (the reweighted-ring LoadWeightedPlacement was
// shown by the fleet-balance sim to OVER-correct and worsen skew — quantized
// reweighting lumps keys). CH-BL instead keeps a STABLE uniform ring and only
// deviates from the hash choice when a cell is over capacity:
//
//   cap = (1 + epsilon) * mean(load over candidates)
//   primary = ring.getNode(key); if load(primary) <= cap -> place there (== hash)
//   else walk the ring clockwise to the first cell with load <= cap (overflow)
//
// Properties:
//   - Provably BOUNDED skew: no cell exceeds (1+epsilon)*avg (overflow forwards).
//   - == plain hash when the fleet is balanced (every cell under cap) — so it
//     never worsens a balanced fleet (the failure mode of the reweighted ring).
//   - DETERMINISTIC: ring is stable (rebuilt only on candidate-set change, not
//     load), and the cap comes from the shared load snapshot — two router
//     replicas on the same registry state pick the same cell (anti-split).
//   - Graceful: no load data -> mean 0 -> cap infinite -> primary always wins
//     (identical to hash).
//
// Ref: "Consistent Hashing with Bounded Loads" (Mirror/Vimeo; arXiv:1608.01350),
// recommended by the cell-architecture prior-art review over vnode-tuning.
//
// SCOPE + SAFETY: governs NEW-org placement only (resolveKey); existing orgs use
// the sticky resolveKnownCell pin path. Ships DORMANT (CELL_PLACEMENT=bounded-load).

import { ConsistentHashRing } from 'distributed-core/routing';
import type { PlacementStrategy } from 'distributed-core/routing';
import type { LoadProvider } from './load-weighted-placement';

export interface BoundedLoadPlacementOptions {
    loadProvider: LoadProvider;
    /** Virtual nodes per cell in the (stable) ring. Default 200. */
    virtualNodesPerCell?: number;
    /**
     * Slack above the mean a cell may carry before overflow kicks in. cap =
     * (1+epsilon)*mean. Smaller = tighter balance but more overflow churn.
     * Default 0.25 (cells capped at 1.25x average load).
     */
    epsilon?: number;
}

export class BoundedLoadPlacement implements PlacementStrategy {
    private readonly loadProvider: LoadProvider;
    private readonly virtualNodesPerCell: number;
    private readonly epsilon: number;

    private cachedRing: ConsistentHashRing | null = null;
    private cachedCandidatesSig = '';

    constructor(opts: BoundedLoadPlacementOptions) {
        this.loadProvider = opts.loadProvider;
        this.virtualNodesPerCell = Math.max(1, opts.virtualNodesPerCell ?? 200);
        this.epsilon = Math.max(0, opts.epsilon ?? 0.25);
    }

    selectNode(resourceId: string, localNodeId: string, candidates: string[]): string {
        if (candidates.length === 0) return localNodeId;
        if (candidates.length === 1) return candidates[0]!;

        const ring = this.ringFor(candidates);
        const load = this.loadProvider();

        // Capacity from the current load snapshot. mean over ALL candidates
        // (a candidate with no reading counts as 0 load).
        let sum = 0;
        for (const c of candidates) sum += load.get(c) ?? 0;
        const mean = sum / candidates.length;
        // mean 0 (no load anywhere) -> infinite cap -> primary always wins (==hash).
        const cap = mean > 0 ? mean * (1 + this.epsilon) : Infinity;

        // Primary, then clockwise overflow to the first cell at/under cap.
        const ordered = ring.getNodes(resourceId, candidates.length);
        for (const cell of ordered) {
            if ((load.get(cell) ?? 0) <= cap) return cell;
        }
        // Everything over cap (degenerate) — fall back to the hash primary.
        return ordered[0] ?? candidates[0]!;
    }

    /** Build/cache a UNIFORM ring; rebuilt only when the candidate SET changes (not load). */
    private ringFor(candidates: string[]): ConsistentHashRing {
        const sig = [...candidates].sort().join('|');
        if (!this.cachedRing || sig !== this.cachedCandidatesSig) {
            const ring = new ConsistentHashRing(this.virtualNodesPerCell);
            for (const c of candidates) ring.addNode(c);
            this.cachedRing = ring;
            this.cachedCandidatesSig = sig;
        }
        return this.cachedRing;
    }
}
