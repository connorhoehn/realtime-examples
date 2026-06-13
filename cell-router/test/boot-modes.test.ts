import { main } from '../src/index';

const REGISTRY_JSON = JSON.stringify({
    cells: [
        { cellId: 'cell-1', wsUrl: 'wss://1/ws' },
        { cellId: 'cell-2', wsUrl: 'wss://2/ws' },
    ],
});

describe('main() boot modes', () => {
    it('static mode (default) boots a working resolver, no registry/poller', async () => {
        const boot = await main({
            CELL_REGISTRY_JSON: REGISTRY_JSON,
            CELL_ROUTER_PORT: '0',
        } as any);
        try {
            expect(boot.registry).toBeUndefined();
            expect(boot.poller).toBeUndefined();
            expect(boot.resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-2']);
        } finally {
            await boot.shutdown();
        }
    });

    it('dynamic mode boots a mutable registry seeded from the static config', async () => {
        const boot = await main({
            CELL_REGISTRY_JSON: REGISTRY_JSON,
            CELL_ROUTER_PORT: '0',
            CELL_REGISTRY_MODE: 'dynamic',
        } as any);
        try {
            expect(boot.registry).toBeDefined();
            expect(boot.poller).toBeUndefined(); // poll not enabled
            expect(boot.resolver.routableCellIds().sort()).toEqual(['cell-1', 'cell-2']);

            // Live mutation flows through to the resolver's ring.
            await boot.registry!.setDrainStatus('cell-2', 'saturated');
            expect(boot.resolver.routableCellIds()).toEqual(['cell-1']);
        } finally {
            await boot.shutdown();
        }
    });

    it('dynamic mode + CELL_HEALTH_POLL=true constructs a poller', async () => {
        const boot = await main({
            CELL_REGISTRY_JSON: REGISTRY_JSON,
            CELL_ROUTER_PORT: '0',
            CELL_REGISTRY_MODE: 'dynamic',
            CELL_HEALTH_POLL: 'true',
            CELL_HEALTH_POLL_INTERVAL_MS: '999999', // effectively no auto-ticks during the test
        } as any);
        try {
            expect(boot.poller).toBeDefined();
        } finally {
            await boot.shutdown();
        }
    });

    it('dynamic mode with the ddb backend env (no injected client) fails fast', async () => {
        await expect(
            main({
                CELL_REGISTRY_JSON: REGISTRY_JSON,
                CELL_ROUTER_PORT: '0',
                CELL_REGISTRY_MODE: 'dynamic',
                CELL_REGISTRY_BACKEND: 'ddb',
            } as any),
        ).rejects.toThrow(/inject/i);
    });
});
