# Local Kubernetes Development

## Prerequisites

- [Colima](https://github.com/abiosoft/colima) — lightweight K8s runtime for macOS
- [Helm](https://helm.sh/) — Kubernetes package manager  
- [Tilt](https://tilt.dev/) — smart rebuilds and live updates
- [kubectl](https://kubernetes.io/docs/tasks/tools/)

## Quick Start

### 1. Install tools
```bash
brew install colima helm kubectl tilt-dev/tap/tilt
```

### 2. Start Colima with Kubernetes
```bash
colima start --kubernetes --cpu 4 --memory 8
```

### 3. Start development
```bash
tilt up
```

Open the Tilt dashboard at http://localhost:10350

### 4. Access the app
- **Frontend**: http://localhost:5174 (Vite dev server with HMR)
- **Gateway**: ws://localhost:8080 (WebSocket)
- **Gateway Health**: http://localhost:8080/health
- **Redis**: localhost:6379
- **DynamoDB**: localhost:8000

## Daily Workflow

```bash
colima start --kubernetes   # If not already running
tilt up                     # Starts everything
# Edit code → auto-syncs → server restarts
# Ctrl+C → stops Tilt (services keep running)
tilt down                   # Tears down K8s resources
```

## Multi-Replica Testing

Test CRDT sync across multiple gateway pods:

```bash
tilt up -- --values k8s/helm/websocket-gateway/values-multi-replica.yaml
```

## Manual Helm Commands

```bash
# Install
helm install wsg k8s/helm/websocket-gateway -f k8s/helm/websocket-gateway/values-local.yaml

# Upgrade
helm upgrade wsg k8s/helm/websocket-gateway -f k8s/helm/websocket-gateway/values-local.yaml

# Uninstall
helm uninstall wsg

# Template (dry-run to see generated YAML)
helm template wsg k8s/helm/websocket-gateway -f k8s/helm/websocket-gateway/values-local.yaml
```

## Troubleshooting

### Pods not starting
```bash
kubectl get pods
kubectl describe pod <pod-name>
kubectl logs <pod-name>
```

### Reset everything
```bash
tilt down
colima stop
colima delete
colima start --kubernetes --cpu 4 --memory 8
tilt up
```

### DynamoDB table issues
```bash
aws dynamodb list-tables --endpoint-url http://localhost:8000 --region us-east-1
```

## Architecture

```
Tilt Dashboard (:10350)
├── frontend-dev (local Vite :5174)
├── wsg-gateway (K8s pod :8080)
├── wsg-redis (K8s pod :6379)
├── wsg-dynamodb (K8s pod :8000)
└── dynamodb-setup (one-time init)
```

## Comparison with Docker Compose

| Aspect | Docker Compose | Colima + Tilt |
|--------|---------------|---------------|
| Start | `docker compose up -d` | `tilt up` |
| Hot reload | Volume mount | Tilt live_update |
| Dashboard | None | Tilt UI (:10350) |
| Multi-replica | Manual | `replicaCount: 3` |
| Logs | `docker logs` | Tilt UI (unified) |
| Prod parity | Docker only | K8s (closer to ECS) |

---

## Phase 4: Raft Multi-Node Deployment (Task #964)

This directory contains K8s manifests for deploying social-api as a 3-node Raft cluster for linearizable consensus on pipeline approvals/cancellations.

### Manifest Files

- `social-api-raft-statefulset.yaml` — 3-node StatefulSet with PVCs for Raft dataDir
- `social-api-headless-service.yaml` — Headless Service for stable pod DNS
- `social-api-service.yaml` — LoadBalancer for HTTP API (port 80 → 3001)
- `social-api-pdb.yaml` — PodDisruptionBudget (minAvailable=2 for quorum)
- `social-api-configmap.yaml` — Non-sensitive config (Cognito region, DDB endpoint)
- `social-api-secrets.yaml.example` — Secret template (DO NOT commit real secrets)

### Prerequisites

1. Kubernetes cluster (1.20+) with PersistentVolume provisioner
2. Redis (for pubsub event fan-out)
3. DynamoDB (DDB-local for staging, AWS DDB for prod)
4. **distributed-core task #956 complete** (TCP transport node ID discovery fix)

### Quick Start (Staging)

```bash
# Create secrets
kubectl create secret generic social-api-secrets \
  --from-literal=redis-url='redis://redis-service:6379' \
  --from-literal=cognito-user-pool-id='us-east-1_ABC123XYZ'

# Deploy Raft cluster
kubectl apply -f k8s/social-api-configmap.yaml
kubectl apply -f k8s/social-api-headless-service.yaml
kubectl apply -f k8s/social-api-pdb.yaml
kubectl apply -f k8s/social-api-raft-statefulset.yaml
kubectl apply -f k8s/social-api-service.yaml

# Verify
kubectl get pods -l app=social-api
kubectl logs social-api-0 | grep "Raft mode active"
```

### Architecture

- **3 replicas** (social-api-0, social-api-1, social-api-2)
- **TCP transport** on port 7100 for Raft RPCs
- **Stable pod DNS** via headless Service for peer discovery
- **PersistentVolume** per pod (5GB) for Raft WAL + persistent-state
- **No HPA** — scaling requires joint-consensus (not automated yet)

### Local Dev with 3-Node Raft

**Option A: In-memory transport (fast iteration)**
```bash
# Modify social-api-raft-statefulset.yaml:
#   PIPELINE_CLUSTER_TRANSPORT: in-memory
#   PIPELINE_RAFT_DATA_DIR: /tmp/raft  # ephemeral
kubectl apply -f k8s/social-api-raft-statefulset.yaml
```

**Option B: TCP transport (production-like)**
```bash
# Use manifests as-is with TCP transport
# Note: requires distributed-core task #956 (TCP peer discovery fix)
kubectl apply -f k8s/social-api-*.yaml
```

### Monitoring

Raft metrics appear at `/internal/metrics`:
```bash
kubectl port-forward social-api-0 3001:3001
curl http://localhost:3001/internal/metrics | grep raft
```

See `.planning/RAFT-OBSERVABILITY.md` for Grafana dashboard + alert rules.

### Troubleshooting

- **No leader elected:** Check `raft_elections_started` metric. Verify 2+ pods healthy.
- **Writes rejected (not_leader):** RaftRpcRouter auto-forwards. Check logs for forwarding.
- **WAL grows unbounded:** Lower `PIPELINE_RAFT_SNAPSHOT_THRESHOLD` (default 10k).
- **PV Pending:** Verify PV provisioner (`kubectl get storageclass`).

### References

- `.planning/PHASE-4-MULTI-NODE-RAFT.md` — Full deployment plan
- `.planning/RAFT-OBSERVABILITY.md` — Observability guide
- Handoff #196 — distributed-core Raft API validation
