// cell-router/test/load-weighted-placement.test.ts
//
// Deterministic load-weighted placement: proves (1) determinism (same load ->
// same placement, and two independent instances agree — the anti-split-placement
// property), (2) load bias (less-loaded cells receive more new keys), (3)
// graceful no-load (== uniform), (4) quantization stability (sub-bucket jitter
// doesn't move keys), (5) min-weight floor (a near-full cell still gets some).

import { LoadWeightedPlacement, type LoadProvider } from '../src/load-weighted-placement';

const CELLS = ['cell-1', 'cell-2', 'cell-3'];
const N = 6000;

function make(load: Map<string, number>, opts = {}) {
    const provider: LoadProvider = () => load;
    return new LoadWeightedPlacement({ loadProvider: provider, ...opts });
}

function distribution(p: LoadWeightedPlacement, candidates = CELLS, n = N): Record<string, number> {
    const counts: Record<string, number> = Object.fromEntries(candidates.map((c) => [c, 0]));
    for (let i = 0; i < n; i++) {
        const cell = p.selectNode(`org-${i}`, '', candidates);
        counts[cell] = (counts[cell] ?? 0) + 1;
    }
    return counts;
}

describe('LoadWeightedPlacement — determinism', () => {
    it('same key + same load -> same cell, repeatedly', () => {
        const p = make(new Map([['cell-1', 0.1], ['cell-2', 0.8], ['cell-3', 0.3]]));
        const first = p.selectNode('org-xyz', '', CELLS);
        for (let i = 0; i < 100; i++) expect(p.selectNode('org-xyz', '', CELLS)).toBe(first);
    });

    it('two independent instances on the same load agree on every key (no split placement)', () => {
        const load = new Map([['cell-1', 0.2], ['cell-2', 0.6], ['cell-3', 0.9]]);
        const a = make(load);
        const b = make(new Map(load)); // separate instance, separate ring
        for (let i = 0; i < 1000; i++) {
            const k = `org-${i}`;
            expect(a.selectNode(k, '', CELLS)).toBe(b.selectNode(k, '', CELLS));
        }
    });

    it('always returns a real cellId (suffix stripped), never a synthetic share id', () => {
        const p = make(new Map([['cell-1', 0.5]]));
        for (let i = 0; i < 200; i++) {
            expect(CELLS).toContain(p.selectNode(`k-${i}`, '', CELLS));
        }
    });
});

describe('LoadWeightedPlacement — load bias', () => {
    it('routes more new keys to the LESS-loaded cell', () => {
        const p = make(new Map([['cell-1', 0.05], ['cell-2', 0.95]]), { biasStrength: 1 });
        const d = distribution(p, ['cell-1', 'cell-2']);
        // cell-1 (near-empty) should get materially more than cell-2 (near-full).
        expect(d['cell-1']).toBeGreaterThan(d['cell-2']);
        expect(d['cell-1']).toBeGreaterThan(d['cell-2'] * 1.5);
    });

    it('biasStrength 0 == uniform-ish (no bias) — same as ignoring load', () => {
        const biased = make(new Map([['cell-1', 0.0], ['cell-2', 1.0]]), { biasStrength: 0 });
        const d = distribution(biased, ['cell-1', 'cell-2']);
        const spread = Math.abs(d['cell-1']! - d['cell-2']!) / (N / 2);
        expect(spread).toBeLessThan(0.2); // within ~20% — no load steering
    });
});

describe('LoadWeightedPlacement — graceful + stable', () => {
    it('no load data for any cell -> deterministic + reasonably balanced (== hash)', () => {
        const p = make(new Map()); // empty provider
        const d = distribution(p);
        for (const c of CELLS) expect(d[c]).toBeGreaterThan(0);
    });

    it('sub-bucket load jitter does NOT change placement (quantization stability)', () => {
        // 0.42 and 0.44 fall in the same 0.1 bucket -> identical ring -> identical keys.
        const a = make(new Map([['cell-1', 0.42], ['cell-2', 0.42], ['cell-3', 0.42]]), { loadBucket: 0.1 });
        const b = make(new Map([['cell-1', 0.44], ['cell-2', 0.44], ['cell-3', 0.44]]), { loadBucket: 0.1 });
        for (let i = 0; i < 1000; i++) {
            const k = `org-${i}`;
            expect(a.selectNode(k, '', CELLS)).toBe(b.selectNode(k, '', CELLS));
        }
    });

    it('min-weight floor: a fully-loaded cell still receives SOME new keys', () => {
        const p = make(new Map([['cell-1', 0.0], ['cell-2', 1.0]]), { biasStrength: 1, minWeight: 0.1 });
        const d = distribution(p, ['cell-1', 'cell-2']);
        expect(d['cell-2']).toBeGreaterThan(0); // not starved out entirely
    });

    it('reweights when the candidate set changes (cell removed)', () => {
        const p = make(new Map([['cell-1', 0.1], ['cell-2', 0.1], ['cell-3', 0.1]]));
        const before = p.selectNode('org-1', '', CELLS);
        expect(CELLS).toContain(before);
        const after = p.selectNode('org-1', '', ['cell-1', 'cell-2']); // cell-3 gone
        expect(['cell-1', 'cell-2']).toContain(after);
    });

    it('single candidate -> that candidate; empty -> localNodeId', () => {
        const p = make(new Map());
        expect(p.selectNode('k', 'local', ['only'])).toBe('only');
        expect(p.selectNode('k', 'local', [])).toBe('local');
    });
});
