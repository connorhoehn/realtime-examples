# Deploy a RealtimeChannel CR end-to-end

This runbook walks through deploying a `platform.connorhoehn.dev/v1alpha1`
`RealtimeChannel` custom resource in a local colima/k3s cluster and validating
the operator → ControlPlaneChannel → websocket-gateway round-trip.

Status as of 2026-05-25: the platform is **plumbed but not wire-clean**. The
runbook documents the known blockers; see "Wire bugs" at the bottom.

## Prereqs

- `colima start --profile default --kubernetes` (k3s cluster, kubectl context
  `colima`)
- `dc-k8s-operator` repo cloned at `../dc-k8s-operator`
- `distributed-core` repo cloned at `../distributed-core`
- websocket-gateway running in namespace `websocket-gateway` (Tilt-managed)
- Redis reachable in-cluster at `wsg-websocket-gateway-redis.websocket-gateway.svc.cluster.local:6379`
- DynamoDB-local reachable at `wsg-websocket-gateway-dynamodb.websocket-gateway.svc.cluster.local:8000`

## 1. Install the CRDs

```bash
helm upgrade --install platform-feature-crds \
  ../dc-k8s-operator/helm/platform-feature-crds \
  --namespace dcore-system
kubectl get crd | grep platform.connorhoehn.dev
# Expect 7 CRDs: agenticpipelines, chatrooms, collaborativedocuments,
# fileuploadendpoints, presencegroups, realtimechannels, videohangouts.
```

The CRDs install cleanly. No cert-manager dependency (admission webhook is
disabled by default in `values.yaml`).

## 2. Rebuild the operator image with feature controllers

The pre-existing `dc-operator:test` image in colima was built BEFORE the
feature controllers landed. You must rebuild from source:

```bash
# 2a. Pack distributed-core
cd ../distributed-core
npm pack                                # produces distributed-core-0.37.2.tgz

# 2b. Stage tarball where Dockerfile expects it
cd ../dc-k8s-operator
cp ../distributed-core/distributed-core-0.37.2.tgz ./distributed-core-0.20.0.tgz
docker build -f Dockerfile.operator -t dc-operator:test .

# 2c. Patch missing `redis` peer dep (see wire bug #1)
cat > /tmp/Dockerfile.patch <<'EOF'
FROM dc-operator:test
USER root
COPY distributed-core-0.37.2.tgz /tmp/dc.tgz
RUN cd /app && npm install --no-save --omit=optional redis@^5 /tmp/dc.tgz
USER node
CMD ["node", "dist/controlplane/operator/cmd/operator.js"]
EOF
docker build -f /tmp/Dockerfile.patch -t dc-operator:test-v2 .

# 2d. Load into colima's k3s containerd
docker save dc-operator:test-v2 -o /Users/$(whoami)/Projects/dc-op.tar
colima ssh -- sudo ctr -n k8s.io images import /Users/$(whoami)/Projects/dc-op.tar
```

## 3. Patch the operator ClusterRole

Helm release `dc-operator` (chart `distributed-core-operator-0.1.0` /
appVersion 0.14.2) installed RBAC that ONLY covers `distributed-core.dev`
APIs. The chart version 0.30.0 adds `platform.connorhoehn.dev` rules — until
the helm release is upgraded, patch the ClusterRole inline:

```bash
python3 -c '
import json, subprocess
cr = json.loads(subprocess.check_output(["kubectl","get","clusterrole","dc-operator-distributed-core-operator","-o","json"]))
cr["rules"].extend([
  {"apiGroups":["platform.connorhoehn.dev"],
   "resources":["realtimechannels","chatrooms","presencegroups","collaborativedocuments","agenticpipelines","videohangouts","fileuploadendpoints"],
   "verbs":["get","list","watch","create","update","patch","delete"]},
  {"apiGroups":["platform.connorhoehn.dev"],
   "resources":["realtimechannels/status","chatrooms/status","presencegroups/status","collaborativedocuments/status","agenticpipelines/status","videohangouts/status","fileuploadendpoints/status"],
   "verbs":["patch","update","get"]},
  {"apiGroups":["platform.connorhoehn.dev"],
   "resources":["realtimechannels/finalizers","chatrooms/finalizers","presencegroups/finalizers","collaborativedocuments/finalizers","agenticpipelines/finalizers","videohangouts/finalizers","fileuploadendpoints/finalizers"],
   "verbs":["update","patch"]},
])
print(json.dumps(cr))' | kubectl apply -f -
```

## 4. Configure operator env + restart

The pre-existing operator Deployment has no `REDIS_URL`, `EVENT_CATALOG_URL`,
or `DYNAMODB_ENDPOINT` set — defaults from `cmd/operator.ts` point at
`redis://localhost:6379` and `http://event-catalog:4000`, neither of which
exist on the default operator pod.

