// cell-router/src/types.ts
//
// Core type contracts for the cell-router. Phase-1 of the cell /
// bulkhead architecture (see .agent/CELL-ARCHITECTURE-DESIGN-2026-06-13.md).
//
// These interfaces are deliberately backend-agnostic so a Phase-2 *dynamic*
// shard registry (a DDB table / tiny etcd-shaped store feeding the ring at
// runtime) can swap in behind `ShardRegistry` without touching the ring,
// the resolver, or the HTTP surface.

/**
 * Drain status of a cell.
 *
 * Phase-1 is STATIC and never mutates this field — but it is modelled now so
 * the routing contract is stable when Phase-2 wires a dynamic backend that
 * *does* mutate it (and so tests can assert drained cells are excluded from
 * placement today).
 *
 * - `active`     — eligible for routing AND for new-org placement.
 * - `draining`   — being retired. Its existing orgs still resolve here (their
 *                  data lives here), but it must NOT receive *new* orgs. In
 *                  Phase-1 (no per-org placement memory) we treat `draining`
 *                  as "excluded from the ring" so no key — new or existing —
 *                  is mapped onto it. Phase-3 (RebalanceManager) introduces
 *                  real org migration where the existing-org nuance applies.
 * - `saturated`  — at capacity (the finding #18 roll-up, §3 of the design).
 *                  Same Phase-1 treatment as `draining`: excluded from the
 *                  routable ring so new placements skip it.
 */
export type CellDrainStatus = 'active' | 'draining' | 'saturated';

/**
 * A single cell descriptor — one row of the shard registry.
 *
 * A cell IS a complete shape-2 gateway deployment (its own gossip cluster,
 * Redis, DDB). The router only needs to know its identity, where clients
 * should connect, and whether it is routable.
 */
export interface CellDescriptor {
    /** Stable cell identity, e.g. `cell-1`. This is the ring node key. */
    cellId: string;
    /** WebSocket endpoint a client connects to for this cell, e.g. `wss://cell-1.gw.example/ws`. */
    wsUrl: string;
    /** Routability state — see {@link CellDrainStatus}. */
    drainStatus: CellDrainStatus;
}

/**
 * The shard registry contract: the source of truth for "which cells exist,
 * their endpoints, their drain status."
 *
 * Phase-1 implementation is {@link StaticShardRegistry} (config/env/JSON).
 * Phase-2 swaps in a dynamic backend implementing this same interface.
 */
export interface ShardRegistry {
    /** All known cells, regardless of drain status. */
    listCells(): CellDescriptor[];
    /** Cells eligible for routing (drainStatus === 'active'). */
    listRoutableCells(): CellDescriptor[];
    /** Look up a cell by id, or `undefined` if unknown. */
    getCell(cellId: string): CellDescriptor | undefined;
}

/** Result of resolving a shard key to its owning cell. */
export interface CellResolution {
    /** The shard key that was resolved (after extraction / fallback). */
    shardKey: string;
    /** Whether the key was an orgId (`org`) or a userId fallback (`user`). */
    shardKeySource: 'org' | 'user' | 'default';
    /** The owning cell. */
    cell: CellDescriptor;
}
