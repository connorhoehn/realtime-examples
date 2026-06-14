import { DynamicShardRegistry } from '../src/dynamic-shard-registry';
import { InMemoryRegistryStore, DdbRegistryStore } from '../src/registry-store';
import type { CellDescriptor } from '../src/types';

const SEED: CellDescriptor[] = [
    { cellId: 'cell-1', wsUrl: 'wss://1/ws', drainStatus: 'active' },
    { cellId: 'cell-2', wsUrl: 'wss://2/ws', drainStatus: 'active' },
];

describe('InMemoryRegistryStore', () => {
    it('seeds, lists, gets, and upserts cells', async () => {
        const store = new InMemoryRegistryStore(SEED);
        expect((await store.list()).map((c) => c.cellId).sort()).toEqual(['cell-1', 'cell-2']);
        expect((await store.get('cell-1'))?.wsUrl).toBe('wss://1/ws');
        await store.put({ cellId: 'cell-3', wsUrl: 'wss://3/ws', drainStatus: 'active' });
        expect((await store.list())).toHaveLength(3);
    });

    it('normalises an unknown drainStatus to active', async () => {
        const store = new InMemoryRegistryStore([
            { cellId: 'c', wsUrl: 'wss://c/ws', drainStatus: 'bogus' as any },
        ]);
        expect((await store.get('c'))?.drainStatus).toBe('active');
    });

    it('returns defensive copies', async () => {
        const store = new InMemoryRegistryStore(SEED);
        const c = (await store.get('cell-1'))!;
        c.wsUrl = 'mutated';
        expect((await store.get('cell-1'))?.wsUrl).toBe('wss://1/ws');
    });
});

describe('DynamicShardRegistry — read contract over the in-memory store', () => {
    it('create() loads the seed into the synchronous read cache', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        expect(reg.listCells().map((c) => c.cellId).sort()).toEqual(['cell-1', 'cell-2']);
        expect(reg.listRoutableCells()).toHaveLength(2);
        expect(reg.getCell('cell-1')?.wsUrl).toBe('wss://1/ws');
    });

    it('listRoutableCells excludes draining/saturated; listCells keeps them', async () => {
        const reg = await DynamicShardRegistry.create({
            store: new InMemoryRegistryStore([
                { cellId: 'cell-1', wsUrl: 'wss://1/ws', drainStatus: 'active' },
                { cellId: 'cell-2', wsUrl: 'wss://2/ws', drainStatus: 'saturated' },
                { cellId: 'cell-3', wsUrl: 'wss://3/ws', drainStatus: 'draining' },
            ]),
        });
        expect(reg.listRoutableCells().map((c) => c.cellId)).toEqual(['cell-1']);
        expect(reg.listCells()).toHaveLength(3);
    });
});

