// cell-router/test/cell-failed-state.test.ts
//
// Wave-0 DR-detection: the 'failed' drainStatus + fault-aware poller.
// A FAULTED cell (unreachable, or a fault-family /ready reason) is distinct from
// a merely SATURATED (busy) cell: it is excluded from new-org placement AND
// flagged for operator attention, with fail-closed existing-org semantics and
// auto-recovery on sustained health.

import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { InMemoryRegistryStore } from '../src/registry-store';
import {
    CellHealthPoller,
    FAULT_REASONS,
    SATURATION_REASONS,
    type CellHealthObservation,
} from '../src/cell-health-poller';
import { CellResolver } from '../src/cell-resolver';
import type { CellDescriptor } from '../src/types';

const TWO: CellDescriptor[] = [
    { cellId: 'cell-1', wsUrl: 'wss://cell-1.gw/ws', drainStatus: 'active' },
    { cellId: 'cell-2', wsUrl: 'wss://cell-2.gw/ws', drainStatus: 'active' },
];

function scriptedProbe(scripts: Record<string, CellHealthObservation[]>) {
    const cursors: Record<string, number> = {};
    return async (healthUrl: string): Promise<CellHealthObservation> => {
        const cellId = new URL(healthUrl).host.split('.')[0];
        const q = scripts[cellId] ?? [{ saturated: false }];
        const idx = Math.min(cursors[cellId] ?? 0, q.length - 1);
        cursors[cellId] = (cursors[cellId] ?? 0) + 1;
        return q[idx];
    };
}

async function setup() {
    return DynamicShardRegistry.create({ store: new InMemoryRegistryStore(TWO) });
}

describe('FAULT_REASONS is disjoint from SATURATION_REASONS', () => {
    it('no reason is both a saturation and a fault signal', () => {
        for (const r of FAULT_REASONS) expect(SATURATION_REASONS.has(r)).toBe(false);
        expect(FAULT_REASONS.has('redis-required-unavailable')).toBe(true);
    });
});

describe("CellHealthPoller — 'failed' state", () => {
    it('marks a cell failed after faultEnterThreshold consecutive unreachable polls', async () => {
        const reg = await setup();
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({ 'cell-1': [{ saturated: false, error: true }] }),
            faultEnterThreshold: 2,
        });
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('active'); // 1 < threshold
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('failed'); // 2 >= threshold
    });

    it('marks a cell failed on a fault-family readinessReason (not unreachable)', async () => {
        const reg = await setup();
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({
                'cell-1': [{ saturated: false, faulted: true, reason: 'redis-required-unavailable' }],
            }),
            faultEnterThreshold: 1,
        });
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('failed');
    });

    it('excludes a failed cell from new-org placement but resolveKnownCell still returns it (fail-closed)', async () => {
        const reg = await setup();
        const resolver = new CellResolver(reg, { virtualNodesPerCell: 100 });
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({ 'cell-2': [{ saturated: false, error: true }] }),
            faultEnterThreshold: 1,
        });
        await poller.pollOnce();
        expect(resolver.routableCellIds()).not.toContain('cell-2');
        // existing-org sticky pin still resolves to the failed cell — fail-closed,
        // never a silent re-home onto an empty cell.
        expect(resolver.resolveKnownCell('cell-2')?.drainStatus).toBe('failed');
        // and no NEW org places onto it
        for (let i = 0; i < 200; i++) expect(resolver.resolveKey(`o-${i}`).cellId).not.toBe('cell-2');
    });

    it('auto-recovers a failed cell to active after exitThreshold healthy polls', async () => {
        const reg = await setup();
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({
                'cell-1': [
                    { saturated: false, error: true },
                    { saturated: false, error: true },
                    { saturated: false }, // healthy from here
                    { saturated: false },
                ],
            }),
            faultEnterThreshold: 2,
            exitThreshold: 2,
        });
        await poller.pollOnce();
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('failed');
        await poller.pollOnce(); // 1 healthy
        expect(reg.getCell('cell-1')?.drainStatus).toBe('failed');
        await poller.pollOnce(); // 2 healthy >= exit
        expect(reg.getCell('cell-1')?.drainStatus).toBe('active');
    });

    it('fault takes precedence: a saturated cell that starts faulting becomes failed', async () => {
        const reg = await setup();
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({
                'cell-1': [
                    { saturated: true, reason: 'event-loop-saturation-shedding' },
                    { saturated: true, reason: 'event-loop-saturation-shedding' },
                    { saturated: false, error: true },
                    { saturated: false, error: true },
                ],
            }),
            enterThreshold: 2,
            faultEnterThreshold: 2,
        });
        await poller.pollOnce();
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('saturated');
        await poller.pollOnce();
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('failed');
    });

    it("never overrides an explicit 'draining' cell", async () => {
        const reg = await setup();
        await reg.setDrainStatus('cell-1', 'draining');
        const poller = new CellHealthPoller({
            registry: reg,
            probe: scriptedProbe({ 'cell-1': [{ saturated: false, error: true }] }),
            faultEnterThreshold: 1,
        });
        await poller.pollOnce();
        await poller.pollOnce();
        expect(reg.getCell('cell-1')?.drainStatus).toBe('draining');
    });
});
