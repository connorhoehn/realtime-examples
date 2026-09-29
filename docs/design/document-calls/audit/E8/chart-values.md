# E8 — do the cloud values exist? (2026-09-28)

`helm template rt k8s/helm/realtime-examples` renders exactly one video-related value (`helm-template-video-lines.txt`):

    VIDEO_API_URL: "http://sfu.live-streaming.svc.cluster.local:3001"

on the platform-api ConfigMap (`templates/configmap-platform-api.yaml` ranges over `platformApi.env`).

## Missing or out-of-band
- **`VIDEO_ADMIN_TOKEN`** (platform-api → SFU admin calls: channel create, participant-token mint). Not in
  `values.yaml`; the Tiltfile passes it with `--set platformApi.env.VIDEO_ADMIN_TOKEN=admin` (Tiltfile:695). A cloud
  install that runs `helm install` without that flag gets 401s from the SFU. Belongs in the chart as a Secret-backed
  env (`platformApi.secretEnv` or an `existingSecret` ref), never a plain value.
- **The browser's SFU URL.** `App.tsx` reads `VITE_VIDEO_ENDPOINT` at build time (default `http://localhost:3901`).
  This chart ships no frontend, so there is nowhere for it; the LVS EC2 overlay sets `LVS_BROWSER_URL=https://sfu-dev.…`
  for the URLs the SFU hands back, but the app's `LVSProvider baseUrl` still has to be built with the public SFU URL.
  Record where the frontend is built for the cloud and which value it gets; until then this is a documented manual step.
- **TURN.** `TURN_PUBLIC_URL` / static secret live in the LVS chart (a Secret supplied out-of-band, per
  `sfu-env-patch.yaml`); coturn is an NLB Service on the EC2 overlay. Nothing in this chart needs them — the browser
  fetches `/api/ice-servers` from the SFU — but the runbook must say the Secret is required.
- **ICE ports.** Not a Service concern in this chart; on EC2 they ride the per-pod EIP (see E4, which finds that path
  broken as written). Nothing to add here beyond a pointer.

## Verdict
`gap`: add `VIDEO_ADMIN_TOKEN` (secret-backed) to the chart with comments, and a `k8s/README.md` section listing the
four cloud inputs and where each comes from. Deferred until the fix lane finishes, because Tilt re-applies this chart
on a values change and would restart platform-api under a live check.
