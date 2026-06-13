// cell-router/test/shrink-guard.test.ts
//
// Wave 2a — control-plane SHRINK-GUARD: refresh() must refuse a snapshot that
// mass-evicts routable cells (empty/corrupt store Scan), retaining last-good.

import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { InMemoryRegistryStore } from '../src/registry-store';
import type { CellDescriptor } from '../src/types';

const tenActive = (): CellDescriptor[] =>
    Array.from({ length: 10 }, (_, i) => ({
        cellId: `cell-${i}`,
        wsUrl: `wss://cell-${i}/ws`,
        drainStatus: 'active' as const,
    }));

describe('shrink-guard on refresh()', () => {
    it('rejects a >50% routable drop and retains last-good', async () => {
        const store = new InMemoryRegistryStore(tenActive());
        const warns: string[] = [];
        const reg = await DynamicShardRegistry.create({
            store,
            maxShrinkRatio: 0.5,
            logger: { warn: (m) => warns.push(m) },
        });
        expect(reg.listRoutableCells()).toHaveLength(10);

        // Mutate the store so a refresh would return only 1 active cell (90% drop).
        for (let i = 1; i < 10; i++) await store.put({ cellId: `cell-${i}`, wsUrl: `wss://cell-${i}/ws`, drainStatus: 'failed' });
        let fired = 0;
        reg.onChange(() => { fired++; });

        await reg.refresh();
        expect(reg.listRoutableCells()).toHaveLength(10); // retained — guard rejected
        expect(fired).toBe(0); // no spurious change event
        expect(warns.some((w) => w.includes('SHRINK-GUARD'))).toBe(true);
    });

    it('enforces minRoutableFloor', async () => {
        const store = new InMemoryRegistryStore(tenActive());
        const reg = await DynamicShardRegistry.create({ store, minRoutableFloor: 3 });
        for (let i = 1; i < 10; i++) await store.put({ cellId: `cell-${i}`, wsUrl: `wss://cell-${i}/ws`, drainStatus: 'failed' });
        await reg.refresh(); // would drop to 1 routable < floor 3
        expect(reg.listRoutableCells()).toHaveLength(10);
    });

    it('allows growth, first load, and a small drop within ratio', async () => {
        const store = new InMemoryRegistryStore(tenActive());
        const reg = await DynamicShardRegistry.create({ store, maxShrinkRatio: 0.5 });
        // drop 2 of 10 (20% < 50%) — allowed
        await store.put({ cellId: 'cell-1', wsUrl: 'wss://cell-1/ws', drainStatus: 'failed' });
        await store.put({ cellId: 'cell-2', wsUrl: 'wss://cell-2/ws', drainStatus: 'failed' });
        await reg.refresh();
        expect(reg.listRoutableCells()).toHaveLength(8);
    });
});
