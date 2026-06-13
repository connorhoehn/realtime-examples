# cell-router (Phase 1)

The thin front layer for the **cell / bulkhead** scaling architecture
(`.agent/CELL-ARCHITECTURE-DESIGN-2026-06-13.md`). Phase-1 scope is the
**smallest correct thing that proves the bulkhead thesis**: 2 cells + a
static-ring router.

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
| `src/types.ts` | `CellDescriptor` / `ShardRegistry` / drain-status contracts (Phase-2-swappable) |
| `src/shard-registry.ts` | `StaticShardRegistry` — load/parse/validate from `CELL_REGISTRY_JSON` or `CELL_REGISTRY_FILE` |
| `src/shard-key.ts` | extract `orgId` (or `userId`, or default) the same way the gateway reads identity |
| `src/cell-resolver.ts` | the routing decision via DC's `ConsistentHashRing` |
| `src/metrics.ts` | dependency-free Prometheus exposition (per-cell + per-source counts) |
| `src/server.ts` | `/cell`, `/healthz`, `/metrics` HTTP surface |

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
# 1) helm upgrade --install cell-a   k8s/helm/websocket-gateway -n cell-a ...
#                 -f values.yaml -f values-eks-shape2.yaml -f values-cell-a.yaml
# 2) helm upgrade --install cell-b   k8s/helm/websocket-gateway -n cell-b ...
#                 -f values.yaml -f values-eks-shape2.yaml -f values-cell-b.yaml
# 3) helm upgrade --install cell-router k8s/helm/cell-router -n cell-router \
#       --set image.repository=<ecr-repo>/cell-router --set image.tag=<tag>
```

Cell service DNS (`<release>-websocket-gateway-gateway.<ns>.svc.cluster.local:8080`):
`cell-a-websocket-gateway-gateway.cell-a.svc.cluster.local:8080` and the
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
