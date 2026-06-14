// cell-router/src/registry-store.ts
//
// Persistence ports + impls for the Phase-2 dynamic shard registry.
//
// Pattern mirrors the gateway's adapter discipline (e.g.
// src/realtime-fanout/crdt/adapters/DdbMetadataStore.ts): a small CRUD port
// with an in-memory default and a DDB-table adapter. Per the project no-cloud-
// code rule, the durable backend is a DDB table (local DDB substrate), NOT S3
// or any other cloud blob store — and the DDB client is *injected* (structural
// typing) so the cell-router stays dependency-light and fully testable
// off-cluster with the in-memory store.
//
// DDB row shape (the design's #2 net-new "shard registry" table):
//   - cellId        (S, partition key)
//   - wsUrl         (S)
//   - drainStatus   (S)  one of active|draining|saturated|failed
//   - healthUrl     (S, optional)
//   - lastHealthAt  (N, optional, epoch-ms)
//   - load          (M, optional) { live: N, max: N } — observed connection load

import { CellDescriptor, CellDrainStatus, RegistryStore } from './types';

const VALID: ReadonlySet<CellDrainStatus> = new Set<CellDrainStatus>([
    'active',
    'draining',
    'saturated',
    // 'failed' MUST be here — else normaliseStatus silently coerces a faulted
    // cell back to 'active' on store round-trip / refresh() / router restart,
    // re-attracting new orgs onto a broken cell (defeats the fail-closed
    // guarantee the 'failed' state exists for). The DynamicShardRegistry cache
    // hides this until a reload.
    'failed',
]);

function normaliseStatus(s: unknown): CellDrainStatus {
    return typeof s === 'string' && VALID.has(s as CellDrainStatus)
        ? (s as CellDrainStatus)
        : 'active';
}

/**
 * In-memory registry store — the DEFAULT backend. Fully self-contained; needs
 * no cluster, DDB, or network. This is what Phase-2 unit tests and a
 * single-replica dev router use. Seed it from an initial cell set (e.g. the
 * same JSON a StaticShardRegistry would load) so dynamic mode degrades to the
 * static config as its starting state.
 */
export class InMemoryRegistryStore implements RegistryStore {
    private readonly rows = new Map<string, CellDescriptor>();

    constructor(seed: CellDescriptor[] = []) {
        for (const c of seed) {
            this.rows.set(c.cellId, { ...c, drainStatus: normaliseStatus(c.drainStatus) });
        }
    }

    async list(): Promise<CellDescriptor[]> {
        return [...this.rows.values()].map((c) => ({ ...c }));
    }

    async put(cell: CellDescriptor): Promise<void> {
        this.rows.set(cell.cellId, { ...cell, drainStatus: normaliseStatus(cell.drainStatus) });
    }

    async get(cellId: string): Promise<CellDescriptor | undefined> {
        const found = this.rows.get(cellId);
        return found ? { ...found } : undefined;
    }
}

/**
 * Minimal structural shape of the `@aws-sdk/client-dynamodb` DynamoDBClient we
 * use — just `send(command)`. Declaring it structurally (rather than importing
 * the SDK type) keeps `@aws-sdk/client-dynamodb` OUT of the cell-router's
 * dependency closure: the gateway injects its already-constructed client (from
 * src/utils/dynamo-client.ts) when it runs the router in-process, and unit
 * tests inject a fake. The router never instantiates an AWS SDK itself.
 */
export interface DdbClientLike {
    send(command: unknown): Promise<unknown>;
}

/**
 * Command-constructor injection. The gateway passes the real
 * `{ PutItemCommand, GetItemCommand, ScanCommand }` from
 * `@aws-sdk/client-dynamodb`; tests pass trivial identity wrappers. This keeps
 * the SDK an injected detail, not a build-time dep of this module.
 */
export interface DdbCommandFactory {
    PutItemCommand: new (input: unknown) => unknown;
    GetItemCommand: new (input: unknown) => unknown;
    ScanCommand: new (input: unknown) => unknown;
}

