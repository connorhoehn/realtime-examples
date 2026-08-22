# Tilt local-dev recovery runbook

How to recover from common stuck states when running `tilt up` against colima + k3s + the lvs-sfu / gateway stack. Pulled from incidents through 2026-06-01.

## Quick triage

If a hangout test isn't working, run these checks in order. Each one names a specific recovery section below.

| Symptom in browser console / Tilt UI | Likely cause | Section |
|--------------------------------------|--------------|---------|
| `WebSocket connection to 'ws://localhost:18080/' failed` (intermittent) | FE reconnect storm — usually benign in dev | §6 |
| `ws://localhost:3901/api/channels/.../ws` failed | SFU pod down or Tilt port-forward stale | §3 |
| ICE: `checking → disconnected → failed` after `transport connected` | UDP path black-holed by stale conntrack after pod churn | §2 |
| Tilt UI: `lvs-sfu` pending forever with "address already in use" on 40001 | Two Tilt sessions fighting host ports | §1 |
| ICE timeout out-of-the-box on a fresh `tilt up` | `MEDIASOUP_ANNOUNCED_IP` doesn't match current colima VM | §4 |
| `kubectl exec` works but pod refuses media | Pod hostPort not actually exposed (k3s race) | §2 |
| Gateway logs `Could not load credentials from any providers` | AWS creds dir empty — non-blocking in dev | §5 |

## §1 — Stale Tilt session holding host ports

**Symptom:** New `tilt up` reports `bind: address already in use` for one or more of these ports. New SFU pod stays in `Pending`. From host: `lsof -iTCP:40001 -sTCP:LISTEN` shows a Tilt PID that didn't come from today's terminal.

**Cause:** A previous `tilt up` (from a different shell, possibly days ago) is still running and holding `kubectl port-forward` connections.

**Fix:**
```bash
# Find every Tilt running on this machine
ps aux | grep "tilt up" | grep -v grep
# Pick the one(s) not from your current session and kill
kill <PID>
# Confirm port freed
lsof -iTCP:40001 -sTCP:LISTEN
# Re-trigger the SFU resource so the current Tilt re-binds
tilt trigger lvs-sfu
```

## §2 — UDP black-hole after pod churn (DTLS times out post-rebuild)

**Symptom:** SFU log shows `iceState: completed` (or "transport connected") followed ~30s later by `dtlsState: failed` / `DTLS handshake failed`. Browser console shows `connectionState → failed` after `connecting`. Media producers get created server-side but die immediately.

**Cause:** k3s sets up iptables DNAT for hostPort exposure. After a pod is replaced (a delete + new ReplicaSet), conntrack entries from the OLD pod can linger, and the new pod's mediasoup gets the UDP packets but the return path is wrong. Symptoms persist until conntrack flushes or the new pod replaces the entries.

**Fix (most reliable):** Force-delete the SFU pod once. The replacement gets fresh iptables + conntrack.

```bash
kubectl delete pod -n realtime-examples -l app=lvs-sfu
# Wait for the new pod to be Ready (~30s)
kubectl wait -n realtime-examples --for=condition=Ready pod -l app=lvs-sfu --timeout=60s
# Confirm mediasoup is bound on UDP 40000 inside the pod
POD=$(kubectl get pods -n realtime-examples -l app=lvs-sfu -o jsonpath='{.items[0].metadata.name}')
kubectl exec -n realtime-examples "$POD" -- sh -c 'cat /proc/net/udp | awk "NR>1 { printf \"%d\\n\", (\"0x\" substr(\$2, index(\$2,\":\")+1)) + 0 }" | sort -un | grep 40000'
# Expect output: 40000
```

If DTLS still fails after a fresh pod, escalate to §3 (Tilt port-forward) or §4 (announced IP).

## §3 — SFU port-forward broken (Tilt 3901 stale)

**Symptom:** Browser can't open `ws://localhost:3901/api/channels/.../ws` for signaling. SFU pod is healthy from `kubectl logs` perspective.

