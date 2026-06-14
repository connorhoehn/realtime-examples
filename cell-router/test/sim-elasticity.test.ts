// cell-router/test/sim-elasticity.test.ts
//
// ELASTICITY SIMULATION — validates how the fleet stays under per-cell saturation
// as it grows, and exposes a SHARP finding about which signal actually protects a
// cell.
//
// FINDING: a FLEET-AVERAGE capacity trigger (the FleetCapacityHigh alert's
// signal) is INSUFFICIENT on its own — under add-empty + never-migrate, adding an
// empty cell dilutes the fleet AVERAGE but cannot relieve an already-hot cell (its
// load stays and it keeps drawing ~1/N of new orgs). The real per-cell protector
// is the POLLER's per-cell SATURATION -> exclude-from-ring mechanism: a hot cell
// stops attracting new orgs. This sim shows fleet-trigger-alone melts cells, while
// per-cell-saturation-exclude bounds every cell — so BOTH signals are needed
// (per-cell saturation = protect the cell; fleet capacity = provision ahead).

import { ConsistentHashRing } from 'distributed-core/routing';

const CAP = 1000;
const ORG_LOAD = 8;
const TOTAL_ORGS = 3000;
const SAT_THRESHOLD = 0.9; // poller marks a cell saturated at 90% fill

function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Result { maxFill: number; finalCells: number; saturatedEvents: number }

function simulate(opts: { fleetTrigger: number; perCellSaturation: boolean; seed?: number }): Result {
    const { fleetTrigger, perCellSaturation } = opts;
    const rand = rng(opts.seed ?? 1);
    let cellCount = 3;
    const load = new Map<string, number>(Array.from({ length: cellCount }, (_, i) => [`cell-${i + 1}`, 0]));
    let maxFill = 0;
    let saturatedEvents = 0;

    const routable = () => {
        const ids = [...load.keys()];
        const open = perCellSaturation ? ids.filter((c) => (load.get(c) ?? 0) / CAP < SAT_THRESHOLD) : ids;
        return open.length > 0 ? open : ids; // never zero-route (last-good)
    };
    let ring = buildRing(routable());
    const addCell = () => { cellCount++; load.set(`cell-${cellCount}`, 0); };

    for (let i = 0; i < TOTAL_ORGS; i++) {
        const size = Math.max(1, Math.round(ORG_LOAD * (0.5 + rand())));
        ring = buildRing(routable()); // ring tracks the routable (non-saturated) set
        const cell = ring.getNode(`org-${i}`) ?? `cell-1`;
        load.set(cell, (load.get(cell) ?? 0) + size);

        const fill = (load.get(cell) ?? 0) / CAP;
        if (fill > maxFill) maxFill = fill;
        if (fill >= 1) saturatedEvents++;

        // provision-ahead: add an empty cell when fleet headroom is low, OR when
        // every cell is saturated (perCellSaturation forces growth).
        const fleetFill = sum([...load.values()]) / (cellCount * CAP);
        const allSaturated = perCellSaturation && routable().every((c) => (load.get(c) ?? 0) / CAP >= SAT_THRESHOLD);
        if ((fleetTrigger > 0 && fleetFill > fleetTrigger) || allSaturated) addCell();
    }
    return { maxFill, finalCells: cellCount, saturatedEvents };
}

function buildRing(ids: string[]): ConsistentHashRing { const r = new ConsistentHashRing(200); for (const id of ids) r.addNode(id); return r; }
function sum(xs: number[]): number { return xs.reduce((a, b) => a + b, 0); }

describe('elasticity simulation', () => {
    it('FLEET-AVERAGE trigger ALONE is insufficient — cells still saturate (the finding)', () => {
        const r = simulate({ fleetTrigger: 0.7, perCellSaturation: false });
        // eslint-disable-next-line no-console
        console.log(`[sim:elastic] fleet-trigger-only @70%: maxFill=${r.maxFill.toFixed(2)} cells=${r.finalCells} saturatedEvents=${r.saturatedEvents}`);
        expect(r.maxFill).toBeGreaterThan(1); // a cell melts despite fleet-trigger
        expect(r.saturatedEvents).toBeGreaterThan(0);
    });

    it('PER-CELL saturation-exclude bounds every cell (the poller mechanism)', () => {
        const r = simulate({ fleetTrigger: 0.7, perCellSaturation: true });
        // eslint-disable-next-line no-console
        console.log(`[sim:elastic] saturation-exclude + trigger: maxFill=${r.maxFill.toFixed(2)} cells=${r.finalCells} saturatedEvents=${r.saturatedEvents}`);
        // No cell materially exceeds the saturation threshold (+ one in-flight org).
        expect(r.maxFill).toBeLessThan(SAT_THRESHOLD + 0.15);
        expect(r.saturatedEvents).toBe(0);
        expect(r.finalCells).toBeGreaterThanOrEqual(20); // provisioned for the volume
    });

    it('fixed fleet (no elasticity, no saturation handling) melts hard — the baseline', () => {
        const r = simulate({ fleetTrigger: 0, perCellSaturation: false });
        // eslint-disable-next-line no-console
        console.log(`[sim:elastic] fixed-3 baseline: maxFill=${r.maxFill.toFixed(2)} cells=${r.finalCells}`);
        expect(r.maxFill).toBeGreaterThan(5); // catastrophic without any protection
    });
});
