# Goal: the chat call shelf is correct, scales, and drives the LVS mediasoup SFU the way LVS expects

`scripts/dev/validate-chat-call-shelf.sh` is the only judge. Exit 0 means the goal holds. Work the checklist in
order, run the script after every fix, and treat each failing line as the next task. Nothing is "matches" on the
strength of source reading: every row needs evidence captured from the running stack (a screenshot, a WebSocket
frame log, an LVS stats snapshot, a Prometheus number, a spec run).

Shipped surface under audit: realtime-examples `8db17b0a` (ui-components 2.401.0 `d8848c82`) —
`frontend/src/components/hangout/HangoutShelfDock.tsx`, the `'shelf'` chrome in `HangoutOverlay.tsx`, the chat dock
target and `call` side-panel kind in `MessagesPage.tsx`. Plan and status: `CHAT-CALL-SHELF-PLAN.md`. Design truth:
`mockups/02-in-call-dock.png`. It has had **no live check**: platform-api was down when it landed. Assume it is
wrong until the stack proves otherwise.

## Ground truth

- Stack: frontend `http://localhost:15174/social/chat` (`?as=<user>` picks the dev identity), gateway `:18080`,
  platform-api `:13001` (`/health`), Tilt `:11350`. LVS (live-video-streaming) runs as a host Node process from the
  same Tiltfile (`lvs-sfu` local_resource) on `http://localhost:3901`; everything is under `/api/`, and the stats
  routes take `Authorization: Bearer admin` (the dev `ADMIN_TOKEN`; `SfuVerifier` sends it): `/api/health`,
  `/api/health/detailed`, `/api/metrics` (Prometheus text: `lvs_*` and `sfu_*`), `/api/stats` (rooms / participants
  / producers / consumers / webRtcTransports / pipeTransports / workerLoad), `/api/stats/{node,router,transport}`,
  `/api/sessions`, `/api/channels`, `/api/rooms`, `/api/rooms/:roomId`,
  `/api/admin/channels/:arn/participants/:participantId`, `/api/admin/diagnose/:arn`. The `/routers/*` routes in
  `RouterManager.js` are NOT mounted in this mode — do not cite them. The frontend reaches LVS through
  `VITE_VIDEO_ENDPOINT` (default `http://localhost:3901`, `App.tsx` `LVSProvider`).
- LVS metrics to read (`/api/metrics`): `lvs_active_sessions`, `lvs_mediasoup_worker_cpu_pct`,
  `lvs_admission_gate_*`, `lvs_worker_restart_total`, `lvs_recording_dead_producer_total`; transport and
  producer/consumer counts come from `/api/stats`, not from a metric. `lvs_worker_evicted_transports_total` and
  `lvs_auth_query_token_total` are declared in the source but not exported by this build — where a row names them,
  use `/api/stats.transports` deltas and `/api/health/detailed` instead, and say so in the evidence.
- Wire truth: WebSocket frames via the `cdp-ws-events` skill (the gateway declares them in
  `src/observability/gateway-event-declarations.ts`; call frames are `{ type: 'call', action: … }`). Two gateway
  replicas: `tilt args --gateway-replicas=2`, one port-forward per pod, the idiom in
  `scripts/dev/document-calls-two-replica-check.mjs`.
- Browser evidence: Playwright in `e2e/` (`PLAYWRIGHT_BASE_URL`, fake camera flags in `playwright.config.ts:60-75`,
  `e2e/fixtures/fakeCamera.ts`, `userContext.ts`). Existing call and hangout specs in `e2e/tests/calls/` and
  `e2e/tests/hangout/` are the failure surface LVS itself is validated against (`live-video-streaming/CLAUDE.md`) —
  they were written for the floating and panel chromes and must still pass with the shelf.
- Pixel evidence: `scripts/dev/mockup-compare.mjs` and `scripts/dev/visual-audit.mjs` (light + dark, 1640×960 and
  1280×720); compare the bottom band with mockup 02.
