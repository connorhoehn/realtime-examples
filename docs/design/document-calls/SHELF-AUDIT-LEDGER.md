# Chat call shelf — audit ledger

Judge: `scripts/dev/validate-chat-call-shelf.sh`. Goal: `CHAT-CALL-SHELF-AUDIT-GOAL.md`. Status ∈ matches | fixed | gap | blocked (why) | wontfix (why).
Evidence lives under `docs/design/document-calls/audit/<id>/`.

| id | Area | Check | Status | Evidence | Commit |
|---|---|---|---|---|---|
| A1 | A | DM call, both sides: shelf above the composer ≤ 1 s after accepted; title, 2 people, clock; ≤ 6 status frames/min — live: shelf 218 ms after `accepted`, slot flush on the composer (y 1034 = 1034) both sides, DM name, "2 people", clock 00:03 → 01:04; frames `invite` → `accepted` → `user-status` (the `participant-state` broadcast was retired for LVS stage-WS member state), 0 `call.status` in 60 s docked (22 frames/client/min, all ping/presence/crdt) | matches | docs/design/document-calls/audit/A1/a1-summary.json | — |
| A2 | A | Three people and a room: tiles = members, join order, joiner ≤ 3 s — live group DM and a `#room` walk-in (header call button): 3 tiles, "3 people", You first then join order on every client, joiner's tile 0.41–0.55 s after `accepted`/join; each client's clock runs from its own join | matches | docs/design/document-calls/audit/A2/groupdm-log.json | — |
| A3 | A | Pop out, come back: same MediaStream ids; re-docks once, no flapping — pop-out keeps both stream ids; conversation → room → back is shelf → floating → shelf (2 transitions, stable 15 s). Fixed: leaving via the rail's Activity/Mentions never re-docked (and a docked call sat in the hidden chat panel) | fixed | docs/design/document-calls/audit/A3/a3-log.json | realtime-examples 5e2e4565 |
| A4 | A | Side pane keeps the shelf: ?panel=call:<tab> both ways; document beside chat keeps it — People, ⚙, Chat, Effects open `call:<tab>`, pane tab ↔ URL both ways (Back/Forward), close keeps the shelf, a document beside the chat keeps it. Fixed: on the Documents/Files view the call docked into the hidden chat panel (no call controls at all); it now floats there and re-docks on Chat | fixed | docs/design/document-calls/audit/A4/a4-log.json | realtime-examples 5e2e4565 |
| A5 | A | Tile states: camera off initials, muted glyph, active-speaker ring, reconnecting veil — ring follows the speaker (carol → bob), mic-off glyph bottom-right, camera off = initials on the grey `--color-video-tile-off` tile exactly as mockup 02's Bob (the goal's `--color-video-tile` wording is off by the token), forced ICE failure shows `call-dock-reconnecting` + tile veils in 13 ms and recovers in the shelf | matches | docs/design/document-calls/audit/A5/a5-log.json | — |
| A6 | A | Leave: shelf gone, composer stays, ended card, peer tile drops ≤ 3 s, lvs_active_sessions −1 — shelf and overlay gone, composer stays, peer tile drops in 1.2 s, no End-for-everyone (no path, recorded). SFU participants 3 → 2 → 0; `lvs_active_sessions` counts transports-ish (18 → 8 → 0), not people; `/api/stats` webRtcTransports 6 idle → 18 → 13 → 6. Fixed: a group call's card stayed "Live · Join" after everyone left (callee callId) | fixed | docs/design/document-calls/audit/A6/a6-log.json | realtime-examples 5e2e4565 |
| A7 | A | Reload mid-call resumes into the shelf with the same people — callee F5: resume dialog names the peer, Reconnect lands in the shelf (in the dock slot) with the same 2 people; the caller never left the shelf; the resumed clock restarts from the resume | matches | docs/design/document-calls/audit/A7/a7-log.json | — |
| A8 | A | Pixels vs mockup 02 bottom band, light + dark, 1280×720 and 1640×960 — tiles 132×74 (1280) / 176×88 (1640), order mic ▾ camera ▾ Share People N · extras · ⚙ ⤢ Leave, no Documents, dock bottom = composer top. Fixed: at 1280×720 the controls covered the name and clock, and two gears showed; now the header wraps and extras drop People/Devices | fixed | docs/design/document-calls/audit/A8/after-measure.json | ui-components 097b5655 (2.403.2); realtime-examples 5e2e4565 |
| A9 | A | Document shelf did not regress (document-call specs + DocumentCallComposites) — DocumentCallComposites + DocumentHeaderCall 41/41 on 2.401.0; document-call specs on the fixed build 44 passed, 4 skipped (two-replica ring), incl. the dock under the editor in all four theme × viewport projects | matches | docs/design/document-calls/audit/A9/a9-document-call-specs.txt | — |
| A10 | A | Baseline: full calls/ and hangout/ suites on the shelf build; no new failures — 106 tests: 54 passed, 45 failed, 7 skipped; all 45 stop at an entry point that no longer exists before any call chrome renders (33 "Start hangout" header button, removed 15cf3dd8; 6 presence-call-<id>; 3 "Call <name>"; 2 /hangout room sidebar; 1 "In a call" badge) — none attributable to the shelf; list per spec in the evidence | matches | docs/design/document-calls/audit/A10/a10-baseline.txt | — |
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
