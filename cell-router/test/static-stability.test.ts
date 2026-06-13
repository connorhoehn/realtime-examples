// cell-router/test/static-stability.test.ts
//
// ROUTER STATIC STABILITY (AWS cell-router doctrine, prior-art steer): GET /cell
// must answer from the in-memory ring/registry cache with ZERO request-path
// dependency on the backing store. The control plane can be down and the data
// plane still resolves correctly from last-good state. These tests LOCK that
// invariant against regression.

import * as http from 'http';
import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { CellResolver } from '../src/cell-resolver';
import { RouterServer } from '../src/server';
import { resolveRequest } from '../src/resolve-request';
import type { CellDescriptor, RegistryStore } from '../src/types';

const SEED: CellDescriptor[] = [
    { cellId: 'cell-1', wsUrl: 'wss://cell-1.gw/ws', drainStatus: 'active' },
    { cellId: 'cell-2', wsUrl: 'wss://cell-2.gw/ws', drainStatus: 'active' },
];

/** A store that loads once, then FAILS every subsequent call (control-plane outage). */
class FlakyStore implements RegistryStore {
    private loaded = false;
    constructor(private readonly seed: CellDescriptor[]) {}
    async list(): Promise<CellDescriptor[]> {
        if (this.loaded) throw new Error('store is DOWN');
        this.loaded = true;
        return this.seed.map((c) => ({ ...c }));
    }
    async put(): Promise<void> {
        throw new Error('store is DOWN');
    }
    async get(): Promise<CellDescriptor | undefined> {
        throw new Error('store is DOWN');
    }
}

describe('router static stability', () => {
    it('resolveRequest is synchronous (no Promise on the request path)', async () => {
        const reg = await DynamicShardRegistry.create({ store: new FlakyStore(SEED) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });
        const out = resolveRequest(resolver, { url: '/cell?org=acme', headers: {} });
        // If the resolve path awaited the store, this would be a Promise.
        expect(typeof (out as any).then).not.toBe('function');
        expect(['cell-1', 'cell-2']).toContain(out.cell.cellId);
    });

    it('GET /cell still resolves after the backing store goes DOWN', async () => {
        const reg = await DynamicShardRegistry.create({ store: new FlakyStore(SEED) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });
        const server = new RouterServer({ resolver, registry: reg });
        const httpServer = await server.listen(0, '127.0.0.1');
        const port = (httpServer.address() as import('net').AddressInfo).port;
        const get = (path: string) =>
            new Promise<{ status: number; body: any }>((resolve, reject) => {
                const r = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
                    let d = '';
                    res.on('data', (c) => (d += c));
                    res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(d) }));
                });
                r.on('error', reject);
                r.end();
            });
        try {
            // Trigger a refresh that will throw inside the store — must NOT brick routing.
            await reg.refresh().catch(() => undefined);
            const res = await get('/cell?org=acme');
            expect(res.status).toBe(200);
            expect(['cell-1', 'cell-2']).toContain(res.body.cellId);
            // deterministic + stable across repeated calls under a dead store
            const again = await get('/cell?org=acme');
            expect(again.body.cellId).toBe(res.body.cellId);
        } finally {
            await server.close();
        }
    });

    it('resolution stays deterministic for the same key (last-good ring)', async () => {
        const reg = await DynamicShardRegistry.create({ store: new FlakyStore(SEED) });
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });
        const first = resolver.resolveKey('org-xyz').cellId;
        for (let i = 0; i < 50; i++) expect(resolver.resolveKey('org-xyz').cellId).toBe(first);
    });
});
