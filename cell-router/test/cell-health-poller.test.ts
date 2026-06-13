import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { InMemoryRegistryStore } from '../src/registry-store';
import {
    CellHealthPoller,
    defaultHealthUrlFor,
    SATURATION_REASONS,
    type CellHealthObservation,
} from '../src/cell-health-poller';
import { CellResolver } from '../src/cell-resolver';
import type { CellDescriptor } from '../src/types';

// Use real DNS-label hosts so URL parsing yields the cellId as the host
// (a bare `wss://1/ws` would parse host as the IP `0.0.0.1`).
const TWO: CellDescriptor[] = [
    { cellId: 'cell-1', wsUrl: 'wss://cell-1.gw/ws', drainStatus: 'active' },
    { cellId: 'cell-2', wsUrl: 'wss://cell-2.gw/ws', drainStatus: 'active' },
];

/**
 * A scriptable probe keyed by cellId. Each cell has a queue of observations;
 * the probe pops the next (or repeats the last) per poll. cellId is recovered
 * from the health URL host (wss://cell-N.gw/ws -> https://cell-N.gw/ready ->
 * host "cell-N.gw" -> "cell-N").
 */
function scriptedProbe(scripts: Record<string, CellHealthObservation[]>) {
    const cursors: Record<string, number> = {};
    return async (healthUrl: string): Promise<CellHealthObservation> => {
        const host = new URL(healthUrl).host; // e.g. "cell-1.gw"
        const cellId = host.split('.')[0]; // "cell-1"
        const q = scripts[cellId] ?? [{ saturated: false }];
        const idx = Math.min(cursors[cellId] ?? 0, q.length - 1);
        cursors[cellId] = (cursors[cellId] ?? 0) + 1;
        return q[idx];
    };
}

async function setup(seed = TWO) {
    const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(seed) });
    return reg;
}

describe('defaultHealthUrlFor', () => {
    it('derives an http(s) /ready URL from a ws(s) wsUrl', () => {
        expect(defaultHealthUrlFor({ wsUrl: 'wss://cell-1.gw/ws' })).toBe('https://cell-1.gw/ready');
        expect(defaultHealthUrlFor({ wsUrl: 'ws://cell-1.gw:8080/ws' })).toBe(
            'http://cell-1.gw:8080/ready',
        );
    });
    it('prefers an explicit healthUrl', () => {
        expect(defaultHealthUrlFor({ wsUrl: 'wss://x/ws', healthUrl: 'http://x/custom' })).toBe(
            'http://x/custom',
        );
    });
});

