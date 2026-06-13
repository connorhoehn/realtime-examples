import * as http from 'http';
import * as jwt from 'jsonwebtoken';
import { StaticShardRegistry } from '../src/shard-registry';
import { CellResolver } from '../src/cell-resolver';
import { RouterServer } from '../src/server';

function buildServer() {
    const registry = StaticShardRegistry.fromJson(
        JSON.stringify({
            cells: [
                { cellId: 'cell-1', wsUrl: 'wss://cell-1/ws' },
                { cellId: 'cell-2', wsUrl: 'wss://cell-2/ws' },
            ],
        }),
    );
    const resolver = new CellResolver(registry, 200);
    return new RouterServer({ resolver });
}

function get(server: RouterServer, port: number, path: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
        });
        req.on('error', reject);
        req.end();
    });
}

describe('RouterServer — HTTP surface', () => {
    let server: RouterServer;
    let port: number;

    beforeAll(async () => {
        server = buildServer();
        const httpServer = await server.listen(0, '127.0.0.1');
        port = (httpServer.address() as import('net').AddressInfo).port;
    });

    afterAll(async () => {
        await server.close();
    });

    it('GET /healthz returns ok + cells', async () => {
        const res = await get(server, port, '/healthz');
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.status).toBe('ok');
        expect(body.cells.sort()).toEqual(['cell-1', 'cell-2']);
    });

    it('GET /cell?org=<id> returns the owning cell', async () => {
        const res = await get(server, port, '/cell?org=acme');
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body);
        expect(['cell-1', 'cell-2']).toContain(body.cellId);
        expect(body.wsUrl).toMatch(/wss:\/\/cell-[12]\/ws/);
        expect(body.shardKey).toBe('acme');
        expect(body.shardKeySource).toBe('org');
    });

    it('GET /cell is deterministic for the same org', async () => {
        const a = JSON.parse((await get(server, port, '/cell?org=acme')).body);
        const b = JSON.parse((await get(server, port, '/cell?org=acme')).body);
        expect(a.cellId).toBe(b.cellId);
    });

    it('GET /cell resolves from a JWT org claim in the subprotocol header', async () => {
        const tok = jwt.sign({ sub: 'u1', 'custom:orgId': 'beta-co' }, 'k');
        const res = await get(server, port, '/cell', {
            'sec-websocket-protocol': `bearer-token-v1, ${tok}`,
        });
        const body = JSON.parse(res.body);
        expect(body.shardKey).toBe('beta-co');
        expect(body.shardKeySource).toBe('org');
    });

    it('GET /cell with no identity uses default key', async () => {
        const body = JSON.parse((await get(server, port, '/cell')).body);
        expect(body.shardKeySource).toBe('default');
    });

    it('GET /metrics exposes per-cell resolution counts in prom format', async () => {
        // Drive a couple of resolutions through known keys.
        await get(server, port, '/cell?org=metrics-key-a');
        await get(server, port, '/cell?org=metrics-key-b');
        const res = await get(server, port, '/metrics');
        expect(res.status).toBe(200);
        expect(res.body).toContain('cell_router_resolutions_total');
        expect(res.body).toContain('cell_router_cell_resolutions_total{cell="cell-');
        expect(res.body).toContain('cell_router_shard_key_source_total{source="org"}');
    });

    it('unknown path returns 404', async () => {
        const res = await get(server, port, '/nope');
        expect(res.status).toBe(404);
    });
});

describe('RouterServer — metrics counting', () => {
    it('records per-cell + per-source counts via the handler', () => {
        const server = buildServer();
        // Resolve 100 org keys directly through the handler.
        const fakeRes = () => {
            const chunks: string[] = [];
            return {
                writeHead() {},
                end(c?: string) {
                    if (c) chunks.push(c);
                },
                _chunks: chunks,
            } as unknown as http.ServerResponse;
        };
        for (let i = 0; i < 100; i++) {
            server.handle({ method: 'GET', url: `/cell?org=org-${i}`, headers: {} } as any, fakeRes());
        }
        const snap = server.metrics.snapshot();
        expect(snap.resolveTotal).toBe(100);
        expect(snap.perSource.org).toBe(100);
        const perCellTotal = Object.values(snap.perCell).reduce((a, b) => a + b, 0);
        expect(perCellTotal).toBe(100);
        // Both cells should have received some traffic.
        expect(Object.keys(snap.perCell).length).toBe(2);
    });
});
