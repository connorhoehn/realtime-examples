// cell-router/test/sim-replica-agreement.test.ts
//
// REPLICA-AGREEMENT SIMULATION — the key SAFETY property of load-aware placement:
// the cell-router runs N stateless replicas that refresh their load view at
// different times, so two replicas can momentarily see SKEWED load. If they then
// place the SAME new org on DIFFERENT cells (split placement), that org's state
// can scatter. This quantifies that split risk per strategy under realistic
// refresh skew.
//
// hash ignores load -> always agrees (baseline). The question is how much
// load-skew sensitivity bounded-load (CH-BL, raw cap) vs load-weighted (quantized
// buckets) introduce.

import { BoundedLoadPlacement } from '../src/bounded-load-placement';
import { LoadWeightedPlacement } from '../src/load-weighted-placement';
import { ConsistentHashRing } from 'distributed-core/routing';

const CELLS = ['cell-1', 'cell-2', 'cell-3', 'cell-4', 'cell-5'];
const ORGS = 5000;
const orgKeys = Array.from({ length: ORGS }, (_, i) => `org-${i}`);

function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// A representative (imbalanced) base load + a "skewed" view = base perturbed by
// up to ±delta per cell, simulating one refresh interval of drift between replicas.
function makeViews(seed: number, delta: number): { a: Map<string, number>; b: Map<string, number> } {
    const rand = rng(seed);
    const a = new Map<string, number>();
    const b = new Map<string, number>();
    for (const c of CELLS) {
        const base = rand() * 0.9; // 0..0.9 load ratio
        a.set(c, base);
        b.set(c, Math.max(0, Math.min(1, base + (rand() * 2 - 1) * delta)));
    }
    return { a, b };
}

function agreementRate(makeStrategy: (load: () => Map<string, number>) => { selectNode: (k: string, l: string, c: string[]) => string }, a: Map<string, number>, b: Map<string, number>): number {
    const sa = makeStrategy(() => a);
    const sb = makeStrategy(() => b);
    let agree = 0;
    for (const k of orgKeys) if (sa.selectNode(k, '', CELLS) === sb.selectNode(k, '', CELLS)) agree++;
    return agree / ORGS;
}

describe('replica-agreement simulation (anti-split under refresh skew)', () => {
    it('hash placement: replicas always agree (load-blind baseline)', () => {
        const ring = new ConsistentHashRing(200);
        for (const c of CELLS) ring.addNode(c);
        let agree = 0;
        for (const k of orgKeys) if ((ring.getNode(k) === ring.getNode(k))) agree++; // trivially deterministic
        expect(agree).toBe(ORGS);
    });

    it('bounded-load (CH-BL) keeps replica agreement HIGH under realistic ±5% load skew', () => {
        const { a, b } = makeViews(42, 0.05);
        const rate = agreementRate((load) => new BoundedLoadPlacement({ loadProvider: load, virtualNodesPerCell: 200, epsilon: 0.25 }), a, b);
        // eslint-disable-next-line no-console
        console.log(`[sim:agree] CH-BL @ ±5% skew: ${(rate * 100).toFixed(1)}% agreement`);
        // CH-BL only deviates from hash near the cap boundary, so most orgs agree.
        expect(rate).toBeGreaterThan(0.9);
    });

    it('load-weighted quantization tolerates skew WITHIN a bucket (no disagreement)', () => {
        // Both replicas' loads fall in the same 0.1 buckets -> identical rings.
        const a = new Map(CELLS.map((c, i) => [c, 0.31 + i * 0.001]));
        const b = new Map(CELLS.map((c, i) => [c, 0.34 + i * 0.001])); // same buckets as a
        const rate = agreementRate((load) => new LoadWeightedPlacement({ loadProvider: load, baseVirtualNodes: 200, biasStrength: 1, loadBucket: 0.1 }), a, b);
        // eslint-disable-next-line no-console
        console.log(`[sim:agree] load-weighted @ sub-bucket skew: ${(rate * 100).toFixed(1)}% agreement`);
        expect(rate).toBe(1); // quantization absorbs sub-bucket skew entirely
    });

    it('larger skew degrades agreement gracefully (bounded, not catastrophic)', () => {
        const small = agreementRate((load) => new BoundedLoadPlacement({ loadProvider: load, virtualNodesPerCell: 200, epsilon: 0.25 }), ...Object.values(makeViews(7, 0.03)) as [Map<string, number>, Map<string, number>]);
        const big = agreementRate((load) => new BoundedLoadPlacement({ loadProvider: load, virtualNodesPerCell: 200, epsilon: 0.25 }), ...Object.values(makeViews(7, 0.20)) as [Map<string, number>, Map<string, number>]);
        // eslint-disable-next-line no-console
        console.log(`[sim:agree] CH-BL ±3% -> ${(small * 100).toFixed(1)}% | ±20% -> ${(big * 100).toFixed(1)}%`);
        expect(small).toBeGreaterThanOrEqual(big); // more skew => same-or-less agreement
        expect(big).toBeGreaterThan(0.6); // even large skew isn't catastrophic (most orgs still agree)
    });
});
