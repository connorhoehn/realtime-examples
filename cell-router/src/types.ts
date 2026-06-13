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
 *                  routable ring so new placements skip it. Self-healing — the
 *                  poller auto-clears it back to `active` on sustained health.
 * - `failed`     — FAULTED, not merely busy: the cell is unreachable, or its
 *                  /ready reports a fault-family reason (redis down, http not
 *                  ready, cluster partitioned) — see the cell-health-poller's
 *                  FAULT_REASONS. Same routing treatment as `saturated`
 *                  (excluded from new placement; existing-org sticky pins still
 *                  resolve here = FAIL-CLOSED, never a silent re-home onto an
 *                  empty cell). Distinct from `saturated` for ALERTING: a
 *                  saturated cell is expected load pressure that self-heals; a
 *                  failed cell is an outage needing operator attention. Also
 *                  auto-recovers to `active` on a sustained-healthy window.
 *                  NOTE: this is DETECTION only — auto-failover of existing orgs
 *                  to another cell is deferred to DR work (needs a replicated
 *                  standby; failing over to empty state is a footgun).
 */
export type CellDrainStatus = 'active' | 'draining' | 'saturated' | 'failed';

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
    /**
     * URL of the cell's gateway health/readiness endpoint, polled by the
     * cell-health poller (Phase-2) to derive the saturation signal. Optional:
     * static/Phase-1 registries don't need it. When absent the poller derives
     * it from {@link CellDescriptor.wsUrl} (see CellHealthPoller).
     */
    healthUrl?: string;
    /**
     * Epoch-ms of the last successful health observation for this cell. Set by
     * the poller; `undefined` until first poll. Surfaced for diagnostics and
     * persisted by the dynamic registry's store (the `lastHealthAt` column).
     */
    lastHealthAt?: number;
    /**
     * Last observed connection load for this cell, captured by the poller from
     * the gateway `/ready` endpoint's `connectionSaturation` ({live,max}).
     * `undefined` until first observed / when the cell doesn't report it.
     * OBSERVABILITY ONLY — surfaced in /fleet + a fleet gauge so an operator can
     * see which cells are hot. Does NOT affect routing (it never fires a ring
     * rebuild), and a future LeastLoadedPlacement could consume it without any
     * further plumbing.
     */
    load?: { live: number; max: number };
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

/**
 * A change-notification callback. The dynamic registry fires this whenever its
 * cell set or any cell's drainStatus changes, so a {@link CellResolver} can
 * rebuild its ConsistentHashRing. Phase-1's static registry never fires it.
 */
export type RegistryChangeListener = () => void;

/**
 * A WRITABLE, refreshable shard registry (Phase-2). Extends the read-only
 * {@link ShardRegistry} with mutation + change-notification so cell lifecycle
 * (add a cell, mark it draining/saturated) is a runtime operation rather than
 * a config redeploy.
 *
 * The dynamic backend persistence is delegated to a {@link RegistryStore} port
 * (in-memory default + DDB-table adapter), mirroring the gateway's store
 * pattern. The registry itself holds the in-process cache + change fan-out.
 */
export interface MutableShardRegistry extends ShardRegistry {
    /**
     * Insert or update a cell (full descriptor). Returns the stored descriptor.
     * Fires change listeners iff the routable-set or any drainStatus changed.
     */
    upsertCell(cell: CellDescriptor): Promise<CellDescriptor>;
    /**
     * Set a cell's drain status. No-op (and no change event) if unchanged or if
     * the cell is unknown (returns `false` in the latter case).
     */
    setDrainStatus(cellId: string, status: CellDrainStatus): Promise<boolean>;
    /**
     * Stamp the last-successful-health timestamp for a cell (poller bookkeeping),
     * and optionally its observed connection load. Does NOT fire change listeners
     * — neither affects routability on its own (observability only).
     */
    recordHealth(cellId: string, atMs: number, load?: { live: number; max: number }): Promise<void>;
    /** (Re)load the full cell set from the backing store into the in-process cache. */
    refresh(): Promise<void>;
    /** Subscribe to change events; returns an unsubscribe function. */
    onChange(listener: RegistryChangeListener): () => void;
}

/**
 * Persistence port for the dynamic registry. Two impls ship:
 *   - {@link InMemoryRegistryStore} — the default; fully off-cluster testable.
 *   - {@link DdbRegistryStore}      — a DDB-table adapter (no-cloud-code rule:
 *     local DDB substrate, pluggable, no S3).
 *
 * The store is a dumb CRUD surface over cell rows; all ring/notify logic lives
 * in {@link DynamicShardRegistry}.
 */
export interface RegistryStore {
    /** List all cell rows. */
    list(): Promise<CellDescriptor[]>;
    /** Upsert one cell row (idempotent on cellId). */
    put(cell: CellDescriptor): Promise<void>;
    /** Read one cell row, or undefined. */
    get(cellId: string): Promise<CellDescriptor | undefined>;
}

/** Result of resolving a shard key to its owning cell. */
export interface CellResolution {
    /** The shard key that was resolved (after extraction / fallback). */
    shardKey: string;
    /** Whether the key was an orgId (`org`) or a userId fallback (`user`). */
    shardKeySource: 'org' | 'user' | 'default';
    /** The owning cell. */
    cell: CellDescriptor;
    /**
     * `true` when resolution honored a client-supplied cell pin (existing org,
     * sticky-by-cell) — meaning the cell was returned regardless of drain
     * status. `false` when the cell was freshly placed via the ring (new org,
     * active cells only). See the gateway-side `resolveRequest` orchestrator.
     */
    pinned: boolean;
}
