// cell-router/test/drainstatus-persistence.test.ts
//
// REGRESSION: all four CellDrainStatus values must survive a store round-trip
// AND a DynamicShardRegistry.refresh() (router-restart-equivalent). The original
// 'failed'-state tests only checked the in-process cache, which masked that
// registry-store's normaliseStatus coerced 'failed' -> 'active' on persistence.

import { InMemoryRegistryStore } from '../src/registry-store';
import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import type { CellDescriptor, CellDrainStatus } from '../src/types';

const ALL_STATUSES: CellDrainStatus[] = ['active', 'draining', 'saturated', 'failed'];

const seed = (): CellDescriptor[] =>
    ALL_STATUSES.map((s, i) => ({ cellId: `cell-${i}`, wsUrl: `wss://${i}/ws`, drainStatus: s }));

describe('registry-store — drainStatus persistence round-trips ALL four states', () => {
    it('InMemoryRegistryStore preserves every status through put + list', async () => {
        const store = new InMemoryRegistryStore(seed());
        const byId = new Map((await store.list()).map((c) => [c.cellId, c.drainStatus]));
        ALL_STATUSES.forEach((s, i) => expect(byId.get(`cell-${i}`)).toBe(s));
    });

    it("does NOT coerce 'failed' to 'active' (the masked bug)", async () => {
        const store = new InMemoryRegistryStore([
            { cellId: 'c', wsUrl: 'wss://c/ws', drainStatus: 'failed' },
        ]);
        await store.put({ cellId: 'c', wsUrl: 'wss://c/ws', drainStatus: 'failed' });
        expect((await store.get('c'))?.drainStatus).toBe('failed');
    });
});

describe('DynamicShardRegistry — failed survives refresh() (router-restart equivalent)', () => {
    it('a cell marked failed stays failed after a reload from the store', async () => {
        const store = new InMemoryRegistryStore(seed());
        const reg = await DynamicShardRegistry.create({ store });
        await reg.setDrainStatus('cell-0', 'failed'); // active -> failed, persisted
        expect(reg.getCell('cell-0')?.drainStatus).toBe('failed'); // cache
        await reg.refresh(); // reload from store — the path that exposed the bug
        expect(reg.getCell('cell-0')?.drainStatus).toBe('failed'); // survived
        // and a brand-new registry built from the same store sees it too
        const reg2 = await DynamicShardRegistry.create({ store });
        expect(reg2.getCell('cell-0')?.drainStatus).toBe('failed');
        expect(reg2.listRoutableCells().map((c) => c.cellId)).not.toContain('cell-0');
    });
});
