// cell-router/test/store-parity.test.ts
//
// PARITY GUARD: InMemoryRegistryStore and DdbRegistryStore must round-trip every
// CellDescriptor identically. The InMemory store keeps {...cell} verbatim; the
// DDB store marshals field-by-field (toItem/fromItem), so a CellDescriptor field
// added without updating the DDB adapter would silently drop on the DDB path —
// exactly the bug class behind the 'failed'-coercion and load-drop fixes. This
// test fails the moment the two impls diverge, forcing the adapter to keep up.

import { InMemoryRegistryStore, DdbRegistryStore } from '../src/registry-store';
import type { CellDescriptor, RegistryStore, CellDrainStatus } from '../src/types';

function fakeDdbStore(): RegistryStore {
    const rows = new Map<string, Record<string, any>>();
    const commands = {
        PutItemCommand: class { constructor(public input: any) {} },
        GetItemCommand: class { constructor(public input: any) {} },
        ScanCommand: class { constructor(public input: any) {} },
    };
    const ddbClient = {
        async send(cmd: any): Promise<any> {
            if (cmd instanceof commands.PutItemCommand) { rows.set(cmd.input.Item.cellId.S, cmd.input.Item); return {}; }
            if (cmd instanceof commands.GetItemCommand) return { Item: rows.get(cmd.input.Key.cellId.S) };
            if (cmd instanceof commands.ScanCommand) return { Items: [...rows.values()] };
            throw new Error('unknown command');
        },
    };
    return new DdbRegistryStore({ ddbClient, commands, tableName: 'cells' });
}

const ALL_STATUSES: CellDrainStatus[] = ['active', 'draining', 'saturated', 'failed'];

// Representative descriptors exercising every declared CellDescriptor field.
const CASES: CellDescriptor[] = [
    { cellId: 'min', wsUrl: 'wss://min/ws', drainStatus: 'active' },
    ...ALL_STATUSES.map((s, i): CellDescriptor => ({
        cellId: `c-${s}`,
        wsUrl: `wss://${i}/ws`,
        drainStatus: s,
        healthUrl: `http://${i}/ready`,
        lastHealthAt: 1000 + i,
        load: { live: 10 * i, max: 200 },
    })),
];

describe('RegistryStore parity (InMemory vs Ddb)', () => {
    it.each(CASES.map((c) => [c.cellId, c]))('get() is identical for %s', async (_id, cell) => {
        const mem = new InMemoryRegistryStore();
        const ddb = fakeDdbStore();
        await mem.put(cell as CellDescriptor);
        await ddb.put(cell as CellDescriptor);
        expect(await ddb.get((cell as CellDescriptor).cellId)).toEqual(
            await mem.get((cell as CellDescriptor).cellId),
        );
    });

    it('list() is identical across the full corpus', async () => {
        const mem = new InMemoryRegistryStore();
        const ddb = fakeDdbStore();
        for (const c of CASES) { await mem.put(c); await ddb.put(c); }
        const sort = (xs: CellDescriptor[]) => [...xs].sort((a, b) => a.cellId.localeCompare(b.cellId));
        expect(sort(await ddb.list())).toEqual(sort(await mem.list()));
    });

    it('both round-trip a put cell back exactly (no field dropped or added)', async () => {
        const full = CASES[1]!; // a fully-populated descriptor
        const mem = new InMemoryRegistryStore();
        const ddb = fakeDdbStore();
        await mem.put(full);
        await ddb.put(full);
        expect(await mem.get(full.cellId)).toEqual(full);
        expect(await ddb.get(full.cellId)).toEqual(full);
    });
});
