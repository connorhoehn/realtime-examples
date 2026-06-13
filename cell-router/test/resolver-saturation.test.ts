import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { InMemoryRegistryStore } from '../src/registry-store';
import { CellResolver } from '../src/cell-resolver';
import { resolveRequest } from '../src/resolve-request';
import type { CellDescriptor } from '../src/types';

const THREE: CellDescriptor[] = [
    { cellId: 'cell-1', wsUrl: 'wss://1/ws', drainStatus: 'active' },
    { cellId: 'cell-2', wsUrl: 'wss://2/ws', drainStatus: 'active' },
    { cellId: 'cell-3', wsUrl: 'wss://3/ws', drainStatus: 'active' },
];

async function dynResolver(seed = THREE, vnodes = 200) {
    const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(seed) });
    const resolver = new CellResolver(reg, { virtualNodesPerCell: vnodes });
    return { reg, resolver };
}

describe('CellResolver — ring rebuild on registry change (Phase-2)', () => {
    it('auto-rebuilds the ring when a cell is added to the dynamic registry', async () => {
        const { reg, resolver } = await dynResolver(THREE.slice(0, 2));
        expect(resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-2']);
        const before = resolver.rebuildsApplied();
        await reg.upsertCell({ cellId: 'cell-3', wsUrl: 'wss://3/ws', drainStatus: 'active' });
        expect(resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-2', 'cell-3']);
        expect(resolver.rebuildsApplied()).toBe(before + 1);
    });

    it('auto-rebuilds and drops a cell from the ring when it is marked saturated', async () => {
        const { reg, resolver } = await dynResolver();
        expect(resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-2', 'cell-3']);
        await reg.setDrainStatus('cell-2', 'saturated');
        expect(resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-3']);
    });

    it('a healthUrl-only upsert (no routability change) does NOT rebuild the ring', async () => {
        const { reg, resolver } = await dynResolver();
        const before = resolver.rebuildsApplied();
        await reg.upsertCell({
            cellId: 'cell-1',
            wsUrl: 'wss://1/ws',
            drainStatus: 'active',
            healthUrl: 'http://1/ready',
        });
        expect(resolver.rebuildsApplied()).toBe(before);
    });

    it('autoRebuild:false detaches the resolver from registry changes', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(THREE) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200, autoRebuild: false });
        await reg.setDrainStatus('cell-2', 'saturated');
        // Ring is stale by design — still has cell-2.
        expect(resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-2', 'cell-3']);
    });

    it('rebuild() keeps the last good ring if the registry goes to zero routable cells', async () => {
        const { reg, resolver } = await dynResolver(THREE.slice(0, 1));
        expect(resolver.routableCellIds()).toEqual(['cell-1']);
        await reg.setDrainStatus('cell-1', 'saturated'); // now zero routable
        // Refuse to brick routing — retain the last good ring.
        expect(resolver.routableCellIds()).toEqual(['cell-1']);
    });
});

describe('CellResolver — new-vs-existing org saturation semantics (the core thesis)', () => {
    it('excludes a newly-saturated cell from NEW org placement', async () => {
        const { reg, resolver } = await dynResolver();
        // Find some keys that currently land on cell-2.
        const onCell2: string[] = [];
        for (let i = 0; i < 2000 && onCell2.length < 20; i++) {
            const key = `neworg-${i}`;
            if (resolver.resolveKey(key).cellId === 'cell-2') onCell2.push(key);
        }
        expect(onCell2.length).toBeGreaterThan(0);

        await reg.setDrainStatus('cell-2', 'saturated');

        // After saturation, NONE of those keys (as NEW placements) land on cell-2.
        for (const key of onCell2) {
            expect(resolver.resolveKey(key).cellId).not.toBe('cell-2');
        }
        // And no key at all places onto the saturated cell.
        for (let i = 0; i < 1000; i++) {
            expect(resolver.resolveKey(`fresh-${i}`).cellId).not.toBe('cell-2');
        }
    });

    it('keeps an already-mapped (pinned) org resolvable on its saturated home cell', async () => {
        const { reg, resolver } = await dynResolver();
        // An org that lives on cell-2 (client learned cellId on first connect).
        await reg.setDrainStatus('cell-2', 'saturated');

        // Existing org reconnects WITH its cell pin — honored despite saturation.
        const res = resolveRequest(resolver, {
            url: '/cell?org=tenant-x&cell=cell-2',
            headers: {},
        });
        expect(res.cell.cellId).toBe('cell-2');
        expect(res.cell.drainStatus).toBe('saturated');
        expect(res.pinned).toBe(true);
    });

    it('honors the x-cell-id header pin too', async () => {
        const { reg, resolver } = await dynResolver();
        await reg.setDrainStatus('cell-3', 'saturated');
        const res = resolveRequest(resolver, {
            url: '/cell?org=tenant-y',
            headers: { 'x-cell-id': 'cell-3' },
        });
        expect(res.cell.cellId).toBe('cell-3');
        expect(res.pinned).toBe(true);
    });

    it('a NEW org (no pin) gets a fresh ring placement onto an ACTIVE cell', async () => {
        const { reg, resolver } = await dynResolver();
        await reg.setDrainStatus('cell-2', 'saturated');
        const res = resolveRequest(resolver, { url: '/cell?org=brand-new', headers: {} });
        expect(res.pinned).toBe(false);
        expect(res.cell.drainStatus).toBe('active');
        expect(res.cell.cellId).not.toBe('cell-2');
    });

    it('a pin to a VANISHED cell falls back to a fresh ring placement', async () => {
        const { resolver } = await dynResolver();
        const res = resolveRequest(resolver, {
            url: '/cell?org=tenant-z&cell=cell-does-not-exist',
            headers: {},
        });
        expect(res.pinned).toBe(false);
        expect(['cell-1', 'cell-2', 'cell-3']).toContain(res.cell.cellId);
    });

    it('resolveKnownCell returns saturated cells (existing-org path) but ring excludes them', async () => {
        const { reg, resolver } = await dynResolver();
        await reg.setDrainStatus('cell-1', 'saturated');
        // Existing-org lookup still finds it...
        expect(resolver.resolveKnownCell('cell-1')?.drainStatus).toBe('saturated');
        // ...but the new-placement ring does not contain it.
        expect(resolver.routableCellIds()).not.toContain('cell-1');
    });

    it('recovery: a cell flipped back to active rejoins NEW placement', async () => {
        const { reg, resolver } = await dynResolver();
        await reg.setDrainStatus('cell-2', 'saturated');
        expect(resolver.routableCellIds()).not.toContain('cell-2');
        await reg.setDrainStatus('cell-2', 'active');
        expect(resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-2', 'cell-3']);
        // Some new key can now place on cell-2 again.
        let landed = false;
        for (let i = 0; i < 3000 && !landed; i++) {
            if (resolver.resolveKey(`r-${i}`).cellId === 'cell-2') landed = true;
        }
        expect(landed).toBe(true);
    });
});