- Ledger: `docs/design/document-calls/SHELF-AUDIT-LEDGER.md`, a table
  `| id | Area | Check | Status | Evidence | Commit |`, one row per id below. Status is one of `matches`, `fixed`,
  `gap`, `blocked (why)`, `wontfix (why)`. Evidence is a path under the loop's scratchpad copied into
  `docs/design/document-calls/audit/<id>/…` (downscaled PNGs, frame logs, JSON stats) — the validator checks the
  files exist.

## Why E exists

The shelf is going to the cloud. Locally the SFU is one host process and the gateway one pod, which proves
correctness and nothing about scale. Section E exercises the shapes the manifests already describe (3–8 SFU pods,
mesh pipes, TURN, per-pod public IPs, two gateway and platform replicas) so that "works at scale" is measured, not
hoped.

## Rules

- A fix lands in the repo that owns the defect: a missing or wrong visual → ui-components first (primitive, story,
  test, release, pin); a wrong mapping or lifecycle → realtime-examples frontend; a wrong SFU behaviour →
  live-video-streaming (own Tilt, own commit) or lvs-react; a wrong gateway frame → realtime-examples `src/`.
  ui-components releases: the next free version (2.402.0 at the time of writing — 2.400.0 and 2.401.0 are taken;
  another loop may be cutting versions too, so rebase on origin main and take the next number).
- No hand-rolled HTML or inline styles anywhere the fix touches. No `tsc --noEmit` for the frontend
  (`npm run typecheck`). Solo repos: commit on main, push, record the sha in the ledger row.
- Never judge from source. A row without an evidence file is `gap`.
- One replica of everything is the baseline; C3 is the only two-replica row, and it restores one replica after.

## Checklist (in order)

### A — the shelf is correct (chat surface)

| id | check | passes when |
|---|---|---|
| A1 | DM call, both sides | connor starts a video call from a DM with alice; alice joins from the toast. Within 1 s of `accepted` connor's DM shows `[data-chrome="shelf"]` directly above `chat-panel-composer-slot`; alice's DM shows it after Join. Title is the DM's name, "2 people", the clock runs from the accept. Frame log shows `invite` → `accepted` → `user-status` (there is no `participant-state` frame any more: member state rides the LVS stage socket) and **≤ 6 `status` frames per client per minute** thereafter (0.97.8 echo class). |
| A2 | three people and a room | a 3-person group DM and a `#room` walk-in: tiles = members, "3 people", the joiner's tile appears ≤ 3 s after their `accepted`/join, order = join order with You first. |
| A3 | pop out, come back | ⤢ on the shelf → the floating widget, same `MediaStream` ids on the tiles (`getStats` or `srcObject.id` before/after); navigating to another conversation and back re-docks **once** (no dock/undock flapping: count `data-chrome` transitions ≤ 2). |
| A4 | side pane keeps the shelf | People, Devices, Chat and Effects from the shelf open `?panel=call:<tab>`; the shelf stays docked; the tab in the URL and the pane agree both ways; closing the pane never undocks. A document opened beside the chat also keeps the shelf. |
| A5 | tile states | camera off → initials tile on `--color-video-tile-off` (what mockup 02 shows); muted → mic-off glyph bottom-right; the active speaker ring moves with speech (fake camera + `useActiveSpeaker`); reconnecting → veil + `ReconnectingBanner`. |
| A6 | leave and end | Leave → the shelf is gone, the composer is still there, the conversation gets the ended card, the other side's tile drops ≤ 3 s, `/api/stats.rooms.participants` falls by one per leaver (`lvs_active_sessions` counts LVS sessions, not people — A6 measured 18 → 8 → 0 for three people). The host ending is not offered (no path) — recorded, not a gap. |
| A7 | reload mid-call | F5 in the callee's DM mid-call (the `refresh-mid-call` and `resume-after-refresh` idiom) → resume lands back in the shelf, not the floating widget, with the same people. |
| A8 | pixels | light + dark at 1280×720 and 1640×960 against mockup 02's bottom band via `mockup-compare.mjs`: shelf height, tile size (132×74 / 176×88), control row order (mic ▾, camera ▾, Share, People N, ⚙, ⤢, Leave — no Documents), the composer's top edge touching the shelf. |
| A9 | the document shelf did not regress | `e2e/tests/calls/document-call*.spec.ts` and `DocumentCallComposites.test.tsx` green on 2.401.0; a document call still docks under the editor. |
| A10 | the old chromes did not regress | the full `e2e/tests/calls/` and `e2e/tests/hangout/` suites on the shelf build: every spec that passed before passes now; each failure is a row of its own. |

