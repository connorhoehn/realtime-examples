# Deploy the Capability Platform

In ~60 minutes you'll go from zero to a running platform with your first ChatRoom
declared, reconciled, and verified end-to-end over a live WebSocket connection.

**What you will have when done:**

1. A kind cluster with all 7 feature CRDs installed
2. Redis + DynamoDB Local running via docker-compose
3. The [dc-k8s-operator](https://github.com/connorhoehn/dc-k8s-operator) running out-of-cluster in dry-run mode
4. The gateway (WS + HTTP on port 8080) and platform-api (HTTP on port 3001) running
5. A `ChatRoom` CR at phase `Ready` with a child `RealtimeChannel`
6. Two browser windows exchanging messages over `ws://localhost:8080`
7. Chat history persisted to DynamoDB Local (`chat-messages` table)

---

## Prerequisites

| Tool | Minimum | Install |
|------|---------|---------|
| Docker | 24+ | https://docker.com |
| kind | 0.20+ | `brew install kind` |
| kubectl | 1.28+ | `brew install kubectl` |
| Helm | 3.12+ | `brew install helm` |
| Node | 20+ | `brew install node` |
| wscat (optional) | any | `npm i -g wscat` |

**Free resources needed:** ~4 GB RAM, ~10 GB disk.

**Repos that must be present side-by-side:**

```
Projects/
  distributed-core/     # peer library — built first
  dc-k8s-operator/      # operator + CRDs
  realtime-examples/    # gateway runtime (this repo)
  platform-api/         # HTTP pipeline/presence API
  managed-nosql-store/  # local DynamoDB stand-in, built by docker compose
```

All five are public. The commands below assume `~/Projects`; use your own folder.

```bash
mkdir -p ~/Projects && cd ~/Projects
for repo in distributed-core dc-k8s-operator realtime-examples platform-api managed-nosql-store; do
  git clone "https://github.com/connorhoehn/$repo.git"
done
```

---

## Phase 0 — Build the peer libraries (5 min)

The operator imports `distributed-core` directly, so it must be built before
the operator build.

```bash
cd ~/Projects/distributed-core
npm install && npm run build

cd ~/Projects/dc-k8s-operator
npm install && npm run build
```

Verify:

```bash
ls ~/Projects/dc-k8s-operator/dist/controlplane/operator/cmd/operator.js
# should exist — no errors from tsc
```

---

## Phase 1 — Start backing services (5 min)

The gateway's `docker-compose.local.yml` starts Redis and a DynamoDB stand-in
built from `managed-nosql-store`.

```bash
cd ~/Projects/realtime-examples
docker compose -f docker-compose.local.yml up --build redis dynamodb -d
```

Verify both containers are running:

```bash
docker ps --filter "name=local-redis" --filter "name=dynamodb" \
  --format "table {{.Names}}\t{{.Status}}"
```

Expected:

```
NAMES          STATUS
dynamodb       Up N seconds
local-redis    Up N seconds
```

Spot-check Redis and DynamoDB Local are responding:

```bash
# Redis
docker exec local-redis redis-cli ping
# Expected: PONG

# DynamoDB Local (managed-nosql-store)
curl -s http://localhost:8000/ | head -5
# Expected: any HTTP response (non-connection-refused)
```

> **Port mapping:** Redis binds to `localhost:6379`. DynamoDB Local binds to
> `localhost:8000`. These are the defaults the gateway `npm run dev:gw` script
> hard-codes via `LOCALSTACK_ENDPOINT=http://localhost:8000`.

---

## Phase 2 — Create the kind cluster and install CRDs (10 min)

### 2a. Create the cluster

```bash
kind create cluster --name capability-platform
kubectl config use-context kind-capability-platform
kubectl get nodes
```

Expected:

```
NAME                                STATUS   ROLES           AGE   VERSION
capability-platform-control-plane   Ready    control-plane   30s   v1.31+
```

### 2b. Install the operator chart (includes operator + system CRDs)

```bash
cd ~/Projects/dc-k8s-operator

helm install dcore-operator ./helm/distributed-core-operator \
  --namespace dcore-system --create-namespace \
  --set crds.install=true
```

> The operator Deployment will crash-loop at this point because
> `ghcr.io/distributed-core/operator` is a placeholder image. That is expected —
> we run the operator out-of-cluster in Phase 3 instead. The Helm chart still
> registers all CRDs and RBAC.

### 2c. Install the platform feature CRDs

```bash
helm install platform-feature-crds ./helm/platform-feature-crds \
  --namespace dcore-system
```

### 2d. Verify all CRDs are established

```bash
kubectl get crd | grep -E 'platform\.connorhoehn\.dev|distributed-core\.dev'
```

Expected (7 platform CRDs + system CRDs):

```
agenticpipelines.platform.connorhoehn.dev
chatrooms.platform.connorhoehn.dev
collaborativedocuments.platform.connorhoehn.dev
fileuploadendpoints.platform.connorhoehn.dev
presencegroups.platform.connorhoehn.dev
realtimechannels.platform.connorhoehn.dev
videohangouts.platform.connorhoehn.dev
applications.distributed-core.dev
resourceclaims.distributed-core.dev
scalingpolicies.distributed-core.dev
workloads.distributed-core.dev
...
```

Wait for the CRDs you'll use to be `Established`:

```bash
kubectl wait crd \
  chatrooms.platform.connorhoehn.dev \
  realtimechannels.platform.connorhoehn.dev \
  --for=condition=Established --timeout=60s
```

---

## Phase 3 — Start the operator out-of-cluster (5 min)

Run the operator locally against the kind cluster. It will use your current
`KUBECONFIG` and connect to the local Redis.

```bash
cd ~/Projects/dc-k8s-operator

OPERATOR_NAMESPACE=default \
LEADER_ELECTION=false \
REDIS_URL=redis://localhost:6379 \
EVENT_CATALOG_URL=http://localhost:3010 \
INFRA_DRY_RUN=true \
node dist/controlplane/operator/cmd/operator.js
```

Key env vars:

| Var | Value | Why |
|-----|-------|-----|
| `OPERATOR_NAMESPACE` | `default` | Namespace to watch for CRs |
| `LEADER_ELECTION` | `false` | Skip Lease acquisition for single out-of-cluster run |
| `REDIS_URL` | `redis://localhost:6379` | Same Redis the gateway uses |
| `EVENT_CATALOG_URL` | `http://localhost:3010` | event-catalog default port; may 404 if not running — see troubleshooting |
| `INFRA_DRY_RUN` | `true` | Logs what DDB tables it would create; no real AWS calls |

Expected startup logs:

```json
{"level":"info","msg":"operator starting","config":{"namespace":"default","leaderElection":false}}
{"level":"info","msg":"[Manager] leader acquired — starting informers"}
{"level":"info","msg":"[Manager] informers started"}
```

Leave this terminal running. Open a new terminal for Phase 4.

---

## Phase 4 — Start the gateway (5 min)

In a new terminal:

```bash
cd ~/Projects/realtime-examples
npm install
npm run dev:gw
```

The `dev:gw` script bakes in all required env vars:

```
REDIS_ENDPOINT=localhost
LOCALSTACK_ENDPOINT=http://localhost:8000
SKIP_AUTH=true
INSECURE_DEV_MODE=true
BIND_HOST=127.0.0.1
AWS_REGION=us-east-1
COGNITO_REGION=us-east-1
COGNITO_USER_POOL_ID=us-east-1_localdev000
```

Gateway listens on `PORT` (default `8080`):

```bash
curl http://localhost:8080/health
```

Expected response: HTTP 200, JSON body with `status` field (may be `healthy` or
`degraded` — degraded is acceptable when DDB tables are not yet created).

---

## Phase 5 — Start platform-api (optional, 5 min)

Platform-api is needed for pipeline triggers, presence history, and activity
feeds. It is optional for the basic chat-demo verification in Phase 7.

In a new terminal:

```bash
cd ~/Projects/platform-api
npm install
REDIS_ENDPOINT=localhost \
LOCALSTACK_ENDPOINT=http://localhost:8000 \
SKIP_AUTH=true \
INSECURE_DEV_MODE=true \
NODE_ENV=development \
AWS_REGION=us-east-1 \
COGNITO_REGION=us-east-1 \
COGNITO_USER_POOL_ID=us-east-1_localdev000 \
npm run dev
```

Platform-api listens on port `3001` (default; override with `PORT`):

```bash
curl http://localhost:3001/health
# Expected: { "status": "ok" }
```

---

## Phase 6 — Apply your first ChatRoom CR (2 min)

In a new terminal (with `kubectl config use-context kind-capability-platform`
still active):

```bash
kubectl apply -f - <<'EOF'
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: ChatRoom
metadata:
  name: hello-room
  namespace: default
spec:
  channel: "chat:demo-room"
  eventBundle: "chat@1.0.0"
  permissions:
    publishers:
      - role:member
    subscribers:
      - role:member
EOF
```

> `spec.channel` is set to `chat:demo-room` to match the gateway's chat-demo
> frontend page (`frontend/src/pages/ChatDemoPage.tsx` hardwires this channel).
> You can use any channel name — the ChatRoom CR declares it to the operator;
> the gateway's Redis pub/sub works for any channel regardless.

Watch the reconciliation:

```bash
kubectl get chatroom hello-room -w
```

Expected phase transitions (typically within 5-10 seconds):

```
NAME         CHANNEL          PHASE         BUNDLE       AGE
hello-room   chat:demo-room   Pending       chat@1.0.0   0s
hello-room   chat:demo-room   Provisioning  chat@1.0.0   1s
hello-room   chat:demo-room   Ready         chat@1.0.0   8s
```

> If `BundleResolved` fails because event-catalog is not running, the CR lands
> in `Failed`. See troubleshooting. The gateway chat still works — the CR is
> declarative metadata only.

Inspect full status:

```bash
kubectl describe chatroom hello-room
```

Verify the child `RealtimeChannel` was created:

```bash
kubectl get chatroom,realtimechannel -n default
```

---

## Phase 7 — Open the chat demo in two browser tabs (5 min)

Start the frontend dev server in a new terminal:

```bash
cd ~/Projects/realtime-examples/frontend
npm install
npm run dev
```

Vite starts on port `15174` (configured in `frontend/vite.config.ts`,
`strictPort: true`).

Open **http://localhost:15174/chat-demo** in two separate browser windows.

The page connects its own `GatewaySocketProvider` to `ws://localhost:8080`
and joins channel `chat:demo-room`.

**Send a message:**

1. In window 1: type "Hello platform" in the message input and press Enter.
2. Observe the message appear in both windows within under 100 ms via Redis
   pub/sub relay.

**Verify via CLI (optional):**

```bash
# If wscat is installed
wscat -c ws://localhost:8080
# Once connected, send a WS message (JSON envelope):
# {"service":"chat","action":"join","channel":"chat:demo-room"}
# {"service":"chat","action":"message","channel":"chat:demo-room","message":"hello"}
```

---

## Phase 8 — Verify durability (5 min)

Chat messages are persisted to the `chat-messages` DynamoDB table
(env var `DYNAMODB_CHAT_TABLE`, default `chat-messages`).

Scan the table via DynamoDB Local:

```bash
aws dynamodb scan \
  --table-name chat-messages \
  --endpoint-url http://localhost:8000 \
  --region us-east-1 \
  --no-sign-request \
  --query 'Items[*].{channel:channelId.S,msg:message.S,ts:timestamp.S}'
```

You should see your messages with `channelId = "chat:demo-room"`.

**History on reconnect:** Refresh one of the browser windows. The chat demo
calls the gateway's history endpoint on rejoin. The last N messages are loaded
from DynamoDB and displayed before the live pub/sub stream resumes.

---

## Phase 9 — Scale up: deploy a second ChatRoom (5 min)

Apply a second CR with a distinct channel:

```bash
kubectl apply -f - <<'EOF'
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: ChatRoom
metadata:
  name: team-room
  namespace: default
spec:
  channel: "chat:team-room"
  eventBundle: "chat@1.0.0"
  persistence:
    backend: ddb
    retentionDays: 30
  permissions:
    publishers:
      - role:admin
    subscribers:
      - role:member
      - role:admin
EOF
```

Verify both rooms coexist:

```bash
kubectl get chatroom -n default
```

Expected:

```
NAME         CHANNEL          PHASE   BUNDLE       AGE
hello-room   chat:demo-room   Ready   chat@1.0.0   5m
team-room    chat:team-room   Ready   chat@1.0.0   10s
```

Messages to `chat:demo-room` and `chat:team-room` are completely isolated — they
use separate Redis pub/sub keys and, with `persistence.backend: ddb`, separate
DDB partition key ranges.

---

## Validation Checklist

- [ ] `docker ps` shows `local-redis` and `dynamodb` containers Up
- [ ] `kubectl get crd | grep platform.connorhoehn.dev` lists 7 CRDs
- [ ] Operator terminal shows `[Manager] informers started`
- [ ] `curl http://localhost:8080/health` returns HTTP 200
- [ ] `curl http://localhost:3001/health` returns HTTP 200 (if platform-api running)
- [ ] `kubectl get chatroom hello-room` shows `PHASE = Ready`
- [ ] `kubectl get realtimechannel` shows `hello-room-channel` at `Ready`
- [ ] Browser window 1 and window 2 both show messages on http://localhost:15174/chat-demo
- [ ] `aws dynamodb scan --table-name chat-messages ...` returns message rows
- [ ] Second `ChatRoom` (`team-room`) reconciles to `Ready` without affecting `hello-room`

---

## Troubleshooting

### ChatRoom stuck in `Pending`

The informer may not have fired yet. Wait 5 seconds and re-check. If still stuck:

```bash
kubectl describe chatroom hello-room   # look at Events section
```

Common causes:
- CRDs not `Established`: re-run `helm install platform-feature-crds`.
- Operator not running: confirm `[Manager] leader acquired` in the operator terminal.

### ChatRoom stuck in `WaitingForChannel`

The child `RealtimeChannel` is not reaching `Ready`. Check its status:

```bash
kubectl describe realtimechannel hello-room-channel
```

The `RealtimeChannelController` reconciles independently. Look for
`BundleResolved: False` — this means event-catalog is unreachable.

### ChatRoom reaches `Failed` with reason `BundleNotFound`

The operator calls `EVENT_CATALOG_URL` to resolve `spec.eventBundle`. If
event-catalog is not running, every reconcile fails at bundle resolution.

Options:
1. Start event-catalog locally (`cd ~/Projects/event-catalog && npm run dev`).
   It listens on port 3010 by default.
2. Accept the `Failed` phase — the gateway still routes chat messages through Redis
   pub/sub regardless of CR phase. The CR is declarative metadata only.

### `ControlPlanePublished: False`

The operator failed to write the feature manifest to Redis. Verify:

```bash
redis-cli -h localhost ping
# Expected: PONG
```

If Redis is not reachable, restart the operator with `REDIS_URL=redis://localhost:6379`.

### Gateway can't reach Redis

The `dev:gw` script hard-codes `REDIS_ENDPOINT=localhost`. If your Docker
network remapped port 6379, set `REDIS_ENDPOINT` and `REDIS_PORT` explicitly:

```bash
REDIS_ENDPOINT=127.0.0.1 REDIS_PORT=6379 npm run dev:gw
```

### DDB table not created / chat history empty

The gateway auto-creates the `chat-messages` table on first write if the DDB
client can reach `LOCALSTACK_ENDPOINT`. Check:

```bash
aws dynamodb list-tables \
  --endpoint-url http://localhost:8000 \
  --region us-east-1 \
  --no-sign-request
```

If empty, confirm the DynamoDB Local container is running (`docker ps`) and that
`LOCALSTACK_ENDPOINT=http://localhost:8000` is set in the gateway process.

### ChatRoom `Ready` but messages don't appear in the second browser

1. Verify both tabs show `chat:demo-room` as the active channel (page title or
   browser DevTools Network tab → WS frames).
2. Check gateway logs for `[chat] join` and `[chat] message` lines.
3. Confirm the frontend Vite proxy is NOT stripping WS connections — the
   `vite.config.ts` proxy only covers `/api` HTTP, not WS; the page connects
   directly to `ws://localhost:8080`.

### `LEADER_ELECTION=false` warning in operator logs

This is expected for an out-of-cluster single-instance run. The operator becomes
leader immediately without contesting a Kubernetes Lease. Do not set
`LEADER_ELECTION=true` unless you run multiple operator replicas.

### `kind delete cluster` then re-create: CRDs missing

Helm releases are cluster-scoped. After cluster recreation you must re-run
both Helm installs from Phase 2:

```bash
cd ~/Projects/dc-k8s-operator
helm install dcore-operator ./helm/distributed-core-operator \
  --namespace dcore-system --create-namespace --set crds.install=true
helm install platform-feature-crds ./helm/platform-feature-crds \
  --namespace dcore-system
```

### Port 15174 already in use

`frontend/vite.config.ts` sets `strictPort: true`. Kill whatever is on 15174:

```bash
lsof -ti:15174 | xargs kill -9
cd ~/Projects/realtime-examples/frontend && npm run dev
```

### `npm run dev:gw` exits immediately with TS errors

The gateway TypeScript imports `distributed-core`. If `distributed-core` was
updated in the sibling repo, rebuild it first:

```bash
cd ~/Projects/distributed-core
npm run build
cd ~/Projects/realtime-examples
npm install   # picks up rebuilt dist
npm run dev:gw
```

### Operator pod in cluster is CrashLoopBackOff

Expected — the Helm chart points to `ghcr.io/distributed-core/operator` which
is a placeholder image. The operator is intentionally run out-of-cluster for
local development (Phase 3). The CrashLoop does not affect CRD installation or
RBAC.

### DDB `ResourceNotFoundException` from gateway

The table has not been created yet. Send at least one chat message from the
browser first — the gateway creates the table on first write. Alternatively,
pre-create it:

```bash
aws dynamodb create-table \
  --table-name chat-messages \
  --attribute-definitions \
    AttributeName=channelId,AttributeType=S \
    AttributeName=messageId,AttributeType=S \
  --key-schema \
    AttributeName=channelId,KeyType=HASH \
    AttributeName=messageId,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST \
  --endpoint-url http://localhost:8000 \
  --region us-east-1 \
  --no-sign-request
```

---

## Clean Up

```bash
# Delete CRs (owner references cascade-delete child RealtimeChannels)
kubectl delete chatroom --all -n default

# Uninstall Helm releases
helm uninstall platform-feature-crds -n dcore-system
helm uninstall dcore-operator -n dcore-system

# Destroy kind cluster
kind delete cluster --name capability-platform

# Stop backing services
cd ~/Projects/realtime-examples
docker compose -f docker-compose.local.yml down
```

---

## What's Next

- [Tutorial 01: Your First ChatRoom (dc-k8s-operator)](https://github.com/connorhoehn/dc-k8s-operator/blob/main/docs/tutorials/01-first-chatroom.md)
  — deeper walkthrough with DDB persistence enabled and owner-reference verification.
- [Tutorial 02: PresenceGroup + CollaborativeDocument](https://github.com/connorhoehn/dc-k8s-operator/blob/main/docs/tutorials/02-presence-and-collab-doc.md)
  — add live presence roster and Y.js collaborative editing.
- [Build a new app in a day](./build-an-app.md)
  — end-to-end guide for wiring a new consumer app against the platform libraries.
- **Enable durable pipeline events** — set `MESSAGE_QUEUE_URL=http://localhost:3000`
  in the gateway env and start message-queue (`cd ~/Projects/message-queue && npm run dev`).
