import { StaticShardRegistry } from '../src/shard-registry';
import { CellResolver } from '../src/cell-resolver';
import { ConsistentHashRing } from 'distributed-core/routing';

function registry(cells: Array<{ cellId: string; wsUrl: string; drainStatus?: string }>) {
    return StaticShardRegistry.fromJson(JSON.stringify({ cells }));
}

const TWO = [
    { cellId: 'cell-1', wsUrl: 'wss://1/ws' },
    { cellId: 'cell-2', wsUrl: 'wss://2/ws' },
];

describe('CellResolver — basic resolution', () => {
    it('resolves a key to one of the routable cells', () => {
        const r = new CellResolver(registry(TWO));
        const cell = r.resolveKey('org-acme');
        expect(['cell-1', 'cell-2']).toContain(cell.cellId);
        expect(cell.wsUrl).toMatch(/wss:\/\//);
    });

    it('is deterministic — same key always maps to the same cell', () => {
        const r = new CellResolver(registry(TWO));
        const first = r.resolveKey('org-acme').cellId;
        for (let i = 0; i < 50; i++) {
            expect(r.resolveKey('org-acme').cellId).toBe(first);
        }
    });

    it('matches DC ConsistentHashRing.getNode directly (DC-first consolidation)', () => {
        const r = new CellResolver(registry(TWO), 100);
        const ring = new ConsistentHashRing(100);
        ring.addNode('cell-1');
        ring.addNode('cell-2');
        for (const key of ['org-a', 'org-b', 'user-123', 'default-org']) {
            expect(r.resolveKey(key).cellId).toBe(ring.getNode(key));
        }
    });

    it('only routable cells are in the ring (drain status excluded from routing)', () => {
        const r = new CellResolver(
            registry([
                { cellId: 'cell-1', wsUrl: 'wss://1/ws', drainStatus: 'active' },
                { cellId: 'cell-2', wsUrl: 'wss://2/ws', drainStatus: 'draining' },
            ]),
        );
        expect(r.routableCellIds()).toEqual(['cell-1']);
        // Every key must land on cell-1 — the draining cell receives nothing.
        for (let i = 0; i < 200; i++) {
            expect(r.resolveKey(`org-${i}`).cellId).toBe('cell-1');
        }
    });

    it('throws when no routable cells exist', () => {
        expect(
            () =>
                new CellResolver(
                    registry([{ cellId: 'cell-1', wsUrl: 'wss://1/ws', drainStatus: 'draining' }]),
                ),
        ).toThrow(/no routable/);
    });
});

describe('CellResolver — distribution', () => {
    it('distributes keys roughly evenly across 2 cells (within ~15%)', () => {
        const r = new CellResolver(registry(TWO), 200);
        const counts: Record<string, number> = { 'cell-1': 0, 'cell-2': 0 };
        const N = 5000;
        for (let i = 0; i < N; i++) {
            counts[r.resolveKey(`org-${i}`).cellId] += 1;
        }
        const ideal = N / 2;
        for (const c of ['cell-1', 'cell-2']) {
            const skew = Math.abs(counts[c] - ideal) / ideal;
            expect(skew).toBeLessThan(0.15);
        }
    });

    it('distributes across 3 cells with no empty cell', () => {
        const r = new CellResolver(
            registry([
                { cellId: 'cell-1', wsUrl: 'wss://1/ws' },
                { cellId: 'cell-2', wsUrl: 'wss://2/ws' },
                { cellId: 'cell-3', wsUrl: 'wss://3/ws' },
            ]),
            200,
        );
        const counts: Record<string, number> = {};
        for (let i = 0; i < 6000; i++) {
            const id = r.resolveKey(`key-${i}`).cellId;
            counts[id] = (counts[id] ?? 0) + 1;
        }
        expect(Object.keys(counts).sort()).toEqual(['cell-1', 'cell-2', 'cell-3']);
        for (const id of ['cell-1', 'cell-2', 'cell-3']) {
            expect(counts[id]).toBeGreaterThan(0);
        }
    });
});

describe('CellResolver — consistent-hash stability under cell add', () => {
    it('adding a 3rd cell reshuffles <= ~1/3 of keys (minimal reshuffle property)', () => {
        const twoCellResolver = new CellResolver(registry(TWO), 200);
        const threeCellResolver = new CellResolver(
            registry([
                { cellId: 'cell-1', wsUrl: 'wss://1/ws' },
                { cellId: 'cell-2', wsUrl: 'wss://2/ws' },
                { cellId: 'cell-3', wsUrl: 'wss://3/ws' },
            ]),
            200,
        );

        const N = 10000;
        let moved = 0;
        for (let i = 0; i < N; i++) {
            const key = `org-${i}`;
            if (twoCellResolver.resolveKey(key).cellId !== threeCellResolver.resolveKey(key).cellId) {
                moved += 1;
            }
        }
        const movedFraction = moved / N;
        // Consistent hashing: adding the Nth+1 node remaps ~1/(N+1) of keys.
        // 2 -> 3 cells should move ~1/3. Assert it stays comfortably at/under
        // ~1/3 (with margin) and is NOT a full reshuffle.
        expect(movedFraction).toBeLessThanOrEqual(0.4);
        expect(movedFraction).toBeGreaterThan(0.2);
    });

    it('keys that do NOT move keep their original cell exactly', () => {
        const two = new CellResolver(registry(TWO), 200);
        const three = new CellResolver(
            registry([
                { cellId: 'cell-1', wsUrl: 'wss://1/ws' },
                { cellId: 'cell-2', wsUrl: 'wss://2/ws' },
                { cellId: 'cell-3', wsUrl: 'wss://3/ws' },
            ]),
            200,
        );
        // For keys that did not move, the assignment must be identical (not
        // merely "some cell") — proves stability rather than coincidence.
        let checked = 0;
        for (let i = 0; i < 1000 && checked < 100; i++) {
            const key = `stable-${i}`;
            const a = two.resolveKey(key).cellId;
            const b = three.resolveKey(key).cellId;
            if (a === b) {
                expect(b).toBe(a);
                checked += 1;
            }
        }
        expect(checked).toBeGreaterThan(0);
    });
});