describe('CellHealthPoller — saturation signal with hysteresis', () => {
    it('marks a cell saturated only after enterThreshold consecutive saturated polls', async () => {
        const reg = await setup();
        const probe = scriptedProbe({
            'cell-1': [
                { saturated: true, reason: 'event-loop-saturation-shedding' },
                { saturated: true, reason: 'event-loop-saturation-shedding' },
                { saturated: true, reason: 'event-loop-saturation-shedding' },
            ],
            'cell-2': [{ saturated: false }],
        });
        const poller = new CellHealthPoller({ registry: reg, probe, enterThreshold: 2, exitThreshold: 3 });

        await poller.pollOnce(); // run 1 saturated — below threshold
        expect(reg.getCell('cell-1')?.drainStatus).toBe('active');

        await poller.pollOnce(); // run 2 saturated — hits threshold
        expect(reg.getCell('cell-1')?.drainStatus).toBe('saturated');
        expect(reg.getCell('cell-2')?.drainStatus).toBe('active');
    });

    it('recovers to active only after exitThreshold consecutive healthy polls (hysteresis)', async () => {
        const reg = await setup();
        const probe = scriptedProbe({
            'cell-1': [
                { saturated: true, reason: 'connection-saturation-shedding' },
                { saturated: true, reason: 'connection-saturation-shedding' },
                // then recover
                { saturated: false },
                { saturated: false },
                { saturated: false },
            ],
            'cell-2': [{ saturated: false }],
        });
        const poller = new CellHealthPoller({ registry: reg, probe, enterThreshold: 2, exitThreshold: 3 });

        await poller.pollOnce();
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('saturated');

        await poller.pollOnce(); // healthy 1
        expect(reg.getCell('cell-1')?.drainStatus).toBe('saturated');
        await poller.pollOnce(); // healthy 2
        expect(reg.getCell('cell-1')?.drainStatus).toBe('saturated');
        await poller.pollOnce(); // healthy 3 — clears
        expect(reg.getCell('cell-1')?.drainStatus).toBe('active');
    });

    it('a single healthy blip mid-saturation resets the saturated streak (anti-flap)', async () => {
        const reg = await setup();
        const probe = scriptedProbe({
            'cell-1': [
                { saturated: true, reason: 'event-loop-saturation-shedding' },
                { saturated: false }, // blip — resets the saturated run
                { saturated: true, reason: 'event-loop-saturation-shedding' },
            ],
        });
        const poller = new CellHealthPoller({ registry: reg, probe, enterThreshold: 2 });
        await poller.pollOnce(); // sat 1
        await poller.pollOnce(); // healthy blip -> run resets
        await poller.pollOnce(); // sat 1 again (not 2) -> still active
        expect(reg.getCell('cell-1')?.drainStatus).toBe('active');
    });

    it('stamps lastHealthAt on a successful (non-error) poll', async () => {
        const reg = await setup();
        const probe = scriptedProbe({ 'cell-1': [{ saturated: false }], 'cell-2': [{ saturated: false }] });
        const poller = new CellHealthPoller({ registry: reg, probe });
        await poller.pollOnce();
        expect(typeof reg.getCell('cell-1')?.lastHealthAt).toBe('number');
    });

    it('a probe error does NOT shed by default and does NOT stamp health', async () => {
        const reg = await setup();
        const probe = async (): Promise<CellHealthObservation> => {
            throw new Error('unreachable');
        };
        const poller = new CellHealthPoller({ registry: reg, probe, enterThreshold: 1 });
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('active');
        expect(reg.getCell('cell-1')?.lastHealthAt).toBeUndefined();
    });

    it('never overwrites an explicit draining state', async () => {
        const reg = await setup([
            { cellId: 'cell-1', wsUrl: 'wss://cell-1.gw/ws', drainStatus: 'draining' },
        ]);
        const probe = scriptedProbe({
            'cell-1': [{ saturated: false }, { saturated: false }, { saturated: false }],
        });
        const poller = new CellHealthPoller({ registry: reg, probe, enterThreshold: 1, exitThreshold: 1 });
        await poller.pollOnce();
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('draining');
    });

    it('SATURATION_REASONS contains exactly the two shedding reasons', () => {
        expect([...SATURATION_REASONS].sort()).toEqual([
            'connection-saturation-shedding',
            'event-loop-saturation-shedding',
        ]);
    });
});

describe('CellHealthPoller — end-to-end with the resolver (fleet cascade-breaker)', () => {
    it('saturation poll removes a drowning cell from NEW placement; recovery restores it', async () => {
        const reg = await setup([
            { cellId: 'cell-1', wsUrl: 'wss://cell-1.gw/ws', drainStatus: 'active' },
            { cellId: 'cell-2', wsUrl: 'wss://cell-2.gw/ws', drainStatus: 'active' },
            { cellId: 'cell-3', wsUrl: 'wss://cell-3.gw/ws', drainStatus: 'active' },
        ]);
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 200 });

        const scripts: Record<string, CellHealthObservation[]> = {
            'cell-1': [{ saturated: false }],
            'cell-2': [
                { saturated: true, reason: 'event-loop-saturation-shedding' },
                { saturated: true, reason: 'event-loop-saturation-shedding' },
                { saturated: false },
                { saturated: false },
                { saturated: false },
            ],
            'cell-3': [{ saturated: false }],
        };
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe(scripts),
            enterThreshold: 2,
            exitThreshold: 3,
        });

        await poller.pollOnce();
        await poller.pollOnce(); // cell-2 now saturated -> ring rebuilt
        expect(resolver.routableCellIds()).not.toContain('cell-2');
        for (let i = 0; i < 500; i++) {
            expect(resolver.resolveKey(`o-${i}`).cellId).not.toBe('cell-2');
        }

        await poller.pollOnce();
        await poller.pollOnce();
        await poller.pollOnce(); // recovered
        expect(resolver.routableCellIds()).toContain('cell-2');
    });
});
