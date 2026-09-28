# Chat call shelf — audit ledger

Judge: `scripts/dev/validate-chat-call-shelf.sh`. Goal: `CHAT-CALL-SHELF-AUDIT-GOAL.md`. Status ∈ matches | fixed | gap | blocked (why) | wontfix (why).
Evidence lives under `docs/design/document-calls/audit/<id>/`.

| id | Area | Check | Status | Evidence | Commit |
|---|---|---|---|---|---|
| A1 | A | DM call, both sides: shelf above the composer ≤ 1 s after accepted; title, 2 people, clock; ≤ 6 status frames/min | gap | — | — |
| A2 | A | Three people and a room: tiles = members, join order, joiner ≤ 3 s | gap | — | — |
| A3 | A | Pop out, come back: same MediaStream ids; re-docks once, no flapping | gap | — | — |
| A4 | A | Side pane keeps the shelf: ?panel=call:<tab> both ways; document beside chat keeps it | gap | — | — |
| A5 | A | Tile states: camera off initials, muted glyph, active-speaker ring, reconnecting veil | gap | — | — |
| A6 | A | Leave: shelf gone, composer stays, ended card, peer tile drops ≤ 3 s, lvs_active_sessions −1 | gap | — | — |
| A7 | A | Reload mid-call resumes into the shelf with the same people | gap | — | — |
| A8 | A | Pixels vs mockup 02 bottom band, light + dark, 1280×720 and 1640×960 | gap | — | — |
| A9 | A | Document shelf did not regress (document-call specs + DocumentCallComposites) | gap | — | — |
| A10 | A | Baseline: full calls/ and hangout/ suites on the shelf build; no new failures | gap | — | — |
| B1 | B | One session, N producers, N(N−1) consumers; no duplicates after dock → pop-out → dock | gap | — | — |
| B2 | B | Camera off pauses producer + consumers; no black-frame decoding; resume with keyframe ≤ 1 s | gap | — | — |
| B3 | B | Leave / pop-out-then-leave / hard tab close close transports within grace; no evictions | gap | — | — |
| B4 | B | Screen share fans out to every tile; stop restores camera; SFU producer/consumer counts | gap | — | — |
| B5 | B | Consumers receive the lowest simulcast layer for 132×74 / 176×88 tiles; bytes/s recorded | gap | — | — |
| B6 | B | ICE restart lands back in the shelf; no duplicate consumers | gap | — | — |
| B7 | B | Effects survive dock → pop out → re-dock; no black tile | gap | — | — |
| B8 | B | Auth is the participant JWT: lvs_auth_query_token_total flat; LVS 401 → error banner + Rejoin | gap | — | — |
| C1 | C | 7 people: tile overflow contract, control row intact at 1280×720 | gap | — | — |
| C2 | C | Idle wire cost, 4 people, 5 min: ≤ 10 frames/client/min, status ≤ 6, no admission refusals | gap | — | — |
| C3 | C | Two gateway replicas: A1 holds across pods; chat-call-two-replica-check.mjs all PASS | gap | — | — |
| C4 | C | Render and CPU budget: HangoutShelfDock ≤ 2 renders/s idle; long tasks ≤ 1/min; worker CPU recorded | gap | — | — |
| C5 | C | No dock-target leak across 20 conversation switches | gap | — | — |
| C6 | C | Join smoothness: first remote frame ≤ 2 s; no gaps > 500 ms in the first 10 s | gap | — | — |
| D1 | D | VITE_VIDEO_ENDPOINT from chart/Tilt, ICE-TCP :40001 reachable, LVS /health as readiness | matches | docs/design/document-calls/audit/D1/wiring.md | — |
| D2 | D | Plan status names the live-check result; SPEC §2.2 conversation-shelf note | gap | — | — |

## Pre-audit observations (2026-09-28, before lane A)

- LVS `/api/stats` with no rooms, no participants, no producers and no consumers still reports
  `transports.webRtcTransports: 6`. Six WebRTC transports are open with nothing behind them — either a leak from
  earlier calls (B3's class) or pre-allocated. Lane B must explain them before B3 can be `matches`.
- `/api/health` on :3901 answers 200; every `/routers/*` route named in the first draft of the goal is 404 in this
  mode. Goal and validator corrected in the same commit as this note.
- `/api/health/detailed` (admin) on the idle host SFU reports `cpu: 100` with 0 connections, 0 producers and 0
  consumers (`audit/D1/health-detailed.json`). Either the field is not a percentage or the idle process is spinning;
  lane C's C4 must read `lvs_mediasoup_worker_cpu_pct` from `/api/metrics` and `ps` before trusting it.