**Fix:**
```bash
# Confirm Tilt is forwarding 3901
lsof -iTCP:3901 -sTCP:LISTEN     # expect: tilt <pid> ... localhost:nimsh (LISTEN)
# Re-trigger the resource (clean reconnect of the kubectl port-forward)
tilt trigger lvs-sfu
# If still broken, the underlying pod may need a kick
kubectl delete pod -n realtime-examples -l app=lvs-sfu
```

## §4 — `MEDIASOUP_ANNOUNCED_IP` mismatch (colima IP drift)

**Symptom:** A completely fresh `tilt up` (no recent pod churn) still fails ICE. Confirm `colima list` and the Tiltfile both reference the same VM IP.

**Fix:** The Tiltfile hardcodes `192.168.64.2` at two env entries (`MEDIASOUP_ANNOUNCED_IP` + `MEDIASOUP_ANNOUNCED_IP_TCP`, around Tiltfile:286/292). If a colima profile bumped to a different IP (rare, but possible after `colima stop` / `colima delete` / fresh install), the SFU announces an unreachable address.

```bash
# Confirm colima's current VM IP
colima list
# Compare to Tiltfile
grep -n "MEDIASOUP_ANNOUNCED_IP" Tiltfile
# If they diverge, edit Tiltfile and re-trigger lvs-sfu
```

## §5 — Gateway "Could not load credentials from any providers" — non-blocking

**Symptom:** Gateway log spams `"Failed to send metrics to CloudWatch"` with credentials error.

**Cause:** Dev cluster has no AWS creds; the CloudWatch exporter is wired but can't authenticate. In dev this is intentional (the leader-elected `metrics-aggregator` singleton stays unwired because `cloudWatchExporter` dep is absent — see `lvs-dc-drift-2026-06-01.md` memory). Logs are noisy but the gateway is functional.

**Fix:** None needed for local dev. Suppress at log-level if it bothers you.

## §6 — FE WS reconnect storm

**Symptom:** Browser console shows `WebSocket is closed before the connection is established` repeatedly. Gateway logs show many `Session restored from Redis` lookups for the same token in a short window.

**Cause:** React.StrictMode in `frontend/src/main.tsx` double-invokes effects in dev. The WS hook in `frontend/src/hooks/useWebSocket.ts` re-opens on every effect re-run; the loser of each race shows as `closed before established`. Gateway absorbs these fine (each is a clean Redis lookup).

**Disposition:** Cosmetic in dev; harmless in prod (StrictMode doesn't apply there). Wave 1 of `.agent/WAVE-PLAN-2026-06-01.md` includes a real fix.

## Heavyweight resets (last resort)

Use these only when nothing else helps — each loses state.

### Full SFU reset
```bash
# Delete all SFU resources; let Tilt re-deploy on next sync
kubectl delete pods,replicasets -n realtime-examples -l app=lvs-sfu
tilt trigger lvs-sfu
```

### Full Tilt restart
```bash
# In the Tilt-running terminal, Ctrl-C
# Confirm nothing left behind
ps aux | grep "tilt up" | grep -v grep    # should be empty
lsof -iTCP:40001 -sTCP:LISTEN              # should be empty
# Restart
tilt up
```

### Nuclear option — colima reset
**Destroys all containers + volumes.** Only when k3s/colima networking is itself corrupted.

```bash
# Save anything you care about first; this nukes:
#  - all running pods + their persistent volumes (incl. recordings host-path)
#  - the colima VM's docker state
colima stop
colima delete
colima start --kubernetes
tilt up   # re-deploy everything from scratch
```

## Things this runbook does not solve

- **Real prod bugs in SFU code** — those go through the LVS sibling repo (`../live-video-streaming`), not here.
- **Cross-repo pin divergence** — see Wave 1 plan + `lvs-dc-drift-2026-06-01.md` memory.
- **Gateway auth issues** — out of scope; check the gateway pod logs directly.
