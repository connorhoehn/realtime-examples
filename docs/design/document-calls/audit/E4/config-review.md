# E4 — announced addresses on the cloud overlay (config half, 2026-09-28; live candidate dump pending)

Sources read: `live-video-streaming/k8s/base/sfu.yaml`, `k8s/overlays/ec2/{sfu-env-patch,sfu-per-pod-eip,coturn-loadbalancer-patch}.yaml`,
`src/app.js:258-306` (WorkerPool listen infos), `src/api/debug/ice-config.js`; local dump in `ice-config-local.json`.

## What the base manifest does
- Announces the **pod IP** for UDP (`MEDIASOUP_ANNOUNCED_IP` ← `status.podIP`), `ENABLE_UDP=true`, `MEDIASOUP_RTC_PORT=40000`,
  `MEDIASOUP_RTC_TCP_PORT=40001`, per-pod port shift (`ordinal*10`) unless `MEDIASOUP_RTC_TCP_PORT_PER_POD=false`.
  Container declares 40000 and 40001 as `containerPort`s; the `sfu` Service is headless and exposes **only 3001**.
- `MEDIASOUP_ANNOUNCED_IP_TCP` defaults to the UDP announce IP (`app.js:278`).

## What the EC2 overlay adds — and three gaps
1. **Dual-announce never engages.** `sfu-per-pod-eip.yaml` exports `MEDIASOUP_EXTERNAL_ANNOUNCED_IP=<EIP>` in the entrypoint,
   but `app.js:300-306` requires **all three** of `MEDIASOUP_EXTERNAL_ANNOUNCED_IP`, `MEDIASOUP_EXTERNAL_UDP_PORT`,
   `MEDIASOUP_EXTERNAL_TCP_PORT` ("any missing → single-IP behavior"). Neither port var is set anywhere in `k8s/`.
   Result on EC2: the SFU announces the **pod IP only**; a browser outside the VPC gets no routable candidate and can
   connect only through TURN (E3). This is the gap to fix first: set the two port vars in the overlay (e.g. 40100/40101,
   shifted per pod like the base ports) and prove with `/api/debug/ice-config` on a pod that each worker lists both
   pairs.
2. **The EIP is bound to the instance, not the pod.** The init container runs `aws ec2 associate-address --allocation-id
   … --instance-id …` (no `--private-ip-address`), so the EIP NATs to the node's **primary** private IP. The SFU pod is not
   `hostNetwork` and declares no `hostPort`, so packets to `<EIP>:40100` arrive at the node and nothing forwards them
   to the pod's IP. With the AWS VPC CNI a pod IP is a secondary private IP on a node ENI, so the association can target
   it: `--private-ip-address $POD_IP` (the init container has `status.podIP` available), or run the SFU with
   `hostNetwork: true` / `hostPort`s for the RTC range. Decide one; the anti-affinity (one SFU per node) already assumes
   the per-node model.
3. **No TCP announce on EC2.** `sfu-env-patch.yaml` says so itself. `ice-config.js:169` warns when the UDP announce is a
   private-subnet address and `MEDIASOUP_ANNOUNCED_IP_TCP` is unset — exactly the EC2 shape. Either set it to the EIP
   (with fix 1, the external TCP pair covers it) or document TCP fallback as TURN-only.

## Local (this stack) — matches the dev intent
`ice-config-local.json`: 2 workers, UDP 40000/40001 and TCP 40010/40011, all announced `127.0.0.1`; the only warnings
are the expected "kubectl port-forward does not relay UDP" (irrelevant here — the SFU is a host process, the browser
reaches loopback UDP directly). Live candidate dump from a real call: still to capture (pending the fix lane).

## Verdict for the row
`gap` until (1) is fixed in the overlay and a pod's `/api/debug/ice-config` shows both candidate pairs, (2) is decided
and applied, (3) is decided. These are cloud-only; nothing here blocks the local audit.