### A′ — reported by the user on the live stack (2026-09-28 20:15–20:25 EDT), during the audit

| id | check | passes when |
|---|---|---|
| A11 | ringing is not a call | a 1:1 ring from the DM header shows the shelf in a **calling** state — "Calling Frank Davis…" (or the dock's `connecting` meta), no clock, no "1 person" — until the callee accepts; on accept it becomes "2 people · 00:00". Today the caller is `live` alone and the shelf reads "1 person · 00:33". |
| A12 | the control row fits a narrow column | with a chat side pane open (the column ≈ 650 px) every control from mic to Leave is visible and clickable: the row wraps or collapses (labels first, then extras into an overflow) instead of running under the pane; Leave is never clipped. Measured at 1280×720 and 1640×960 with `?panel=` open. |
| A13 | the caller's list knows the call | when hank rings alice from alice's DM header, hank's DM list shows the Alice conversation with the LIVE badge while the call is on, and the ring went to alice and nobody else (frame log). |
| A14 | an SFU outage is not a hang-up | kill or restart the host SFU mid-call (`tilt trigger lvs-sfu --port=11350`, or SIGTERM its pid): both shelves go `reconnecting`, then the "Lost the call" banner with Rejoin; nothing logs "last peer hung up"; after the SFU is back, Rejoin (or automatic re-join) **re-subscribes** — `/api/debug/state` shows one consumer per (subscriber, remote track) again and both tiles move. Today the client republishes but never re-subscribes (rooms report 0 consumers) and the remote tile freezes on its last frame. **With an effect applied** the chain is worse: "call over" tears the media-effects pipeline down (`Graph finished closing`), the rejoin republishes the dead canvas track, and the peer sees a frozen frame with working audio while the producer's `pliCount` climbs (seen live 2026-09-28 20:19–20:21; the 0.97.7 clone contract reached through an SFU outage). Verify with an effect on: after Rejoin the peer's `inbound-rtp framesDecoded` advances and `pliCount` stops growing. |
| A15 | hanging up ends the call even when platform-api cannot | Leave while the SFU is down (platform-api `POST /api/video/sessions/:id/end` answers 503): the DM row's LIVE badge and the conversation's "Call in progress" card clear within 3 s anyway, from the gateway's call state; the platform record is reconciled when the SFU is back. Today the badge stays LIVE after hang-up. |

| A16 | the card tells the truth after a reload | reload mid-call and Reconnect: the conversation's call card stays "Call in progress · Live" (lane B saw "Call ended · 14s" while the call was still live). |
| A17 | you are never rung for your own call | the caller's page never shows an incoming-call toast for the call they started (lane B saw one, once). |

### B — LVS / mediasoup is used correctly

| id | check | passes when |
|---|---|---|
| B1 | one session, N producers, N(N−1) consumers | during A2, `GET :3901/api/stats` (and `/api/admin/diagnose/<arn>` for the lobby's channel) lists one producer per published track per member and one consumer per (member, other member's track); **no duplicate consumers after dock → pop-out → dock** (the chrome swap remounts tiles; the SFU must not see a re-subscribe). |
| B2 | camera off is a pause, not a leak | camera off → the video producer is paused (or closed, whichever `lvs-react` `setCameraEnabled` does) and every peer's consumer of it is paused; no consumer keeps decoding black frames (`inbound-rtp` `framesDecoded` stops); camera on → resumes with a keyframe ≤ 1 s (`camera-toggle-no-flicker` idiom). |
| B3 | leaving closes transports | Leave, pop-out-then-leave, and a hard tab close: the member's transports are gone from `/api/stats.transports` within the rejoin grace; `/api/stats.transports.webRtcTransports` back to its pre-call value (no leaked or force-evicted transports); `no-ghost-tiles` / `ghost-session-eviction` / `leave-eviction` specs green. |
| B4 | screen share fans out | the sharer's tile switches to the screen stream and every peer's tile shows it (`screen-share` spec on the shelf); stopping the share restores the camera; the SFU shows one screen producer, N−1 consumers, then none. |
| B5 | layers fit the tile | shelf tiles are 132×74 / 176×88: each peer's `inbound-rtp` `frameWidth × frameHeight` (via `getStats`) is the lowest simulcast layer the publisher offers, not full resolution; record the bytes/s per consumer. If full-res flows into a 132 px tile, that is a gap (bandwidth scale). |
| B6 | ICE restart lands in the shelf | `ice-restart-mid-call` idiom on the shelf: reconnecting veil, recovery, same tiles, no duplicate consumers afterwards. |
| B7 | effects survive the dock | apply an effect before docking, dock, pop out, re-dock: the effect is still on the published track (0.97.7 clone contract), no black tile. |
| B8 | auth is the participant JWT | LVS calls carry the platform-api participant token (`stageToken`), never a query-string token: no LVS request during A1–A7 carries a token in its query string (CDP `Network.requestWillBeSent` on `:3901`); a 401 from LVS surfaces as the dock's error banner with Rejoin, not a silent black tile. |

### C — it scales

| id | check | passes when |
|---|---|---|
| C1 | 7 people | 7 members (six contexts + You): the tile row honours `CallTileRow`'s overflow contract (`+N` tile or horizontal scroll), the control row does not wrap into the tiles at 1280×720, "7 people" is right. |
| C2 | idle wire cost | 4 people docked and idle for 5 min: WebSocket frames per client per minute (all types) ≤ 10, `status` ≤ 6, no send-admission refusals (`error` frames with a budget reason) — record the numbers. |
| C3 | two gateway replicas | `tilt args --gateway-replicas=2`, caller on pod A, callee on pod B (port-forward per pod): A1 holds on both; roster and `participant-state` reach both; a hard drop of B's socket shows `reconnecting` then `left` on A. Write `scripts/dev/chat-call-two-replica-check.mjs` in the document-calls script's shape (raw sockets, PASS/FAIL per step). Restore one replica after. |
| C4 | render and CPU budget | while docked idle with 4 people: `HangoutShelfDock` renders ≤ 2/s (the clock must not re-render the tiles — React Profiler or a render counter), browser long tasks ≤ 1/min, `lvs_mediasoup_worker_cpu_pct` recorded for 4 and 7 people. |
| C5 | no dock-target leak | switch between 20 conversations while on a call: `dockTargets` in the hangout domain stays ≤ 2 entries and the shelf follows only the call's conversation. |
| C6 | join smoothness | `join-smoothness` and `diag-join-choppiness` idioms on the shelf: first remote frame ≤ 2 s after `accepted`, no frame gaps > 500 ms in the first 10 s. |

### E — it works at cloud scale (what the SFU and gateway ship with, exercised)

What the cloud shape is (from the manifests, not assumed): LVS is a `StatefulSet sfu` of **3 replicas** (`k8s/base/sfu.yaml`) with
an HPA **3 → 8** on the worst of `lvs_admission_gate_utilization` (target 0.70), `lvs_active_sessions` (target 25) and
`lvs_mediasoup_worker_cpu_pct` (target 0.70) (`k8s/base/sfu-hpa.yaml`; needs prometheus-adapter for the two custom metrics);
nodes are joined by **mesh pipes** (`src/mesh/MeshPipeManager.js`) with channel ownership and placement through the
coordinator + Redis (`src/cluster/`, `src/placement/`); on EC2 each pod dual-announces its pod IP and a **per-pod Elastic
IP** (`k8s/overlays/ec2/sfu-per-pod-eip.yaml`) and **coturn** sits behind an NLB (`coturn-loadbalancer-patch.yaml`); the
browser gets TURN from `GET /api/ice-servers` (`src/api/ice-servers.js`), which `useLVSHangout` fetches on mount unless
an explicit `rtcConfig` is passed. The gateway chart runs `replicaCount: 1` for gateway and platform-api
(`k8s/helm/realtime-examples/values.yaml`) with LVS optional (lines ~147–153). LVS's own Tilt (`live-video-streaming/Tiltfile`,
UI :10380) runs the k8s shape locally: `sfu` with 3 replicas + SEED_NODES + TURN in its patch, or 1 replica pinned by
the local overlay — read it before E1. Load tooling in `live-video-streaming/scripts/`: `load-test.sh`, `fanout-bench.js`,
`late-join-harness.js`, `soak-fullstack.sh`, `chaos-pod-kill.js`, `test-mesh-fanout.js`.

