// cell-router/src/load-weighted-placement.ts
//
// DETERMINISTIC load-weighted new-org placement (PlacementStrategy).
//
// Steers NEW orgs toward less-loaded cells by giving each cell virtual-node
// weight inversely proportional to its observed connection load (CellDescriptor
// .load, captured by the poller from /ready). Lower load -> more vnodes -> more
// new keys land there.
//
// WHY THIS OVER DC's LeastLoadedPlacement: LeastLoadedPlacement is load-TIME and
// non-deterministic (picks the momentarily-emptiest node per call), so two
// router replicas with different load snapshots could place the SAME new org on
// DIFFERENT cells -> split placement -> the org's state scattered across cells.
// This strategy is DETERMINISTIC within a "load epoch": it QUANTIZES load into
// coarse buckets and rebuilds a weighted ConsistentHashRing only when the
// bucketed snapshot changes, so minor per-replica timing differences don't move
// keys, and getNode(key) is a pure function of (key, candidates, bucketedLoad).
// Two replicas on the same registry state produce identical placements.
//
// SCOPE: governs NEW-org placement only (resolveKey). Existing orgs resolve via
// the sticky resolveKnownCell pin path, which never consults a PlacementStrategy
// — so a load-time decision can never re-home an org off its live state.
//
// SAFETY: ships DORMANT — only used when the resolver is constructed with this
// strategy (CELL_PLACEMENT=load-weighted), default is the cached hash ring.
// Activation is an operator decision for a real 3+ cell fleet.

import { ConsistentHashRing } from 'distributed-core/routing';
import type { PlacementStrategy } from 'distributed-core/routing';

/** Returns cellId -> load ratio in [0,1] (live/max). Missing cells = no reading. */
export type LoadProvider = () => Map<string, number>;

export interface LoadWeightedPlacementOptions {
    loadProvider: LoadProvider;
    /** Base virtual nodes for a zero-load cell. Default 100 (matches the ring default). */
    baseVirtualNodes?: number;
    /**
     * How strongly load reduces a cell's weight. 0 = no bias (uniform, == hash),
     * 1 = a fully-loaded cell is reduced to {@link minWeight}. Default 0.5.
     */
    biasStrength?: number;
    /**
     * Floor on a cell's weight so even a near-full cell keeps SOME share (never
     * zero-starved out of the ring). Default 0.1.
     */
    minWeight?: number;
    /**
     * Load quantization bucket size for cross-replica determinism. Load is
     * rounded to the nearest multiple of this before weighting, so sub-bucket
     * timing jitter between replicas doesn't change the ring. Default 0.1 (10%).
     */
    loadBucket?: number;
}

export class LoadWeightedPlacement implements PlacementStrategy {
    private readonly loadProvider: LoadProvider;
    private readonly baseVirtualNodes: number;
    private readonly biasStrength: number;
    private readonly minWeight: number;
    private readonly loadBucket: number;

    private cachedRing: ConsistentHashRing | null = null;
    /** Signature of (candidates + bucketed load) the cached ring was built from. */
    private cachedSignature = '';

    constructor(opts: LoadWeightedPlacementOptions) {
        this.loadProvider = opts.loadProvider;
        this.baseVirtualNodes = Math.max(1, opts.baseVirtualNodes ?? 100);
        this.biasStrength = clamp(opts.biasStrength ?? 0.5, 0, 1);
        this.minWeight = clamp(opts.minWeight ?? 0.1, 0.01, 1);
        this.loadBucket = clamp(opts.loadBucket ?? 0.1, 0.001, 1);
    }

    selectNode(resourceId: string, localNodeId: string, candidates: string[]): string {
        if (candidates.length === 0) return localNodeId;
        if (candidates.length === 1) return candidates[0]!;

        const load = this.loadProvider();
        // Build a deterministic signature from sorted candidates + their BUCKETED
        // load. Same signature => reuse the cached ring (no rebuild, no drift).
        const sorted = [...candidates].sort();
        const buckets = sorted.map((c) => this.bucket(load.get(c)));
        const signature = sorted.map((c, i) => `${c}:${buckets[i]}`).join('|');

        if (!this.cachedRing || signature !== this.cachedSignature) {
            this.cachedRing = this.buildWeightedRing(sorted, buckets);
            this.cachedSignature = signature;
        }
        const chosen = this.cachedRing.getNode(resourceId);
        // The ring holds weighted SYNTHETIC ids (`<cellId>#<share>`); map back.
        return chosen ? stripShare(chosen) : candidates[0]!;
    }

    /** Quantize a load ratio (or absent = 0) to a coarse bucket index for stability. */
    private bucket(ratio: number | undefined): number {
        if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return 0;
        const r = clamp(ratio, 0, 1);
        return Math.round(r / this.loadBucket);
    }

    /**
     * Weighted consistent hashing via synthetic shares: DC's ConsistentHashRing
     * has a fixed vnode count per addNode(), so to give cells DIFFERENT weights
     * in one ring we add each cell under `shares` distinct synthetic ids
     * (`<cellId>#<s>`). More shares -> proportionally more ring coverage -> more
     * keys. selectNode() strips the `#<s>` suffix to recover the real cell.
     *
     * shares = round(weight * SHARE_SCALE), weight in [minWeight, 1]; the ring's
     * per-id vnode count is base/SHARE_SCALE so a full-weight cell totals ~base
     * vnodes (good distribution) and a min-weight cell totals proportionally
     * fewer. Deterministic given (candidates, bucketed load).
     */
    private buildWeightedRing(sortedCandidates: string[], buckets: number[]): ConsistentHashRing {
        const perShareVnodes = Math.max(1, Math.round(this.baseVirtualNodes / SHARE_SCALE));
        const ring = new ConsistentHashRing(perShareVnodes);
        for (let i = 0; i < sortedCandidates.length; i++) {
            const cell = sortedCandidates[i]!;
            const ratio = clamp(buckets[i]! * this.loadBucket, 0, 1);
            const weight = Math.max(this.minWeight, 1 - ratio * this.biasStrength);
            const shares = Math.max(1, Math.round(weight * SHARE_SCALE));
            for (let s = 0; s < shares; s++) ring.addNode(`${cell}${SHARE_SEP}${s}`);
        }
        return ring;
    }
}

/** Granularity of per-cell weighting (max shares for a zero-load cell). */
const SHARE_SCALE = 12;
const SHARE_SEP = '#';

/** Recover the real cellId from a weighted synthetic ring id `<cellId>#<share>`. */
function stripShare(syntheticId: string): string {
    const idx = syntheticId.lastIndexOf(SHARE_SEP);
    return idx === -1 ? syntheticId : syntheticId.slice(0, idx);
}

function clamp(n: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, n));
}
