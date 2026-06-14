// cell-router/test/fleet-cli.test.ts
//
// Operator CLI (runCellFleet) — driven against a fake fetch so every subcommand,
// the auth/router config resolution, and the error/exit-code paths are covered
// without a live router.

import { runCellFleet, type FleetCliDeps } from '../src/fleet-cli';

function harness(routes: Record<string, { status?: number; body?: any }>, env: Record<string, string | undefined> = {}) {
    const out: string[] = [];
    const errs: string[] = [];
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (url: string, init?: any) => {
        calls.push({ url, method: init?.method ?? 'GET', headers: (init?.headers as Record<string, string>) ?? {} });
        // match by pathname (+ method-insensitive); fall back to a catch-all key
        const path = new URL(url).pathname + (new URL(url).search || '');
        const r = routes[path] ?? routes[new URL(url).pathname] ?? { status: 404, body: { error: 'not_found' } };
        return {
            ok: (r.status ?? 200) < 400,
            status: r.status ?? 200,
            json: async () => r.body,
        } as Response;
    }) as unknown as typeof fetch;
    const deps: FleetCliDeps = { fetchImpl, env, log: (s) => out.push(s), err: (s) => errs.push(s) };
    return { deps, out, errs, calls };
}

const ROUTER = 'http://router:8088';

describe('runCellFleet', () => {
    it('status: prints fleet cells + counts, exit 0', async () => {
        const h = harness({
            '/fleet': { body: {
                cells: [
                    { cellId: 'cell-2', drainStatus: 'active', load: { live: 50, max: 200 } },
                    { cellId: 'cell-1', drainStatus: 'draining' },
                ],
                countsByStatus: { active: 1, draining: 1 },
                routable: ['cell-2'],
            } },
        }, { CELL_ROUTER_URL: ROUTER });
        const code = await runCellFleet(['status'], h.deps);
        expect(code).toBe(0);
        expect(h.out.join('\n')).toContain('2 cells');
        expect(h.out.join('\n')).toContain('cell-1'); // sorted first
        expect(h.out.join('\n')).toMatch(/cell-2.*active.*load=50\/200 \(25%\)/);
    });

    it('lookup: resolves an org, exit 0', async () => {
        const h = harness({
            '/cell/lookup?org=acme': { body: { cellId: 'cell-7', wsUrl: 'wss://7/ws', drainStatus: 'active', pinned: false } },
        }, { CELL_ROUTER_URL: ROUTER });
        const code = await runCellFleet(['lookup', 'acme'], h.deps);
        expect(code).toBe(0);
        expect(h.out.join('\n')).toContain('org=acme -> cell=cell-7');
    });

    it('drain: POSTs with the token, exit 0', async () => {
        const h = harness({
            '/cell/cell-3/drain': { body: { cellId: 'cell-3', drainStatus: 'draining', applied: true } },
        }, { CELL_ROUTER_URL: ROUTER, CELL_ROUTER_ADMIN_TOKEN: 'sekret' });
        const code = await runCellFleet(['drain', 'cell-3'], h.deps);
        expect(code).toBe(0);
        expect(h.calls[0].method).toBe('POST');
        expect(h.calls[0].headers.authorization).toBe('Bearer sekret');
        expect(h.out.join('\n')).toContain('cell-3 -> draining (applied=true)');
    });

    it('drain without a token: exit 2, no request made', async () => {
        const h = harness({}, { CELL_ROUTER_URL: ROUTER });
        const code = await runCellFleet(['drain', 'cell-3'], h.deps);
        expect(code).toBe(2);
        expect(h.calls).toHaveLength(0);
        expect(h.errs.join('\n')).toMatch(/requires .*token/);
    });

    it('missing router: exit 2', async () => {
        const h = harness({}, {});
        const code = await runCellFleet(['status'], h.deps);
        expect(code).toBe(2);
        expect(h.errs.join('\n')).toMatch(/router/);
    });

    it('--router / --token flags override env', async () => {
        const h = harness({
            '/cell/c1/undrain': { body: { cellId: 'c1', drainStatus: 'active', applied: true } },
        });
        const code = await runCellFleet(
            ['undrain', 'c1', '--router', 'http://flag:9090/', '--token', 'flagtok'],
            h.deps,
        );
        expect(code).toBe(0);
        expect(h.calls[0].url).toBe('http://flag:9090/cell/c1/undrain'); // trailing slash trimmed
        expect(h.calls[0].headers.authorization).toBe('Bearer flagtok');
    });

    it('HTTP error from the router: exit 1 with detail', async () => {
        const h = harness({
            '/cell/cell-9/undrain': { status: 409, body: { error: 'conflict', message: 'cell is failed' } },
        }, { CELL_ROUTER_URL: ROUTER, CELL_ROUTER_ADMIN_TOKEN: 't' });
        const code = await runCellFleet(['undrain', 'cell-9'], h.deps);
        expect(code).toBe(1);
        expect(h.errs.join('\n')).toMatch(/HTTP 409.*conflict/);
    });

    it('unknown command: exit 2 + usage', async () => {
        const h = harness({}, { CELL_ROUTER_URL: ROUTER });
        const code = await runCellFleet(['frobnicate'], h.deps);
        expect(code).toBe(2);
        expect(h.errs.join('\n')).toContain("unknown command 'frobnicate'");
    });

    it('no command: prints usage, exit 1', async () => {
        const h = harness({});
        const code = await runCellFleet([], h.deps);
        expect(code).toBe(1);
        expect(h.out.join('\n')).toContain('Usage:');
    });
});
