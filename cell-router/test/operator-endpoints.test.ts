// cell-router/test/operator-endpoints.test.ts
//
// Wave 2a — operator drain/cordon write surface + /fleet + /cell/lookup +
// observability gauges. Validates auth gating, fail-closed drain semantics,
// 404/405/409/501, and that /cell/lookup records no resolution metric.

import * as http from 'http';
import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { InMemoryRegistryStore } from '../src/registry-store';
import { StaticShardRegistry } from '../src/shard-registry';
import { CellResolver } from '../src/cell-resolver';
import { RouterServer } from '../src/server';
import { CellHealthPoller } from '../src/cell-health-poller';
import type { CellDescriptor } from '../src/types';

const SEED: CellDescriptor[] = [
    { cellId: 'cell-1', wsUrl: 'wss://cell-1.gw/ws', drainStatus: 'active' },
    { cellId: 'cell-2', wsUrl: 'wss://cell-2.gw/ws', drainStatus: 'active' },
];

function req(
    port: number,
    method: string,
    path: string,
    headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => {
                let body: any = data;
                try { body = JSON.parse(data); } catch { /* text (metrics) */ }
                resolve({ status: res.statusCode ?? 0, body });
            });
        });
        r.on('error', reject);
        r.end();
    });
}

async function bootDynamic(authorize: ((r: http.IncomingMessage) => boolean) | undefined = () => true) {
    const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
    const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });
    const server = new RouterServer({ resolver, registry: reg, authorize });
    const httpServer = await server.listen(0, '127.0.0.1');
    const port = (httpServer.address() as import('net').AddressInfo).port;
    return { reg, resolver, server, port };
}

describe('operator drain/cordon', () => {
    it('drain flips to draining, excludes from ring, but resolveKnownCell still returns it (fail-closed)', async () => {
        const { reg, resolver, server, port } = await bootDynamic();
        try {
            const res = await req(port, 'POST', '/cell/cell-2/drain', { authorization: 'x' });
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ cellId: 'cell-2', drainStatus: 'draining', applied: true });
            expect(resolver.routableCellIds()).not.toContain('cell-2'); // onChange->rebuild fired
            expect(resolver.resolveKnownCell('cell-2')?.drainStatus).toBe('draining'); // sticky/fail-closed
            const back = await req(port, 'POST', '/cell/cell-2/undrain', { authorization: 'x' });
            expect(back.status).toBe(200);
            expect(resolver.routableCellIds()).toContain('cell-2');
            void reg;
        } finally {
            await server.close();
        }
    });

    it('unauthorized write → 401, status unchanged', async () => {
        const { reg, server, port } = await bootDynamic(() => false);
        try {
            const res = await req(port, 'POST', '/cell/cell-1/drain');
            expect(res.status).toBe(401);
            expect(reg.getCell('cell-1')?.drainStatus).toBe('active');
        } finally {
            await server.close();
        }
    });

    it('unknown cell → 404; wrong method → 405', async () => {
        const { server, port } = await bootDynamic();
        try {
            expect((await req(port, 'POST', '/cell/ghost/drain', { authorization: 'x' })).status).toBe(404);
            expect((await req(port, 'GET', '/cell/cell-1/drain', { authorization: 'x' })).status).toBe(405);
            expect((await req(port, 'POST', '/fleet', { authorization: 'x' })).status).toBe(405);
        } finally {
            await server.close();
        }
    });

    it('409 when undraining a FAILED cell', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        await reg.setDrainStatus('cell-2', 'failed');
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });
        const server = new RouterServer({ resolver, registry: reg, authorize: () => true });
        const httpServer = await server.listen(0, '127.0.0.1');
        const port = (httpServer.address() as import('net').AddressInfo).port;
        try {
            const res = await req(port, 'POST', '/cell/cell-2/undrain', { authorization: 'x' });
            expect(res.status).toBe(409);
            expect(reg.getCell('cell-2')?.drainStatus).toBe('failed');
        } finally {
            await server.close();
        }
    });

    it('static mode → 501 for operator endpoints', async () => {
        const reg = StaticShardRegistry.fromJson(JSON.stringify({ cells: SEED }));
        const resolver = new CellResolver(reg, 200);
        const server = new RouterServer({ resolver, authorize: () => true }); // no dynamic registry
        const httpServer = await server.listen(0, '127.0.0.1');
        const port = (httpServer.address() as import('net').AddressInfo).port;
        try {
            expect((await req(port, 'POST', '/cell/cell-1/drain', { authorization: 'x' })).status).toBe(501);
            expect((await req(port, 'GET', '/fleet')).status).toBe(501);
        } finally {
            await server.close();
        }
    });
});

describe('fleet observability + lookup', () => {
    it('GET /fleet returns cells + countsByStatus + routable', async () => {
        const { server, port } = await bootDynamic();
        try {
            const res = await req(port, 'GET', '/fleet');
            expect(res.status).toBe(200);
            expect(res.body.cells).toHaveLength(2);
            expect(res.body.countsByStatus.active).toBe(2);
            expect(res.body.routable.sort()).toEqual(['cell-1', 'cell-2']);
        } finally {
            await server.close();
        }
    });

    it('GET /cell/lookup resolves WITHOUT recording a resolution metric', async () => {
        const { server, port } = await bootDynamic();
        try {
            const before = server.metrics.snapshot().resolveTotal;
            const res = await req(port, 'GET', '/cell/lookup?org=acme');
            expect(res.status).toBe(200);
            expect(['cell-1', 'cell-2']).toContain(res.body.cellId);
            expect(server.metrics.snapshot().resolveTotal).toBe(before); // NOT bumped
        } finally {
            await server.close();
        }
    });

    it('GET /metrics exposes the new gauges after a drain', async () => {
        const { server, port } = await bootDynamic();
        try {
            await req(port, 'POST', '/cell/cell-1/drain', { authorization: 'x' });
            const res = await req(port, 'GET', '/metrics');
            expect(res.body).toContain('cell_router_routable_cells 1');
            expect(res.body).toContain('cell_router_cells_by_status{status="draining"} 1');
            expect(res.body).toContain('cell_router_drain_writes_total 1');
        } finally {
            await server.close();
        }
    });
});

describe('poller-compose: operator draining survives a healthy poll', () => {
    it('a healthy poll does NOT clear an operator-set draining', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        await reg.setDrainStatus('cell-1', 'draining'); // operator cordon
        const poller = new CellHealthPoller({
            registry: reg,
            probe: async () => ({ saturated: false }), // healthy
        });
        await poller.pollOnce();
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('draining'); // poller skips 'draining'
    });
});
