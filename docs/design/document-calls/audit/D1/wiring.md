# D1 — endpoint wiring (captured 2026-09-28, one replica, idle stack)

**Frontend → SFU.** No `VITE_VIDEO_ENDPOINT` is set anywhere in realtime-examples (Tiltfile, k8s/helm, frontend env);
`App.tsx`'s `LVSProvider` therefore uses its `http://localhost:3901` fallback. That is the documented dev path
(Tiltfile "Browser → SFU: http://localhost:3901 (direct, no port-fwd)"; the SFU is the `lvs-sfu` host process, and
platform-api reaches it at `http://host.docker.internal:3901`). The repo's helm chart (`k8s/helm`) deploys the gateway
and platform-api only — there is no production frontend deployment here, so the goal's "from the chart" clause has no
target in this repo. Verdict: dev wiring correct by design; nothing to set.

**ICE.** The host SFU (`node src/server.js`, pid at capture 26339) runs 2 mediasoup workers with
`MEDIASOUP_RTC_PORT=40000`, `MEDIASOUP_RTC_TCP_PORT=40010`, announced IP `127.0.0.1` (UDP and TCP). Bound at capture
(lsof on the worker processes): UDP `*:40000`, `*:40001`; TCP `*:40010`, `*:40011` LISTEN. The goal's first draft
said "ICE-TCP :40001"; locally 40001 is the second worker's UDP port and ICE-TCP is 40010/40011 — corrected in the
goal. Reachable from a browser on this host (loopback announced IP), which is all a dev stack needs; a remote browser
would need the announced IP changed, as `k8s/base/sfu.yaml` does through `MEDIASOUP_ANNOUNCED_IP`.

**Probes.** `live-video-streaming/k8s/base/sfu.yaml` uses `GET /api/health` for both `readinessProbe` (line 201) and
`livenessProbe` (line 211); Prometheus scrapes `/api/metrics` (`k8s/base/prometheus.yaml:85`). Locally
`/api/health` → `{"status":"ok"}` (200); `/api/health/detailed` needs the admin token — captured in
`health-detailed.json`. Idle `/api/stats` in `stats-idle.json` (the 6 idle WebRTC transports are lane B's B3 input).