export interface DdbRegistryStoreOpts {
    ddbClient: DdbClientLike;
    commands: DdbCommandFactory;
    tableName: string;
}

/** Marshal a CellDescriptor into a DDB AttributeValue item map. */
function toItem(cell: CellDescriptor): Record<string, unknown> {
    const item: Record<string, unknown> = {
        cellId: { S: cell.cellId },
        wsUrl: { S: cell.wsUrl },
        drainStatus: { S: normaliseStatus(cell.drainStatus) },
    };
    if (cell.healthUrl) item.healthUrl = { S: cell.healthUrl };
    if (typeof cell.lastHealthAt === 'number') {
        item.lastHealthAt = { N: String(cell.lastHealthAt) };
    }
    if (cell.load && typeof cell.load.live === 'number' && typeof cell.load.max === 'number') {
        item.load = { M: { live: { N: String(cell.load.live) }, max: { N: String(cell.load.max) } } };
    }
    return item;
}

/** Unmarshal a DDB item map back into a CellDescriptor, or undefined if invalid. */
function fromItem(item: Record<string, any> | undefined): CellDescriptor | undefined {
    if (!item) return undefined;
    const cellId = item.cellId?.S;
    const wsUrl = item.wsUrl?.S;
    if (typeof cellId !== 'string' || typeof wsUrl !== 'string') return undefined;
    const cell: CellDescriptor = {
        cellId,
        wsUrl,
        drainStatus: normaliseStatus(item.drainStatus?.S),
    };
    if (typeof item.healthUrl?.S === 'string') cell.healthUrl = item.healthUrl.S;
    if (typeof item.lastHealthAt?.N === 'string') {
        const n = Number(item.lastHealthAt.N);
        if (Number.isFinite(n)) cell.lastHealthAt = n;
    }
    const loadM = item.load?.M;
    if (loadM && typeof loadM.live?.N === 'string' && typeof loadM.max?.N === 'string') {
        const live = Number(loadM.live.N);
        const max = Number(loadM.max.N);
        if (Number.isFinite(live) && Number.isFinite(max)) cell.load = { live, max };
    }
    return cell;
}

/**
 * DDB-table-backed registry store. The durable Phase-2 backend for the shard
 * registry. Uses Scan for `list()` — the cell table is tiny and slow-changing
 * (≤ tens of rows; design §2 targets ~30 cells), so a full scan per refresh is
 * trivially cheap and avoids needing a GSI.
 */
export class DdbRegistryStore implements RegistryStore {
    private readonly ddb: DdbClientLike;
    private readonly cmd: DdbCommandFactory;
    private readonly tableName: string;

    constructor(opts: DdbRegistryStoreOpts) {
        this.ddb = opts.ddbClient;
        this.cmd = opts.commands;
        this.tableName = opts.tableName;
    }

    async list(): Promise<CellDescriptor[]> {
        const out: CellDescriptor[] = [];
        let exclusiveStartKey: unknown | undefined;
        do {
            const res = (await this.ddb.send(
                new this.cmd.ScanCommand({
                    TableName: this.tableName,
                    ExclusiveStartKey: exclusiveStartKey,
                }),
            )) as { Items?: Array<Record<string, any>>; LastEvaluatedKey?: unknown };
            for (const it of res.Items ?? []) {
                const c = fromItem(it);
                if (c) out.push(c);
            }
            exclusiveStartKey = res.LastEvaluatedKey;
        } while (exclusiveStartKey);
        return out;
    }

    async put(cell: CellDescriptor): Promise<void> {
        await this.ddb.send(
            new this.cmd.PutItemCommand({ TableName: this.tableName, Item: toItem(cell) }),
        );
    }

    async get(cellId: string): Promise<CellDescriptor | undefined> {
        const res = (await this.ddb.send(
            new this.cmd.GetItemCommand({
                TableName: this.tableName,
                Key: { cellId: { S: cellId } },
            }),
        )) as { Item?: Record<string, any> };
        return fromItem(res.Item);
    }
}
