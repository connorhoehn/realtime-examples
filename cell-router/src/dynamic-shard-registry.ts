// cell-router/src/dynamic-shard-registry.ts
//
// Phase-2 DYNAMIC shard registry — a writable, refreshable ShardRegistry.
//
// This is the design's #2 net-new "shard registry": the runtime source of
// truth for "which cells exist, their endpoints, their drain/saturation
// status." Unlike the Phase-1 StaticShardRegistry (immutable config), this one
// supports upsert / setDrainStatus / refresh and FIRES A CHANGE EVENT whenever
// the routable set or any drainStatus changes — so a CellResolver can rebuild
// its ConsistentHashRing (the design noted the ring is built once in the
// resolver ctor; this provides the rebuild trigger).
//
// Persistence is delegated to a RegistryStore port (in-memory default + DDB
// adapter — see registry-store.ts). This class owns the in-process cache +
// change fan-out only.

import {
    CellDescriptor,
    CellDrainStatus,
    MutableShardRegistry,
    RegistryChangeListener,
    RegistryStore,
} from './types';

export interface DynamicShardRegistryOpts {
    store: RegistryStore;
    /**
     * SHRINK-GUARD: refuse to apply a refresh()ed snapshot whose ROUTABLE
     * (active) cell count drops below this floor — retain the last-good cache
     * instead. Protects against a partial/empty store Scan silently bricking
     * routing fleet-wide. Default 0 (off).
     */
    minRoutableFloor?: number;
    /**
     * SHRINK-GUARD: refuse a refresh() that shrinks the routable count by MORE
     * than this ratio in one step (e.g. 0.5 = reject a >50% drop). Growth and
     * the first load always pass. Default 1 (off).
     */
    maxShrinkRatio?: number;
    /** Optional logger for guard rejections. */
    logger?: { warn?: (msg: string, meta?: unknown) => void };
}

/**
 * A change signature — a stable string capturing the routing-relevant state of
 * the registry (cellId + drainStatus for every cell). We compare signatures
 * before/after a mutation to fire change events ONLY when routing could differ,
 * avoiding spurious ring rebuilds (e.g. a healthUrl edit or lastHealthAt stamp
 * does not move keys, so it must not trigger a rebuild).
 */
function routingSignature(cells: CellDescriptor[]): string {
    return cells
        .map((c) => `${c.cellId}=${c.drainStatus}`)
        .sort()
        .join('|');
}

export class DynamicShardRegistry implements MutableShardRegistry {
    private readonly store: RegistryStore;
    /** In-process cache, keyed by cellId. Authoritative for synchronous reads. */
    private cache = new Map<string, CellDescriptor>();
    private readonly listeners = new Set<RegistryChangeListener>();
    private readonly minRoutableFloor: number;
    private readonly maxShrinkRatio: number;
    private readonly logger?: DynamicShardRegistryOpts['logger'];

    private constructor(opts: DynamicShardRegistryOpts) {
        this.store = opts.store;
        this.minRoutableFloor = Math.max(0, opts.minRoutableFloor ?? 0);
        this.maxShrinkRatio = opts.maxShrinkRatio ?? 1;
        this.logger = opts.logger;
    }

    private routableCount(rows: CellDescriptor[]): number {
        return rows.filter((c) => c.drainStatus === 'active').length;
    }

    /**
     * SHRINK-GUARD: returns a rejection reason, or null to allow. Guards only a
     * NET DROP — growth and the very-first load (prev===0) always pass.
     */
    private shrinkRejection(prevRoutable: number, nextRoutable: number): string | null {
        if (prevRoutable === 0 || nextRoutable >= prevRoutable) return null;
        if (nextRoutable < this.minRoutableFloor) {
            return `routable ${nextRoutable} < floor ${this.minRoutableFloor}`;
        }
        const dropRatio = (prevRoutable - nextRoutable) / prevRoutable;
        if (dropRatio > this.maxShrinkRatio) {
            return `routable drop ${(dropRatio * 100).toFixed(0)}% > maxShrinkRatio ${(this.maxShrinkRatio * 100).toFixed(0)}%`;
        }
        return null;
    }

    /**
     * Construct + perform the initial load so synchronous reads
     * (listCells/listRoutableCells/getCell — the ShardRegistry contract the
     * resolver depends on) are populated before the resolver builds its ring.
     */
    static async create(opts: DynamicShardRegistryOpts): Promise<DynamicShardRegistry> {
        const reg = new DynamicShardRegistry(opts);
        await reg.refresh();
        return reg;
    }

    // ---- ShardRegistry (read) ------------------------------------------------

    listCells(): CellDescriptor[] {
        return [...this.cache.values()].map((c) => ({ ...c }));
    }

    listRoutableCells(): CellDescriptor[] {
        return [...this.cache.values()]
            .filter((c) => c.drainStatus === 'active')
            .map((c) => ({ ...c }));
    }

    getCell(cellId: string): CellDescriptor | undefined {
        const found = this.cache.get(cellId);
        return found ? { ...found } : undefined;
    }

    // ---- MutableShardRegistry (write) ---------------------------------------

    async refresh(): Promise<void> {
        const prevCells = [...this.cache.values()];
        const before = routingSignature(prevCells);
        const rows = await this.store.list();
        // SHRINK-GUARD: refuse a snapshot that would mass-evict routable cells
        // (empty/corrupt store Scan). Retain last-good cache + fire NO change.
        const reject = this.shrinkRejection(this.routableCount(prevCells), this.routableCount(rows));
        if (reject) {
            this.logger?.warn?.(
                `[shard-registry] SHRINK-GUARD rejected refresh — ${reject}; retaining last-good (${this.routableCount(prevCells)} routable)`,
            );
            return;
        }
        const next = new Map<string, CellDescriptor>();
        for (const c of rows) next.set(c.cellId, { ...c });
        this.cache = next;
        const after = routingSignature(rows);
        if (before !== after) this.emitChange();
    }

    async upsertCell(cell: CellDescriptor): Promise<CellDescriptor> {
        const stored: CellDescriptor = { ...cell, drainStatus: cell.drainStatus ?? 'active' };
        const prev = this.cache.get(cell.cellId);
        await this.store.put(stored);
        this.cache.set(stored.cellId, { ...stored });
        // Fire change iff routability changed (new cell, or drainStatus flipped).
        const routingChanged = !prev || prev.drainStatus !== stored.drainStatus;
        if (routingChanged) this.emitChange();
        return { ...stored };
    }

    async setDrainStatus(cellId: string, status: CellDrainStatus): Promise<boolean> {
        const prev = this.cache.get(cellId);
        if (!prev) return false;
        if (prev.drainStatus === status) return true; // no-op, no event
        const updated: CellDescriptor = { ...prev, drainStatus: status };
        await this.store.put(updated);
        this.cache.set(cellId, updated);
        this.emitChange();
        return true;
    }

    async recordHealth(cellId: string, atMs: number, load?: { live: number; max: number }): Promise<void> {
        const prev = this.cache.get(cellId);
        if (!prev) return;
        const updated: CellDescriptor = { ...prev, lastHealthAt: atMs };
        if (load) updated.load = load;
        await this.store.put(updated);
        this.cache.set(cellId, updated);
        // NB: deliberately NO emitChange — a health timestamp/load does not move keys.
    }

    onChange(listener: RegistryChangeListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emitChange(): void {
        for (const l of [...this.listeners]) {
            try {
                l();
            } catch {
                /* a misbehaving listener must not break the registry */
            }
        }
    }
}