describe('DynamicShardRegistry — upsert / setDrainStatus / refresh + change events', () => {
    it('upsertCell adds a new cell and fires a change event', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        let changes = 0;
        reg.onChange(() => (changes += 1));
        await reg.upsertCell({ cellId: 'cell-3', wsUrl: 'wss://3/ws', drainStatus: 'active' });
        expect(reg.getCell('cell-3')?.wsUrl).toBe('wss://3/ws');
        expect(reg.listRoutableCells()).toHaveLength(3);
        expect(changes).toBe(1);
    });

    it('upsertCell that only changes wsUrl (not drainStatus) does NOT fire a change', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        let changes = 0;
        reg.onChange(() => (changes += 1));
        await reg.upsertCell({ cellId: 'cell-1', wsUrl: 'wss://1-new/ws', drainStatus: 'active' });
        expect(reg.getCell('cell-1')?.wsUrl).toBe('wss://1-new/ws');
        expect(changes).toBe(0); // routability unchanged
    });

    it('setDrainStatus flips status, persists, and fires a change', async () => {
        const store = new InMemoryRegistryStore(SEED);
        const reg = await DynamicShardRegistry.create({ store });
        let changes = 0;
        reg.onChange(() => (changes += 1));
        const ok = await reg.setDrainStatus('cell-2', 'saturated');
        expect(ok).toBe(true);
        expect(reg.getCell('cell-2')?.drainStatus).toBe('saturated');
        expect(reg.listRoutableCells().map((c) => c.cellId)).toEqual(['cell-1']);
        expect((await store.get('cell-2'))?.drainStatus).toBe('saturated'); // persisted
        expect(changes).toBe(1);
    });

    it('setDrainStatus to the same value is a no-op (no event)', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        let changes = 0;
        reg.onChange(() => (changes += 1));
        const ok = await reg.setDrainStatus('cell-1', 'active');
        expect(ok).toBe(true);
        expect(changes).toBe(0);
    });

    it('setDrainStatus on an unknown cell returns false, no event', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        let changes = 0;
        reg.onChange(() => (changes += 1));
        expect(await reg.setDrainStatus('ghost', 'saturated')).toBe(false);
        expect(changes).toBe(0);
    });

    it('recordHealth persists lastHealthAt but never fires a change', async () => {
        const store = new InMemoryRegistryStore(SEED);
        const reg = await DynamicShardRegistry.create({ store });
        let changes = 0;
        reg.onChange(() => (changes += 1));
        await reg.recordHealth('cell-1', 123456);
        expect(reg.getCell('cell-1')?.lastHealthAt).toBe(123456);
        expect((await store.get('cell-1'))?.lastHealthAt).toBe(123456);
        expect(changes).toBe(0);
    });

    it('refresh() picks up external store writes and fires on routing change', async () => {
        const store = new InMemoryRegistryStore(SEED);
        const reg = await DynamicShardRegistry.create({ store });
        let changes = 0;
        reg.onChange(() => (changes += 1));
        // External writer changes the store directly.
        await store.put({ cellId: 'cell-2', wsUrl: 'wss://2/ws', drainStatus: 'saturated' });
        await store.put({ cellId: 'cell-9', wsUrl: 'wss://9/ws', drainStatus: 'active' });
        await reg.refresh();
        expect(reg.listRoutableCells().map((c) => c.cellId).sort()).toEqual(['cell-1', 'cell-9']);
        expect(changes).toBe(1);
    });

    it('onChange unsubscribe stops further notifications', async () => {
        const reg = await DynamicShardRegistry.create({ store: new InMemoryRegistryStore(SEED) });
        let changes = 0;
        const off = reg.onChange(() => (changes += 1));
        await reg.setDrainStatus('cell-1', 'saturated');
        off();
        await reg.setDrainStatus('cell-2', 'saturated');
        expect(changes).toBe(1);
    });
});

