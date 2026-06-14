// cell-router/test/sim-remap-stability.test.ts
//
// ROUTING-STABILITY SIMULATION — quantifies the core consistent-hashing claims
// the whole cell architecture rests on, against the REAL CellResolver + dynamic
// registry:
//
//   1. Adding a cell remaps only ~1/(N+1) of orgs (minimal reshuffle).
//   2. Sticky pins => existing orgs NEVER migrate on a cell add (the
//      "ADD-EMPTY, never migrate" invariant — the load-bearing simplifier).
//   3. Removing a cell moves ONLY that cell's orgs (~1/N), not the whole fleet.
//
// These are the properties that make "grow the fleet without moving anyone's
// state" safe; this locks them numerically.

import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { InMemoryRegistryStore } from '../src/registry-store';
import { CellResolver } from '../src/cell-resolver';
import type { CellDescriptor } from '../src/types';

function cells(n: number): CellDescriptor[] {
    return Array.from({ length: n }, (_, i) => ({
        cellId: `cell-${i + 1}`,
        wsUrl: `wss://${i + 1}/ws`,
        drainStatus: 'active' as const,
    }));
}

const ORGS = 5000;
const orgKeys = Array.from({ length: ORGS }, (_, i) => `org-${i}`);

describe('routing-stability simulation', () => {
    it('adding a cell remaps only ~1/(N+1) of orgs (no-pin ring placement)', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(cells(5)) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });

        const before = new Map(orgKeys.map((k) => [k, resolver.resolveKey(k).cellId]));
        await reg.upsertCell({ cellId: 'cell-6', wsUrl: 'wss://6/ws', drainStatus: 'active' }); // ring rebuilds
        let moved = 0;
        for (const k of orgKeys) if (resolver.resolveKey(k).cellId !== before.get(k)) moved++;

        const movedFrac = moved / ORGS;
        const expected = 1 / 6; // ~1/(N+1)
        // eslint-disable-next-line no-console
        console.log(`[sim:add] moved ${moved}/${ORGS} = ${(movedFrac * 100).toFixed(1)}% (expected ~${(expected * 100).toFixed(1)}%)`);
        // within a reasonable band of the consistent-hash ideal
        expect(movedFrac).toBeGreaterThan(expected * 0.5);
        expect(movedFrac).toBeLessThan(expected * 1.7);
        // and ALL movement is ONTO the new cell (consistent hashing only steals
        // from existing cells into the newcomer, never reshuffles among old ones)
        for (const k of orgKeys) {
            const now = resolver.resolveKey(k).cellId;
            if (now !== before.get(k)) expect(now).toBe('cell-6');
        }
    });

    it('sticky pins => ZERO existing orgs migrate when a cell is added (never-migrate invariant)', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(cells(5)) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });

        const pinned = new Map(orgKeys.map((k) => [k, resolver.resolveKey(k).cellId])); // client persists this
        await reg.upsertCell({ cellId: 'cell-6', wsUrl: 'wss://6/ws', drainStatus: 'active' });

        let moved = 0;
        for (const k of orgKeys) {
            // existing org replays its pin -> resolveKnownCell honors it regardless of the new ring
            const home = resolver.resolveKnownCell(pinned.get(k)!);
            if (!home || home.cellId !== pinned.get(k)) moved++;
        }
        expect(moved).toBe(0); // the load-bearing simplifier: add-empty never moves existing orgs
    });

    it('removing a cell re-places ONLY that cell\'s orgs (~1/N), not the fleet', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(cells(5)) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });

        const before = new Map(orgKeys.map((k) => [k, resolver.resolveKey(k).cellId]));
        const onCell3 = orgKeys.filter((k) => before.get(k) === 'cell-3');
        // drain+remove cell-3 (its orgs' pins vanish -> they re-place; others stick)
        await reg.setDrainStatus('cell-3', 'draining'); // excluded from ring
        let movedOffOthers = 0;
        for (const k of orgKeys) {
            if (before.get(k) === 'cell-3') continue;
            if (resolver.resolveKey(k).cellId !== before.get(k)) movedOffOthers++;
        }
        // eslint-disable-next-line no-console
        console.log(`[sim:remove] cell-3 held ${onCell3.length} orgs; orgs on OTHER cells that moved: ${movedOffOthers}`);
        // orgs NOT on the removed cell keep their placement (consistent hashing)
        expect(movedOffOthers).toBe(0);
        // and cell-3's orgs now resolve elsewhere (re-placed onto remaining cells)
        for (const k of onCell3) expect(resolver.resolveKey(k).cellId).not.toBe('cell-3');
    });
});