```bash
kubectl set env deploy/dc-operator-distributed-core-operator -n dcore-system \
  REDIS_URL=redis://wsg-websocket-gateway-redis.websocket-gateway.svc.cluster.local:6379 \
  EVENT_CATALOG_URL=http://event-catalog:4000 \
  DYNAMODB_ENDPOINT=http://wsg-websocket-gateway-dynamodb.websocket-gateway.svc.cluster.local:8000 \
  INFRA_DRY_RUN=true \
  AWS_REGION=us-east-1 AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local

kubectl set image deploy/dc-operator-distributed-core-operator -n dcore-system \
  operator=dc-operator:test-v2

kubectl rollout status deploy/dc-operator-distributed-core-operator -n dcore-system
```

## 5. Stand up a stub event-catalog (or run the real one)

The operator's `RealtimeChannelReconciler` calls
`BundleResolver.resolveBundle(spec.eventBundle)` against `EVENT_CATALOG_URL`.
For a smoke test, a 50-line Node stub is enough:

```bash
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata: { name: fake-ec-script, namespace: dcore-system }
data:
  server.js: |
    const http = require('http');
    http.createServer((req, res) => {
      console.log(req.method, req.url);
      res.setHeader('Content-Type', 'application/json');
      if (req.url.startsWith('/api/bundles/')) {
        res.writeHead(200);
        res.end(JSON.stringify({
          name: 'chat-signal', version: '1.0.0',
          fingerprint: 'sha256:fake-chat-signal-bundle',
          events: ['channel_message'],
        }));
      } else { res.writeHead(200); res.end('{"ok":true}'); }
    }).listen(4000);
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: event-catalog, namespace: dcore-system }
spec:
  replicas: 1
  selector: { matchLabels: { app: event-catalog } }
  template:
    metadata: { labels: { app: event-catalog } }
    spec:
      containers:
      - name: ec
        image: node:20-alpine
        command: ["node", "/scripts/server.js"]
        ports: [{ containerPort: 4000 }]
        volumeMounts: [{ name: script, mountPath: /scripts }]
      volumes: [{ name: script, configMap: { name: fake-ec-script } }]
---
apiVersion: v1
kind: Service
metadata: { name: event-catalog, namespace: dcore-system }
spec:
  selector: { app: event-catalog }
  ports: [{ port: 4000, targetPort: 4000 }]
EOF
```

## 6. Apply the CR

```bash
kubectl apply -f examples/crds/smoke-test-channel.yaml
kubectl get realtimechannel -n dcore-system smoke-test-channel
# NAME                 CHANNEL      PHASE   BUNDLE
# smoke-test-channel   smoke:test           chat-signal@1.0.0
```

## 7. Verify reconciliation

```bash
# Operator metrics — reconcile counter should tick.
kubectl port-forward -n dcore-system deploy/dc-operator-distributed-core-operator 18080:8080 &
curl -s localhost:18080/metrics | grep 'dcore_reconcile_total{controller="realtime-channel"}'

# Event-catalog should see hits.
kubectl logs -n dcore-system deploy/event-catalog --tail=10

# Finalizer added on first reconcile.
kubectl get realtimechannel -n dcore-system smoke-test-channel -o jsonpath='{.metadata.finalizers}'
```

## 8. Cleanup

```bash
kubectl delete realtimechannel -n dcore-system smoke-test-channel
kubectl delete -f - <<EOF
$(cat examples/crds/smoke-test-channel.yaml | sed 's/dcore-system/dcore-system/')
EOF
```

DDB tables: with `persistence.enabled: false`, the operator never calls
`InfraProvisioner.ensureDdbTable`, so no `rtc-*` table is created. Verify:

```bash
aws --endpoint-url http://localhost:8000 dynamodb list-tables --region us-east-1 \
  | jq '.TableNames[] | select(startswith("rtc-"))'
```

---

## Wire bugs found (2026-05-25 validation)

This validation surfaced 9 wire bugs that block end-to-end CRD-driven channel
provisioning. Severity legend: 5 = total blocker, 1 = cosmetic.

### #1 Operator missing `redis` peer dep — severity 4

`distributed-core/RedisPubSubManager` requires `redis@^5` as a peer dep, but
`dc-k8s-operator/package.json` doesn't declare it. The operator crashes at
startup:

```
Error: RedisPubSubManager: the 'redis' package is required but not installed.
```

Fix: add `"redis": "^5.0.0"` to `dc-k8s-operator` deps.

### #2 `npm install --omit=dev redis` prunes `distributed-core` — severity 3

`distributed-core` is in `devDependencies` of `dc-k8s-operator`. Any
post-build `npm install --omit=dev` to add a runtime dep will prune DC and
brick the operator. Move `distributed-core` to `dependencies`.

