# cell-router (Phase 1 + Phase 2)

The thin front layer for the **cell / bulkhead** scaling architecture
(`.agent/CELL-ARCHITECTURE-DESIGN-2026-06-13.md`). Phase-1 scope is the
**smallest correct thing that proves the bulkhead thesis**: 2 cells + a
static-ring router. **Phase-2** adds a **dynamic, saturation-aware** shard
registry — see [Phase 2](#phase-2--dynamic-shard-registry--saturation-aware-placement).

A **cell** is a complete, independent gateway stack (today's proven shape-2
deployment) that owns a shard of orgs. The router maps a shard key (`orgId`,
falling back to `userId`) to its owning cell via consistent hashing, so each
org lives in exactly one cell and a hot org saturates only *its* cell.

## Router approach — stateless cell-resolver (not an L7 WS proxy)

The design doc (§3) leaves v1 open between an L7 WS proxy and a per-cell
discovery optimisation. For Phase-1 this module ships a **stateless
cell-resolver**:

```
GET /cell?org=<id>           -> { cellId, wsUrl, drainStatus, ... }
GET /cell  (JWT in header)   -> resolves from the auth token's identity
```

The client calls `/cell` once, learns its cell's `wsUrl`, and connects its
WebSocket **directly** to that cell. The router never sits in the WS data path,
holds no per-connection state, and can run as N flat replicas behind a plain
Service.

**Why resolver over proxy for Phase-1:** cheapest correct option — no WS
upgrade handling / socket pumping / backpressure-proxy bugs; keeps the router
off the steady-state data path entirely; the routing *decision*
(`getNode(orgId)`) is identical either way, so a Phase-2 L7 proxy can reuse
`CellResolver` verbatim and just add the upgrade pump. Tradeoff: one extra
client-side fetch before connecting (the FE already does a connect handshake,
so this is one fetch, not a new protocol).

## Pieces

| file | role |
|---|---|
| `src/types.ts` | `CellDescriptor` / `ShardRegistry` / `MutableShardRegistry` / `RegistryStore` / drain-status contracts |
| `src/shard-registry.ts` | `StaticShardRegistry` — load/parse/validate from `CELL_REGISTRY_JSON` or `CELL_REGISTRY_FILE` (Phase-1) |
| `src/dynamic-shard-registry.ts` | **Phase-2** `DynamicShardRegistry` — writable/refreshable, fires change events |
| `src/registry-store.ts` | **Phase-2** `RegistryStore` port + `InMemoryRegistryStore` (default) + `DdbRegistryStore` (DDB table) |
| `src/cell-health-poller.ts` | **Phase-2** `CellHealthPoller` — polls cell `/ready`, marks saturated/active with hysteresis |
| `src/shard-key.ts` | extract `orgId` (or `userId`, or default) + read the `?cell=`/`x-cell-id` pin |
| `src/cell-resolver.ts` | routing decision via DC's `ConsistentHashRing`; auto-rebuilds on registry change |
| `src/metrics.ts` | dependency-free Prometheus exposition (per-cell + per-source counts, control-plane gauges, per-cell load) |
| `src/server.ts` | `/cell`, `/healthz`, `/metrics` + operator surface (`/fleet`, `/cell/lookup`, `/cell/:id/drain\|undrain`) |
| `src/fleet-cli.ts` + `bin/cell-fleet.mjs` | `cell-fleet` operator CLI over the endpoints above |

### Shard key extraction mirrors the gateway

The gateway (`src/middleware/auth-middleware.ts`) reads the JWT from
`Sec-WebSocket-Protocol: bearer-token-v1, <jwt>` (or the deprecated `?token=`),
takes `userId = sub`, and in `SKIP_AUTH` mode also honours `?userId=`. The
router reads identity the same way, then prefers an org claim:

1. org claim from the (decoded, unverified) JWT — `custom:orgId` / `orgId` /
   `org_id` / `org` → `source: org`
2. `?org=` query override → `org`
3. JWT `sub` (= gateway userId) → `user`
4. `?userId=` (SKIP_AUTH dev) → `user`
5. `DEFAULT_ORG_ID = 'default-org'` (anonymous) → `default`

The router does **not** verify signatures — it only needs the routing key; the
cell performs authoritative verification on connect.

## Registry config

```json
{
  "cells": [
    { "cellId": "cell-1", "wsUrl": "wss://cell-1.gw.example/ws", "drainStatus": "active" },
    { "cellId": "cell-2", "wsUrl": "wss://cell-2.gw.example/ws" }
  ]
}
```

`drainStatus` is optional (defaults `active`). Only `active` cells enter the
ring — `draining` / `saturated` cells are excluded from routing.

## Run 2 cells + this router locally

1. **Bring up two gateway cells** (two shape-2 releases). Locally the cheapest
   approximation is two gateway instances on different ports, e.g.:
   ```
   # cell-1
   PORT=8081 SKIP_AUTH=true DDB_TABLE_PREFIX=cell1 ... npm start   # in the gateway repo
   # cell-2
   PORT=8082 SKIP_AUTH=true DDB_TABLE_PREFIX=cell2 ... npm start
   ```
   (In real Phase-1 these are two `values-eks-shape2.yaml` Helm releases —
   the Helm wiring is owned by another agent; see "Phase-1 deploy wiring" below.)

2. **Start the router** pointed at both cells:
   ```
   cd cell-router
   npm run build
   CELL_REGISTRY_JSON='{"cells":[
     {"cellId":"cell-1","wsUrl":"ws://localhost:8081"},
     {"cellId":"cell-2","wsUrl":"ws://localhost:8082"}
   ]}' CELL_ROUTER_PORT=8088 npm start
   ```
   (or `CELL_REGISTRY_FILE=./registry.json`)

3. **Resolve + connect:**
   ```
   curl 'localhost:8088/cell?org=acme'    # -> {"cellId":"cell-1","wsUrl":"ws://localhost:8081",...}
   curl 'localhost:8088/cell?org=globex'  # -> maybe cell-2
   ```
   The client then opens its WebSocket to the returned `wsUrl`. org-A's
   traffic lands on one cell, org-B's on the other; neither cell sees the
   other's traffic — the bulkhead.

4. **Observe:** `curl localhost:8088/healthz` and `curl localhost:8088/metrics`.

### Env vars

| var | default | meaning |
|---|---|---|
| `CELL_REGISTRY_JSON` | — | inline registry JSON (takes precedence) |
| `CELL_REGISTRY_FILE` | — | path to a mounted registry JSON file |
| `CELL_ROUTER_PORT` | `8088` | HTTP listen port |
| `CELL_ROUTER_VNODES` | `100` | virtual nodes per cell in the hash ring |
| `CELL_REGISTRY_MODE` | `static` | `static` (Phase-1) or `dynamic` (Phase-2) |
| `CELL_REGISTRY_BACKEND` | `memory` | dynamic backend: `memory` (default) or `ddb` (needs injected client) |
| `CELL_HEALTH_POLL` | — | `true` to run the saturation poller (dynamic mode only) |
| `CELL_HEALTH_POLL_INTERVAL_MS` | `5000` | poll period |
| `CELL_HEALTH_ENTER_THRESHOLD` | `2` | consecutive saturated polls before marking `saturated` |
| `CELL_HEALTH_EXIT_THRESHOLD` | `3` | consecutive healthy polls before clearing to `active` |
| `CELL_ROUTER_ADMIN_TOKEN` | — | bearer/`x-admin-token` for operator writes (drain/undrain); absent → 401 |
| `CELL_REGISTRY_MIN_ROUTABLE` | `0` | shrink-guard floor: refuse a refresh dropping routable cells below this |
| `CELL_REGISTRY_MAX_SHRINK_RATIO` | `1` | shrink-guard: refuse a refresh shrinking routable by > this ratio in one step |
| `CELL_PLACEMENT` | `hash` | `hash` (default) · `bounded-load` (CH-BL, safe load-aware) · `load-weighted` (sim: worsens balance — not recommended). DORMANT, deterministic. |
| `CELL_PLACEMENT_BIAS` | `0.25`/`0.5` | bounded-load epsilon (default 0.25) / load-weighted bias 0..1 (default 0.5) |

> **Placement finding** (`test/sim-fleet-balance.test.ts`): plain `hash` is
> already well-balanced (CoV ~0.07); `load-weighted` (reweighted ring)
> OVER-corrects and worsens balance; `bounded-load` (CH-BL) matches hash when
> balanced and provably bounds the hot cell to `(1+ε)·avg`. **Keep `hash` unless a
> real, severe imbalance emerges — then prefer `bounded-load`.**

## Phase 2 — dynamic shard registry + saturation-aware placement

Phase-2 replaces the immutable static map with a **writable, refreshable**
registry and adds a **fleet-level cascade-breaker** (the roll-up of the per-pod
finding-#18 readiness fix).

### Registry store port + impls

`RegistryStore` is a small CRUD port (`list` / `put` / `get`) with two impls,
mirroring the gateway's adapter pattern:

- **`InMemoryRegistryStore`** — the default; seeded from the same
  `CELL_REGISTRY_JSON`/`FILE` config, fully off-cluster testable.
- **`DdbRegistryStore`** — a DDB-table adapter (no-cloud-code rule: local DDB
  substrate, **no S3**). Row: `cellId` (PK), `wsUrl`, `drainStatus`,
  `healthUrl?`, `lastHealthAt?`. The `@aws-sdk/client-dynamodb` client +
  command constructors are **injected** (structural typing) so the SDK is not a
  build-time dep of this module — the gateway passes its existing client via
  `bootDynamicRegistry(new DdbRegistryStore({ ddbClient, commands, tableName }))`.

`DynamicShardRegistry` wraps a store with an in-process cache + change fan-out.
It supports `upsertCell` / `setDrainStatus` / `recordHealth` / `refresh`, and
fires `onChange` **only when routability changes** (a `wsUrl` edit or a
`lastHealthAt` stamp does not move keys, so it does not rebuild the ring).

### Ring rebuild trigger

`CellResolver` subscribes to the dynamic registry's `onChange` and calls
`ConsistentHashRing.rebuild(...)` with the current routable cells. So adding a
cell, or the poller marking one saturated, **rebuilds the ring live** — no
restart. (Static mode never fires changes, so this is a no-op; Phase-1 behavior
is unchanged. The legacy `new CellResolver(registry, vnodes)` numeric signature
still works alongside the new `{ virtualNodesPerCell, autoRebuild }` options.)

### Saturation poll → placement semantics (new vs existing orgs)

The `CellHealthPoller` polls each cell's gateway `/ready`. When a cell reports
`readinessReason` of `event-loop-saturation-shedding` or
`connection-saturation-shedding` (shipped gateway-side), the poller — after
`enterThreshold` consecutive saturated polls (**hysteresis**) — flips the cell
to `drainStatus: 'saturated'`. On `exitThreshold` consecutive healthy polls it
flips back to `'active'`. It never touches `'draining'` cells. A probe error
does not shed by default (a fault is not load).

The placement contract has two paths:

- **NEW orgs (`resolveKey` / unpinned `/cell`)** use the ring, which contains
  **only `active` cells** — so a saturated cell receives **no new orgs**. This
  is the bulkhead: a drowning cell stops attracting tenants instead of
  cascading the fleet.
- **EXISTING orgs (pinned)** keep resolving to their home cell even if it is
  now saturated. A client that has connected before sends `?cell=<id>` or the
  `x-cell-id` header; the router honors it via `registry.getCell` (saturated
  cells are in `listCells`, only excluded from `listRoutableCells`). Their chat
  rooms / presence / docs live in that cell — moving them on transient
  saturation is the reshuffle Phase-2 forbids (org migration is Phase-3 /
  `RebalanceManager`). The `/cell` response carries `pinned: true|false` so the
  client knows whether it was re-homed (existing) or freshly placed (new); it
  SHOULD persist `cellId` and send it back on reconnect.

## Operator surface, lifecycle & observability

### Drain-status lifecycle (4 states)

`active` ⇄ `saturated` (poller, load — auto-recovers) · `failed` (poller, fault —
auto-recovers, operator-attention) · `draining` (operator cordon — sticky).

- **`failed`** is distinct from `saturated`: it's a FAULT (cell unreachable, or
  `/ready` reports a fault-family reason — `redis-required-unavailable`,
  `http-not-ready`, `cluster-partitioned`), not mere load. Same routing
  treatment (excluded from new placement; existing pins fail-closed) but a
  distinct operator alert. The poller never auto-clears `failed` on a single
  healthy poll (needs sustained recovery); `undrain` of a `failed` cell → 409.
- All non-`active` states are excluded from the routable ring; existing-org pins
  still resolve (fail-closed — never a silent re-home onto an empty cell).

### Operator HTTP endpoints (dynamic mode; writes need `CELL_ROUTER_ADMIN_TOKEN`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/fleet` | all cells + drain status + load + counts-by-status |
| GET | `/cell/lookup?org=<id>` | "where would org land?" (no resolution metric recorded) |
| POST | `/cell/:id/drain` | cordon (excluded from new-org placement; existing pins still resolve) |
| POST | `/cell/:id/undrain` | back to rotation (409 if the cell is `failed`) |

Static mode → 501 for the operator surface. **Static stability:** `/cell` always
answers from the cached ring; a store outage never bricks routing, and the
**shrink-guard** refuses a refresh that would mass-evict routable cells.

### `cell-fleet` operator CLI

```sh
npm run build
export CELL_ROUTER_URL=http://cell-router:8088
export CELL_ROUTER_ADMIN_TOKEN=...           # for drain/undrain
node bin/cell-fleet.mjs status               # fleet overview (cells, status, load)
node bin/cell-fleet.mjs lookup acme          # where would org=acme land?
node bin/cell-fleet.mjs drain cell-3         # cordon (e.g. before a deploy)
node bin/cell-fleet.mjs undrain cell-3       # back to rotation
```
Flags `--router` / `--token` override the env vars.

### Observability

- **Metrics** (`/metrics`, `cell_router_*`): resolutions/errors, per-cell +
  per-source counts, `routable_cells`, `registry_refresh_age_seconds`,
  `cells_by_status{status}`, per-cell + fleet `live_connections`/`connection_capacity`,
  `drain_writes_total`.
- **Rules + alerts:** [`.planning/cell-router-alerts.rules.yml`](../.planning/cell-router-alerts.rules.yml)
  (resolution-errors-high, no-routable-cells, registry-stale, cell-failed, capacity-high).
- **Dashboard:** [`.planning/grafana-cell-router-dashboard.json`](../.planning/grafana-cell-router-dashboard.json).

## Deploy to Kubernetes (Phase-1)

The router ships with its own image + sibling helm chart:

- **`cell-router/Dockerfile`** — multi-stage build (tsc → prod runtime). Only
  non-stdlib deps are `distributed-core` (private github: pin → needs SSH agent
  forwarding) + `jsonwebtoken`. Build/push (do NOT auto-build):
  ```
  docker buildx build --platform linux/amd64 --ssh default \
    -t <ecr-repo>/cell-router:<tag> --push cell-router/
  ```
- **`k8s/helm/cell-router/`** — Deployment (stateless, 2 replicas), Service,
  and a ConfigMap carrying `CELL_REGISTRY_JSON`. Readiness/liveness probes on
  `/healthz`; Prometheus scrape annotations on `/metrics`. The default
  `values.yaml` registry already points at the cell-a / cell-b in-cluster
  service DNS the gateway chart produces.

**Full Phase-1 deploy sequence** (build router image → deploy cell-a →
deploy cell-b → deploy router pointing at both) is in the chart's
`templates/NOTES.txt` (printed by `helm install`):

```
# 0) build+push router image (above)
# 1) helm upgrade --install cell-a   k8s/helm/realtime-examples -n cell-a ...
#                 -f values.yaml -f values-eks-shape2.yaml -f values-cell-a.yaml
# 2) helm upgrade --install cell-b   k8s/helm/realtime-examples -n cell-b ...
#                 -f values.yaml -f values-eks-shape2.yaml -f values-cell-b.yaml
# 3) helm upgrade --install cell-router k8s/helm/cell-router -n cell-router \
#       --set image.repository=<ecr-repo>/cell-router --set image.tag=<tag>
```

Cell service DNS (`<release>-realtime-examples-gateway.<ns>.svc.cluster.local:8080`):
`cell-a-realtime-examples-gateway.cell-a.svc.cluster.local:8080` and the
`cell-b` equivalent.

## Test

```
cd cell-router
npm test     # NODE_OPTIONS=--max-old-space-size=4096, capped workers
```

Covers: registry load/parse/validate (+ drain-status filtering), consistent-hash
distribution + stability-under-add (adding a 3rd cell reshuffles ≤ ~1/3 of
keys), drain-status excluded from routing, the resolver endpoint returning the
correct cell, and key extraction from token / userId / anonymous fallback.

## DC `ConsistentHashRing` (the shard map)

DC-first consolidation: this module reuses `distributed-core`'s existing
`ConsistentHashRing` (`distributed-core/routing`, v0.40.3) rather than rolling
its own. Relevant API: `addNode(id)` / `removeNode(id)` / `getNode(key)` /
`rebuild(members)` / `getAllNodes()` / `getStats()`. SHA-256 hashing,
deterministic within a version; adding a cell remaps only ~1/(N+1) of keys.
`rebuild()` is the seam for the Phase-2 dynamic registry.

## Phase 2+ seams

- **Dynamic registry:** implement the `ShardRegistry` interface against a live
  store (DDB / etcd-shaped) and call `ring.rebuild()` on change — no resolver
  changes needed. `drainStatus` is already modelled.
- **Saturation-aware placement:** a `saturated` drain status already excludes a
  cell from the routable ring (the finding-#18 roll-up, §3).
- **L7 proxy / dynamic rebalance / cross-cell federation:** Phases 2–4, gated
  on what the Phase-1 experiment shows.