| id | check | passes when |
|---|---|---|
| E1 | one lobby, one owner; two lobbies, two nodes | with ≥ 2 SFU pods (LVS Tilt, 3 replicas): every participant of one DM call lands on the channel's owner node (`/api/admin/diagnose/<arn>` on each pod; the coordinator's ownership), a second call is placed by load (`MediaSoupLoadPlacement`) and may land elsewhere, and both calls' shelves show live, advancing video. Record which pod owned what. |
| E2 | a node dies, the call tells the truth | `scripts/chaos-pod-kill.js` (or `kubectl delete pod sfu-<n>`) on the owner of a live call: both shelves go `reconnecting` → "Lost the call" + Rejoin (A14's contract) within 5 s; Rejoin lands on a surviving pod with fresh consumers; the other call, on another pod, is untouched (its `framesDecoded` never stalls). |
| E3 | TURN is real | the browser receives `iceServers` from `/api/ice-servers` (CDP: the request and a non-empty answer; `useLVSHangout` fetches it — prove the fetch, not the code); with UDP blocked in the browser (`--webrtc-ip-handling-policy=disable_non_proxied_udp` or `--force-webrtc-ip-handling-policy`) a call still connects through `relay` candidates (`getStats` `candidate-pair` `remoteCandidateType = relay`) via coturn; without a TURN the failure is a "Couldn't join" banner, not a black tile. |
| E4 | announced addresses fit the cloud | on the EC2 overlay the SFU's candidates carry the per-pod EIP (dual-announce) and ICE-TCP has an announced address (`sfu-env-patch.yaml` notes it is missing — decide and record: set `MEDIASOUP_ANNOUNCED_IP_TCP` to the EIP, or document TCP-fallback as TURN-only); locally, a candidate dump from a real call shows the announced 127.0.0.1 pairs. Config review + one candidate dump. |
| E5 | the gate refuses cleanly and HPA can see it | run the SFU with a low `ADMISSION_GATE_CAPACITY` (read `src/config` for the var): the join over capacity is refused at the API, the shelf shows a clear "The call is full — try again" error with Rejoin (not a black tile, not "peer hung up"), `lvs_admission_gate_rejected_total` increments, and `/api/metrics` exports all three HPA signals with the names the HPA names. |
| E6 | capacity numbers for one node | N concurrent 2-person calls on one SFU node driven by headless contexts or `scripts/load-test.sh` / `fanout-bench.js` (pick what reaches the WHIP/WHEP path the app uses): N = 5, 10, 20 — per call join latency p50/p95 (`accepted` → first remote frame), per-consumer bytes/s, `lvs_mediasoup_worker_cpu_pct`, worker count, and the point where the gate or CPU says stop. Write the numbers down; they are the HPA targets' justification. No cross-talk: a tile never shows another lobby's person. |
| E7 | two of everything on the gateway side | gateway 2 replicas AND platform-api 2 replicas (`tilt args --gateway-replicas=2 --platform-replicas=2`): C3's script passes; `useLiveLobbies` (the arrival list) agrees on both platform replicas; a call started on one gateway pod and ended on the other clears LIVE (A15) on both. Restore 1/1 after. |
| E8 | the cloud values exist | the realtime-examples chart carries the LVS Service URL for the browser (`VITE_VIDEO_ENDPOINT` at build time or a runtime config the shell reads), the platform-api → LVS URL and admin token, the TURN static secret / public URL for coturn, and the ICE port ranges the Service exposes; `k8s/README.md` (or the chart's values comments) says where each comes from. If a value has nowhere to live yet, add it to the chart with a comment; this row is `gap` until a fresh `helm template` renders them. |

### D — it deploys

| id | check | passes when |
|---|---|---|
| D1 | endpoint wiring | the frontend's production build carries `VITE_VIDEO_ENDPOINT` from the chart/Tilt env (not the `localhost:3901` fallback), the SFU's ICE ports are bound and reachable from the browser's network (locally: UDP 40000/40001 and ICE-TCP 40010/40011 from `MEDIASOUP_RTC_PORT` / `MEDIASOUP_RTC_TCP_PORT`, announced `127.0.0.1`), and `/api/health` is the SFU's readiness and liveness probe in its manifest. If the repo's chart ships no frontend, say so in the evidence rather than inventing a value. |
| D2 | docs | `CHAT-CALL-SHELF-PLAN.md` status section names the live-check result and links the ledger; `SPEC.md` §2.2 gains a "conversation shelf" note pointing at `HangoutShelfDock`. |

## Definition of done (what the validator checks)

1. Static: `npm run typecheck` (frontend) clean; `HangoutOverlay.shelf-dock` and `MessagesPage.callShelf` green; the
   ui-components pin in `frontend/package.json` is a sha on `connorhoehnslalom/ui-components` main; no inline
   `style={{` in the shelf files.
2. Stack: frontend, gateway, platform-api and LVS answer; if any is down the script fails on that line and nothing
   below can pass — bring the stack up first, that is the first task.
3. Ledger: every id A1–A10, A11–A17, B1–B8, C1–C6, D1–D2, E1–E8 has a row; no row is `gap`; every `matches` / `fixed` row names an
   evidence path that exists under `docs/design/document-calls/audit/<id>/`; every `fixed` row names a commit that
   exists in the repo it points at.
4. Specs: `e2e/tests/calls/chat-call-shelf*.spec.ts` exist (the audit writes them: at least A1, A3, A4, A6, B1, B3)
   and pass against the running stack; `e2e/tests/calls/` and `e2e/tests/hangout/` have no new failures versus the
   baseline the audit records in the ledger's first row.
5. `scripts/dev/chat-call-two-replica-check.mjs` exists and its last run (saved under `audit/C3/`) is all PASS.

## Backlog (in order)

1. Bring the stack up (gateway, platform-api, frontend, LVS with its own Tilt). Record the baseline: run the existing
   `calls/` and `hangout/` suites once and put the pass/fail list in the ledger as row `A10`.
2. A1–A9 with CDP frame logs and screenshots; fix as you go; write the shelf specs.
3. B1–B8 with LVS stats snapshots and `getStats`; SFU fixes go to live-video-streaming.
4. C1–C6, then C3's two-replica script.
5. E1–E8 (cloud scale) — E1/E2/E5/E6 on LVS's own Tilt with 3 SFU pods; E7 on this Tilt with 2/2 replicas; E3/E4/E8 config + one live proof each.
6. D1–D2. Run the full validator. Update `CHAT-CALL-SHELF-PLAN.md` status.
