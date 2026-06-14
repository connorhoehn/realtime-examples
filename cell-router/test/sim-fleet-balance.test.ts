// cell-router/test/sim-fleet-balance.test.ts
//
// FLEET-BALANCE SIMULATION (local stand-in for EKS validation): simulates a fleet
// with orgs arriving over time + accumulating load, comparing three NEW-org
// placement strategies — plain HASH (load-blind), the reweighted-ring
// LoadWeightedPlacement, and CH-BL (BoundedLoadPlacement). Quantifies the open
// "is load-aware placement worth it?" question with numbers.
//
// FINDING (logged + asserted below): plain hash is already well-balanced for
// many small orgs (CoV ~0.06); the REWEIGHTED-RING load-weighting OVER-corrects
// and WORSENS balance (quantized reweighting lumps keys); CH-BL keeps hash-level
// balance when balanced AND bounds the hot cell under whale load — the right tool
// if load-aware placement is ever activated.

import { LoadWeightedPlacement, type LoadProvider } from '../src/load-weighted-placement';
import { BoundedLoadPlacement } from '../src/bounded-load-placement';
import { ConsistentHashRing } from 'distributed-core/routing';

function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a |= 0; a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

interface SimResult { cov: number; maxOverAvg: number; loads: Record<string, number> }

function simulate(opts: {
    cells: string[]; maxCap: number; orgs: number; seed: number; whaleRate: number;
    place: (orgId: string, load: Map<string, number>) => string;
}): SimResult {
    const { cells, maxCap, orgs, seed, whaleRate, place } = opts;
    const live: Record<string, number> = Object.fromEntries(cells.map((c) => [c, 0]));
    const rand = rng(seed);
    for (let i = 0; i < orgs; i++) {
        const size = rand() < whaleRate ? 120 + Math.floor(rand() * 380) : 1 + Math.floor(rand() * 12);
        const load = new Map(cells.map((c) => [c, live[c]! / maxCap]));
        live[place(`org-${i}`, load)] += size;
    }
    const vals = Object.values(live);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
    return {
        cov: mean > 0 ? Math.sqrt(variance) / mean : 0,
        maxOverAvg: mean > 0 ? Math.max(...vals) / mean : 1,
        loads: live,
    };
}

const CELLS = ['cell-1', 'cell-2', 'cell-3', 'cell-4', 'cell-5'];
const MAXCAP = 5000;

function hashPlacer() {
    const ring = new ConsistentHashRing(200);
    for (const c of CELLS) ring.addNode(c);
    return (orgId: string) => ring.getNode(orgId) ?? CELLS[0]!;
}
function strategyPlacer(s: { selectNode: (k: string, l: string, c: string[]) => string; loadProvider?: LoadProvider }) {
    return (orgId: string, load: Map<string, number>) => {
        (s as { loadProvider: LoadProvider }).loadProvider = () => load;
        return s.selectNode(orgId, '', CELLS);
    };
}

function runAll(seed: number, orgs: number, whaleRate: number) {
    const hash = hashPlacer();
    const lw = new LoadWeightedPlacement({ loadProvider: () => new Map(), baseVirtualNodes: 200, biasStrength: 1 });
    const chbl = new BoundedLoadPlacement({ loadProvider: () => new Map(), virtualNodesPerCell: 200, epsilon: 0.25 });
    const common = { cells: CELLS, maxCap: MAXCAP, orgs, seed, whaleRate };
    return {
        hash: simulate({ ...common, place: (o) => hash(o) }),
        lw: simulate({ ...common, place: strategyPlacer(lw) }),
        chbl: simulate({ ...common, place: strategyPlacer(chbl) }),
    };
}

describe('fleet-balance simulation', () => {
    it('balanced regime (mostly small orgs): hash is good, reweighted-LW worsens, CH-BL matches hash', () => {
        const r = runAll(12345, 4000, 0.04);
        log('balanced', r);
        // Hash is already well-balanced for many small orgs.
        expect(r.hash.cov).toBeLessThan(0.12);
        // The reweighted-ring strategy does NOT beat hash here (it over-corrects).
        expect(r.lw.cov).toBeGreaterThan(r.hash.cov);
        // CH-BL must NOT worsen a balanced fleet (the reweighted-LW failure mode):
        // it stays close to hash and never lumps.
        expect(r.chbl.cov).toBeLessThan(r.hash.cov * 1.5);
        expect(r.chbl.cov).toBeLessThan(r.lw.cov); // strictly better than reweighted-LW
    });

    it('whale-heavy regime: CH-BL bounds the hottest cell better than load-blind hash', () => {
        const r = runAll(777, 2500, 0.18);
        log('whale-heavy', r);
        // CH-BL caps each cell near (1+epsilon)*avg, so its hottest cell is closer
        // to the mean than hash's (which can stack whales on one cell).
        expect(r.chbl.maxOverAvg).toBeLessThanOrEqual(r.hash.maxOverAvg);
    });

    it('CH-BL is deterministic (same arrivals -> same fleet) — anti-split-placement', () => {
        const run = () => {
            const chbl = new BoundedLoadPlacement({ loadProvider: () => new Map(), virtualNodesPerCell: 200, epsilon: 0.25 });
            return simulate({ cells: CELLS, maxCap: MAXCAP, orgs: 1500, seed: 999, whaleRate: 0.1, place: strategyPlacer(chbl) });
        };
        expect(run().loads).toEqual(run().loads);
    });
});

function log(label: string, r: { hash: SimResult; lw: SimResult; chbl: SimResult }): void {
    const f = (x: SimResult) => `CoV=${x.cov.toFixed(3)} max/avg=${x.maxOverAvg.toFixed(2)}`;
    // eslint-disable-next-line no-console
    console.log(`[sim:${label}] hash ${f(r.hash)} | reweighted-LW ${f(r.lw)} | CH-BL ${f(r.chbl)}`);
}
