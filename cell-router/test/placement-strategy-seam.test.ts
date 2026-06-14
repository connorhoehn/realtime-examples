// cell-router/test/placement-strategy-seam.test.ts
//
// Wave-0 PlacementStrategy seam (cell-architecture evolution roadmap). Proves:
//   1. Default (no strategy) is unchanged — cached-ring placement.
//   2. Injecting DC's HashPlacement is BEHAVIOUR-IDENTICAL to the default
//      (so adopting the seam never remaps an org).
//   3. Injecting LeastLoadedPlacement steers NEW-org placement to the emptiest
//      cell (the measured-skew corrector).
//   4. The strategy governs ONLY new-org placement (resolveKey); the sticky
//      resolveKnownCell pin path is untouched.

import { CellResolver } from '../src/cell-resolver';
import { HashPlacement, LeastLoadedPlacement } from 'distributed-core/routing';
import type { ResourceHandle } from 'distributed-core/routing';
import { StaticShardRegistry } from '../src/shard-registry';
import type { CellDescriptor } from '../src/types';

const CELLS: CellDescriptor[] = [
    { cellId: 'cell-1', wsUrl: 'wss://1/ws', drainStatus: 'active' },
    { cellId: 'cell-2', wsUrl: 'wss://2/ws', drainStatus: 'active' },
    { cellId: 'cell-3', wsUrl: 'wss://3/ws', drainStatus: 'active' },
];

function reg() {
    return new StaticShardRegistry(CELLS);
}

describe('PlacementStrategy seam — default (no strategy)', () => {
    it('places via the cached ring, unchanged', () => {
        const r = new CellResolver(reg(), { virtualNodesPerCell: 100 });
        const id = r.resolveKey('org-acme').cellId;
        expect(['cell-1', 'cell-2', 'cell-3']).toContain(id);
        // deterministic
        for (let i = 0; i < 20; i++) expect(r.resolveKey('org-acme').cellId).toBe(id);
    });
});

describe('PlacementStrategy seam — HashPlacement is behaviour-identical', () => {
    it('every key maps to the SAME cell under default ring and injected HashPlacement', () => {
        const def = new CellResolver(reg(), { virtualNodesPerCell: 100 });
        const hashed = new CellResolver(reg(), {
            virtualNodesPerCell: 100,
            placement: new HashPlacement(100),
        });
        for (let i = 0; i < 1000; i++) {
            const k = `org-${i}`;
            expect(hashed.resolveKey(k).cellId).toBe(def.resolveKey(k).cellId);
        }
    });
});

describe('PlacementStrategy seam — LeastLoadedPlacement steers to emptiest cell', () => {
    it('routes new orgs to the cell with the fewest current resources', () => {
        // Simulate load: cell-1 + cell-2 are heavily loaded, cell-3 empty.
        const load: ResourceHandle[] = [];
        for (let i = 0; i < 50; i++) {
            load.push({ resourceId: `a${i}`, ownerNodeId: 'cell-1', metadata: {}, claimedAt: 0, version: 1 });
            load.push({ resourceId: `b${i}`, ownerNodeId: 'cell-2', metadata: {}, claimedAt: 0, version: 1 });
        }
        const r = new CellResolver(reg(), {
            virtualNodesPerCell: 100,
            placement: new LeastLoadedPlacement(() => load),
        });
        // Every fresh org should land on the emptiest cell (cell-3).
        for (let i = 0; i < 25; i++) {
            expect(r.resolveKey(`fresh-${i}`).cellId).toBe('cell-3');
        }
    });
});

describe('PlacementStrategy seam — sticky pin path is untouched', () => {
    it('resolveKnownCell ignores the strategy and returns the pinned cell', () => {
        const r = new CellResolver(reg(), {
            virtualNodesPerCell: 100,
            // A strategy that would always pick cell-3 for new orgs...
            placement: new LeastLoadedPlacement(() => []),
        });
        // ...does NOT affect an explicit existing-org pin.
        expect(r.resolveKnownCell('cell-1')?.cellId).toBe('cell-1');
        expect(r.resolveKnownCell('cell-2')?.cellId).toBe('cell-2');
    });
});

describe('PlacementStrategy seam — placementName() (operator visibility)', () => {
    it("defaults to 'hash-ring' when no strategy is injected", () => {
        const r = new CellResolver(reg(), { virtualNodesPerCell: 100 });
        expect(r.placementName()).toBe('hash-ring');
    });

    it("reports the injected strategy's class name", () => {
        const r = new CellResolver(reg(), {
            virtualNodesPerCell: 100,
            placement: new LeastLoadedPlacement(() => []),
        });
        expect(r.placementName()).toBe('LeastLoadedPlacement');
    });
});