### #3 Operator ClusterRole missing platform.connorhoehn.dev rules — severity 5

Existing helm release (`distributed-core-operator-0.1.0` / 0.14.2) does NOT
include the new platform.connorhoehn.dev rules. Operator's first list call to
CustomObjectsApi 403s and CrashLoopBackOff. Fix: upgrade the helm release to
chart 0.30.0 (which has the rules — see step 3 inline patch as workaround).

### #4 Informers are namespace-scoped to operator's own namespace — severity 5

`cmd/operator.ts:204-239` wires all feature CRD informers to
`OPERATOR_NAMESPACE` (default `dcore-system`). A CR in `websocket-gateway`
namespace is silently ignored — no logs, no events, just no reconcile.

Fix options:
(a) Set `wireInformer(..., scope='cluster')` for namespaced CRDs.
(b) Document that CRs must live in the operator's namespace.

### #5 `becomeLeader` and `onLeader` race — severity 2

`Manager.becomeLeader()` starts `this.informers` then fires
`leadershipCallbacks`. `cmd/operator.ts` builds informers AFTER `mgr.add()`
calls and registers `mgr.onLeader(() => Promise.all(informers.map(i =>
i.start())))`. Works in practice because `informers` is closed-over by
reference, but the dependency order is fragile.

### #6 No log output from reconciler on success or silent-failure paths — severity 3

`RealtimeChannelReconciler` has zero `console.log` / structured log
statements. The only observable signal is `dcore_reconcile_total` metric,
which increments regardless of whether `cp.publish()` actually fired. Triage
required a manual `redis-cli MONITOR` to determine whether the operator was
publishing.

Fix: add `console.log({level:'info', msg:'reconciled', namespace, name, phase})`
at each major step.

### #7 `patchStatus` writes to non-status subresource and swallows errors — severity 4

`RealtimeChannelReconciler.patchStatus` calls
`applier.apply({ ..., status })` which goes through
`patchNamespacedCustomObject` (NOT the `/status` subresource). The K8s API
server strips the `status` field on that path. Result: `.status` is NEVER
populated, even on successful reconciles. The try-catch swallows the
resulting protocol-level no-op silently.

Fix: use `patchNamespacedCustomObjectStatus` and `applier.applyStatus()`.

### #8 Gateway's redis client doesn't support psubscribe — severity 5 (BLOCKER)

`websocket-gateway` pins `redis@^4.6.0` (currently resolved to 4.7.1).
`distributed-core/RedisPubSubManager.subscribePattern()` requires `psubscribe`
which doesn't exist on redis@4. The gateway logs at startup:

```
[control-plane] startup error (non-fatal):
RedisPubSubManager: the redis client does not support psubscribe.
Upgrade to redis@^5 or supply a createClient factory that implements psubscribe.
```

The `GatewayControlPlane` catches this as non-fatal — the gateway runs without
ANY pattern subscription to `feature.realtime-channel.*` / `chat-room.*` /
`presence-group.*`. Even with a perfectly-functioning operator, the gateway
will never receive CRD-driven channel configs.

Fix: bump gateway's redis pin to `^5.0.0`.

### #9 Operator process doesn't actually publish to Redis — severity 5

Even after fixes #1–#5, MONITOR on the gateway's Redis shows ZERO
`PUBLISH cp:feature.realtime-channel.*` from the operator pod despite
~500+ reconciles per CR. Inside the operator pod, a manual
`ControlPlaneClient.publish()` test DOES publish to Redis successfully —
proving the wiring works in isolation. The reconciler's execution path
silently exits before reaching `cp.publish()`, but root cause was not
isolated in this validation (logs are silent per bug #6).

Strong suspect: `patchStatus` silently throwing on a non-status-subresource
patch error in a way that aborts the reconcile via promise rejection that's
then swallowed by the outer `try` in `Controller.reconcile`. The
`dcore_reconcile_errors_total` counter stays at 0 — consistent with an
uncaught promise rejection in normalReconcile being swallowed at the awaiter.

Reproduce: `kubectl exec -n dcore-system deploy/dc-operator-distributed-core-operator -- node -e '...'`
with the manual publish snippet above.

---

## Bottom line (2026-05-25)

**Status: paper-only end-to-end.** Operator + CRDs + gateway-side subscriber
all compile and unit-test, but the wire path between them does not work in a
real cluster as of today:

- Operator side: reconciler runs but doesn't actually publish to Redis (bug #9).
- Gateway side: would not receive the publish anyway because pattern
  subscription failed at startup (bug #8).

Both ends need the `redis@^5` upgrade (bugs #1 + #8) and the operator
reconciler needs observability (#6) + a real fix for the publish path (#9)
before a single message can flow CR → channel.