describe('DdbRegistryStore — adapter over an injected fake client', () => {
    // A minimal in-memory fake of the DDB client + command constructors.
    function fakeDdb() {
        const rows = new Map<string, Record<string, any>>();
        const commands = {
            PutItemCommand: class {
                constructor(public input: any) {}
            },
            GetItemCommand: class {
                constructor(public input: any) {}
            },
            ScanCommand: class {
                constructor(public input: any) {}
            },
        };
        const ddbClient = {
            async send(cmd: any): Promise<any> {
                const input = cmd.input;
                if (cmd instanceof commands.PutItemCommand) {
                    rows.set(input.Item.cellId.S, input.Item);
                    return {};
                }
                if (cmd instanceof commands.GetItemCommand) {
                    return { Item: rows.get(input.Key.cellId.S) };
                }
                if (cmd instanceof commands.ScanCommand) {
                    return { Items: [...rows.values()] };
                }
                throw new Error('unknown command');
            },
        };
        return { ddbClient, commands, rows };
    }

    it('round-trips a cell through put/get with marshalling', async () => {
        const { ddbClient, commands } = fakeDdb();
        const store = new DdbRegistryStore({ ddbClient, commands, tableName: 'cells' });
        await store.put({
            cellId: 'cell-1',
            wsUrl: 'wss://1/ws',
            drainStatus: 'saturated',
            healthUrl: 'http://1/ready',
            lastHealthAt: 999,
        });
        const got = await store.get('cell-1');
        expect(got).toEqual({
            cellId: 'cell-1',
            wsUrl: 'wss://1/ws',
            drainStatus: 'saturated',
            healthUrl: 'http://1/ready',
            lastHealthAt: 999,
        });
    });

    it('list() scans all rows; DynamicShardRegistry works over it', async () => {
        const { ddbClient, commands } = fakeDdb();
        const store = new DdbRegistryStore({ ddbClient, commands, tableName: 'cells' });
        await store.put({ cellId: 'cell-1', wsUrl: 'wss://1/ws', drainStatus: 'active' });
        await store.put({ cellId: 'cell-2', wsUrl: 'wss://2/ws', drainStatus: 'active' });
        const reg = await DynamicShardRegistry.create({ store });
        expect(reg.listRoutableCells().map((c) => c.cellId).sort()).toEqual(['cell-1', 'cell-2']);
        await reg.setDrainStatus('cell-2', 'saturated');
        // Persisted through the DDB adapter.
        expect((await store.get('cell-2'))?.drainStatus).toBe('saturated');
    });

    it('get() returns undefined for a missing row', async () => {
        const { ddbClient, commands } = fakeDdb();
        const store = new DdbRegistryStore({ ddbClient, commands, tableName: 'cells' });
        expect(await store.get('nope')).toBeUndefined();
    });

    it('round-trips ALL fields incl. failed status + load (the marshalling completeness guard)', async () => {
        const { ddbClient, commands } = fakeDdb();
        const store = new DdbRegistryStore({ ddbClient, commands, tableName: 'cells' });
        const full = {
            cellId: 'cell-9',
            wsUrl: 'wss://9/ws',
            drainStatus: 'failed' as const,
            healthUrl: 'http://9/ready',
            lastHealthAt: 1234,
            load: { live: 142, max: 200 },
        };
        await store.put(full);
        // get + list must both reconstruct every field — a dropped field here is
        // the same silent-loss class as the pre-fix 'failed' coercion / load drop.
        expect(await store.get('cell-9')).toEqual(full);
        expect((await store.list())[0]).toEqual(full);
    });

    it('list() follows Scan pagination (LastEvaluatedKey) — no silent truncation', async () => {
        // A fake whose ScanCommand returns ONE item per page across 3 pages, so
        // the do/while LastEvaluatedKey loop must run 3 times to see them all.
        const items = [
            { cellId: { S: 'c1' }, wsUrl: { S: 'wss://1/ws' }, drainStatus: { S: 'active' } },
            { cellId: { S: 'c2' }, wsUrl: { S: 'wss://2/ws' }, drainStatus: { S: 'active' } },
            { cellId: { S: 'c3' }, wsUrl: { S: 'wss://3/ws' }, drainStatus: { S: 'active' } },
        ];
        const commands = {
            PutItemCommand: class { constructor(public input: any) {} },
            GetItemCommand: class { constructor(public input: any) {} },
            ScanCommand: class { constructor(public input: any) {} },
        };
        let scanCalls = 0;
        const ddbClient = {
            async send(cmd: any): Promise<any> {
                if (cmd instanceof commands.ScanCommand) {
                    const idx = scanCalls++;
                    return idx < items.length - 1
                        ? { Items: [items[idx]], LastEvaluatedKey: { cellId: items[idx].cellId } }
                        : { Items: [items[idx]] }; // last page: no LastEvaluatedKey
                }
                throw new Error('unexpected command');
            },
        };
        const store = new DdbRegistryStore({ ddbClient, commands, tableName: 'cells' });
        const all = await store.list();
        expect(scanCalls).toBe(3); // looped across all pages
        expect(all.map((c) => c.cellId).sort()).toEqual(['c1', 'c2', 'c3']);
    });

    it('omits load cleanly when absent (no empty Map written/read)', async () => {
        const { ddbClient, commands } = fakeDdb();
        const store = new DdbRegistryStore({ ddbClient, commands, tableName: 'cells' });
        await store.put({ cellId: 'c', wsUrl: 'wss://c/ws', drainStatus: 'active' });
        const got = await store.get('c');
        expect(got).toEqual({ cellId: 'c', wsUrl: 'wss://c/ws', drainStatus: 'active' });
        expect(got).not.toHaveProperty('load');
    });
});
