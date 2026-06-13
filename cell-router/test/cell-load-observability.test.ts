// cell-router/test/cell-load-observability.test.ts
//
// Per-cell load observability: the poller captures connectionSaturation {live,max}
// from /ready and records it onto the CellDescriptor; it surfaces in /fleet + a
// fleet gauge, and NEVER affects routing (no ring rebuild).

import * as http from 'http';
import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { InMemoryRegistryStore } from '../src/registry-store';
import { CellResolver } from '../src/cell-resolver';
import { RouterServer } from '../src/server';
import { CellHealthPoller, type CellHealthObservation } from '../src/cell-health-poller';
import type { CellDescriptor } from '../src/types';

const SEED: CellDescriptor[] = [
    { cellId: 'cell-1', wsUrl: 'wss://cell-1.gw/ws', drainStatus: 'active' },
    { cellId: 'cell-2', wsUrl: 'wss://cell-2.gw/ws', drainStatus: 'active' },
];

function scriptedProbe(byCell: Record<string, CellHealthObservation>) {
    return async (healthUrl: string): Promise<CellHealthObservation> => {
        const cellId = new URL(healthUrl).host.split('.')[0];
        return byCell[cellId] ?? { saturated: false };
    };
}

describe('per-cell load observability', () => {
    it('poller records load onto the CellDescriptor without firing a ring rebuild', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });
        const rebuildsBefore = resolver.rebuildsApplied();
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({
                'cell-1': { saturated: false, load: { live: 120, max: 200 } },
                'cell-2': { saturated: false, load: { live: 5, max: 200 } },
            }),
        });
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.load).toEqual({ live: 120, max: 200 });
        expect(reg.getCell('cell-2')?.load).toEqual({ live: 5, max: 200 });
        // load is observability only — it must NOT rebuild the ring
        expect(resolver.rebuildsApplied()).toBe(rebuildsBefore);
        expect(resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-2']);
    });

    it('surfaces load in /fleet and the /metrics gauges', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({
                'cell-1': { saturated: false, load: { live: 120, max: 200 } },
                'cell-2': { saturated: false, load: { live: 5, max: 200 } },
            }),
        });
        await poller.pollOnce();
        const server = new RouterServer({ resolver, registry: reg, authorize: () => true });
        const httpServer = await server.listen(0, '127.0.0.1');
        const port = (httpServer.address() as import('net').AddressInfo).port;
        const get = (path: string) =>
            new Promise<{ status: number; body: any }>((resolve, reject) => {
                const r = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
                    let d = '';
                    res.on('data', (c) => (d += c));
                    res.on('end', () => {
                        let body: any = d;
                        try { body = JSON.parse(d); } catch { /* text */ }
                        resolve({ status: res.statusCode ?? 0, body });
                    });
                });
                r.on('error', reject);
                r.end();
            });
        try {
            const fleet = await get('/fleet');
            const c1 = fleet.body.cells.find((c: any) => c.cellId === 'cell-1');
            expect(c1.load).toEqual({ live: 120, max: 200 });

            const metrics = await get('/metrics');
            expect(metrics.body).toContain('cell_router_cell_live_connections{cell="cell-1"} 120');
            expect(metrics.body).toContain('cell_router_fleet_live_connections 125'); // 120+5
            expect(metrics.body).toContain('cell_router_fleet_connection_capacity 400'); // 200+200
        } finally {
            await server.close();
        }
    });

    it('a faulted/unreachable cell does not stamp load', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({ 'cell-1': { saturated: false, error: true } }),
            faultEnterThreshold: 5,
        });
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.load).toBeUndefined();
    });
});
