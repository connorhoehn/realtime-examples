import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    StaticShardRegistry,
    ShardRegistryError,
    parseRegistryDocument,
} from '../src/shard-registry';

const TWO_CELLS = {
    cells: [
        { cellId: 'cell-1', wsUrl: 'wss://cell-1.gw.example/ws', drainStatus: 'active' },
        { cellId: 'cell-2', wsUrl: 'wss://cell-2.gw.example/ws' }, // drainStatus defaults to active
    ],
};

describe('StaticShardRegistry — load / parse / validate', () => {
    it('loads from a JSON string (object form)', () => {
        const reg = StaticShardRegistry.fromJson(JSON.stringify(TWO_CELLS));
        expect(reg.listCells()).toHaveLength(2);
        expect(reg.getCell('cell-1')?.wsUrl).toBe('wss://cell-1.gw.example/ws');
    });

    it('defaults drainStatus to active when omitted', () => {
        const reg = StaticShardRegistry.fromJson(JSON.stringify(TWO_CELLS));
        expect(reg.getCell('cell-2')?.drainStatus).toBe('active');
    });

    it('accepts a bare array of cells', () => {
        const reg = StaticShardRegistry.fromJson(JSON.stringify(TWO_CELLS.cells));
        expect(reg.listCells()).toHaveLength(2);
    });

    it('loads from a file', () => {
        const file = path.join(os.tmpdir(), `cell-registry-${Date.now()}.json`);
        fs.writeFileSync(file, JSON.stringify(TWO_CELLS));
        try {
            const reg = StaticShardRegistry.fromFile(file);
            expect(reg.listCells()).toHaveLength(2);
        } finally {
            fs.unlinkSync(file);
        }
    });

    it('loads from env CELL_REGISTRY_JSON', () => {
        const reg = StaticShardRegistry.fromEnv({ CELL_REGISTRY_JSON: JSON.stringify(TWO_CELLS) } as any);
        expect(reg.listCells()).toHaveLength(2);
    });

    it('throws when no env config present', () => {
        expect(() => StaticShardRegistry.fromEnv({} as any)).toThrow(ShardRegistryError);
    });

    it('throws on invalid JSON', () => {
        expect(() => StaticShardRegistry.fromJson('{not json')).toThrow(ShardRegistryError);
    });

    it('throws on missing cellId', () => {
        expect(() => parseRegistryDocument({ cells: [{ wsUrl: 'wss://x/ws' }] })).toThrow(
            /cellId/,
        );
    });

    it('throws on missing wsUrl', () => {
        expect(() => parseRegistryDocument({ cells: [{ cellId: 'cell-1' }] })).toThrow(/wsUrl/);
    });

    it('throws on invalid drainStatus', () => {
        expect(() =>
            parseRegistryDocument({ cells: [{ cellId: 'c', wsUrl: 'wss://x/ws', drainStatus: 'bogus' }] }),
        ).toThrow(/drainStatus/);
    });

    it('throws on duplicate cellId', () => {
        expect(() =>
            parseRegistryDocument({
                cells: [
                    { cellId: 'dup', wsUrl: 'wss://a/ws' },
                    { cellId: 'dup', wsUrl: 'wss://b/ws' },
                ],
            }),
        ).toThrow(/duplicate/);
    });

    it('throws on empty registry', () => {
        expect(() => parseRegistryDocument({ cells: [] })).toThrow(/at least one cell/);
    });

    it('throws on non-object document', () => {
        expect(() => parseRegistryDocument(42 as unknown)).toThrow(ShardRegistryError);
    });
});

describe('StaticShardRegistry — routable filtering by drain status', () => {
    const mixed = {
        cells: [
            { cellId: 'cell-1', wsUrl: 'wss://1/ws', drainStatus: 'active' },
            { cellId: 'cell-2', wsUrl: 'wss://2/ws', drainStatus: 'draining' },
            { cellId: 'cell-3', wsUrl: 'wss://3/ws', drainStatus: 'saturated' },
        ],
    };

    it('listRoutableCells excludes draining and saturated', () => {
        const reg = StaticShardRegistry.fromJson(JSON.stringify(mixed));
        const routable = reg.listRoutableCells();
        expect(routable.map((c) => c.cellId)).toEqual(['cell-1']);
    });

    it('listCells still returns all cells regardless of status', () => {
        const reg = StaticShardRegistry.fromJson(JSON.stringify(mixed));
        expect(reg.listCells()).toHaveLength(3);
    });

    it('returns defensive copies (mutation does not leak into the registry)', () => {
        const reg = StaticShardRegistry.fromJson(JSON.stringify(TWO_CELLS));
        const c = reg.getCell('cell-1')!;
        c.wsUrl = 'mutated';
        expect(reg.getCell('cell-1')?.wsUrl).toBe('wss://cell-1.gw.example/ws');
    });
});
