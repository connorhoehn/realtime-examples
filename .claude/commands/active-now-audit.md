---
description: One audit pass of the live Active Now feature against the approved prototypes (layout, chat, backend, dc/mq, deployability). Designed for /loop.
argument-hint: "[focus]  e.g. layout, chat, gateway, platform, mq, dc, deploy, or empty to rotate"
---

You are running ONE iteration of a standing audit of the Active Now feature. Each
iteration picks the next unaudited subtlety, checks it against the prototype AND the
real stack, fixes what it can, and records the result. Keep every pass bounded
(~30 minutes of work); the loop will call you again.

## Ground truth

- Targets: `docs/design/active-now/reference/active-now-social-shell-preview.html`
  (run complete) and `active-now-failed-run-preview.html` (run failing), with
  `.jpg` captures beside them. They are minified bundles: serve the folder
  (`python3 -m http.server 15199 --bind 127.0.0.1` from that directory) and open
  `http://127.0.0.1:15199/<file>` in the browser tool. `file://` is refused.
- Spec precedence: `reference/active-now-codex-design-handoff.md` > prototypes.
  Plan: `docs/design/active-now-vertical-plan.md`. Checkpoint:
  `docs/design/active-now/README.md`.
- Live app: `http://localhost:15174/social/chat/c/general?as=frank`. Gateway
  :18080, platform-api :13001 (`/health`), message-queue :13910, DDB local
  :18000, Redis :16379, Tilt :11350. Seeds: `scripts/seed-active-work.mjs`
  (`--variant failed` for Target B). Reinspect listeners before assuming a
  service is absent.
- Ledger: `docs/design/active-now/AUDIT-LEDGER.md`. Create it on the first pass
  with a table `| # | Area | Subtlety | Status | Evidence | Commit |`. Every pass
  appends or updates rows. Status is one of `matches`, `fixed`, `gap`, `blocked`,
  `wontfix (reason)`.

## Procedure for this pass

1. Read the ledger. Pick the next row whose status is `gap`, or the next item
   from the checklist below that has no row yet. If `$ARGUMENTS` names an area,
   restrict to that area. Announce the item in one line.
2. Reproduce on BOTH sides: screenshot the prototype and the live app at the same
   viewport (1440×900 and one narrow split, ~1180×800), and for backend items
   capture the actual frames/rows (WebSocket frames via the `cdp-ws-events`
   skill, HTTP via curl, DDB via the local endpoint, MQ via its admin/status
   endpoint). Never judge from source alone.
3. Fix if the fix is bounded (< ~150 lines across repos) and lands in the owning
   repo: shared UI → `ui-components` (commit `dist/`, minor bump, re-pin by full
   SHA, verify bytes, `tilt --port=11350 trigger frontend-dev`); contracts/hooks
   → `realtime-modules`; projection/ACL/history → `platform-api`; gateway
   frames/hooks/outbox → this repo `src/`; host glue → `frontend/`. Otherwise
   record `gap` with the exact file:line and the owner.
   Delegate bounded fixes to an Opus or Sonnet subagent when it touches one repo
   and you can state the acceptance test precisely; keep integration and pins
   yourself.
4. Verify: focused tests + `npm run typecheck` (`tsc -b`, never bare
   `tsc --noEmit`) in every repo touched, then the live screenshot/frame again.
5. Commit (small, self-describing, `Co-Authored-By: Claude Fable 5.1
   <noreply@anthropic.com>`), push, update the ledger row with evidence paths,
   commit the ledger. Do not send chat messages as any seeded user.
6. Report in ≤120 words: item, verdict, commit(s), next item.

## Checklist of subtleties (rotate through; do not skip the boring ones)

**Layout / graph pane**
- Header: title "<Person>'s activity", subtitle "Working now · Sharing with you"
  (presence, sharing and freshness are three different signals — never derive
  one from another); expand / pop-out / close all navigate correctly and return
  to the originating conversation.
- Time strip: range label, prev/next interval, "Following now" chip, 15/30/60/day
  presets, hour ticks in the person's timezone (DST days), event dots, one-minute
  handles; follow-now ticks without refitting the canvas.
- Effort frames: title, subtitle ("v3 generating · v2 available"), Sources fold,
  Focus; efforts come from real provenance anchors only.
- Nodes: ~200px, kind icon, status dot vs freshness vs presence, muted
  earlier/input vs blue current, tools row, "Ready" badge, excerpt, footer line,
  deck thumbnail, revision tabs (v2 stays selected while v3 generates), feedback
  badge count only counts messages visible to this viewer.
- Edges: dashed animated only for fresh leased operations; "generating" /
  "failed" pill labels; provenance edges solid; reduced-motion respected; long
  skip-level edges do not cross nodes.
- Inspector overlays the canvas in split mode; beside it in full mode. Narrow
  panes 500–700px. Zoom, Fit graph, legend, footer count, Earlier work.
- Failed variant: red agent node, "failed" label, "v3 failed · v2 available",
  tabs v1/v2 only, no pending tab.
- Empty / loading / partial / error / unauthorized / sharing-paused / expired
  states all render with honest copy, no fixture data.

**Chat side**
- Active Now click → explicit peer DM + that person's graph; work-card click
  keeps the current conversation.
- Suggestion card: Suggested vs Failed ("Generation failed · inspect run",
  Open run / Open document); Accept/Reject never send silently.
- Reference chip "Sprint review · v2 · Slide 4" carries revision + anchor and
  survives navigation, remount and reload; drafts, files, reply target and scroll
  per conversation; slash-command send outcome bound to its conversation.
- Feedback from the inspector lands in the right conversation with an exact
  anchor and does not auto-send.

**Gateway (this repo, `src/work-graph`)**
- Subscribe frame v1 unchanged; v2 opt-in validated; stream payload validated
  with `validationV2` before send; cursor claims bind day/timezone/authorization
  digest; gap → reset, never silent.
- Lease expiry removes operations on the 1s revalidate loop; reconnect fencing;
  stale state labelled honestly.
- Source hooks: document revision → run/artifact lineage, conversation reference
  → discussed edge with anchor, pipeline run start/complete/failed → run node +
  produced edge; all idempotent; outbox drain bounded and resumable; forged
  client metadata never becomes an edge.
- Capability sessions (observe-terminal, view-run) validate v2 references;
  no v2 reference *writing* until receivers exist.

**platform-api**
- Efforts anchored on project/task/meeting via source edges; existence-only /
  locked entities carry no details, titles, tools, counts or revisions.
- Authorization revision digest invalidates open subscriptions on source-only
  revoke (prove with two accounts), without resnapshot storms on ordinary
  heartbeats.
- as-of queries return honest `temporal.mode`; local-day bounds via IANA;
  bounded event buckets; snapshot size limits enforced.
- Artifact revisions immutable; pending attempt separate; preview handles opaque
  (no storage keys, no bearer tokens).

**distributed-core (dc) seams**
- Every new gateway/platform path is wrapped with `withSpan` and uses the
  library's ownership/lease/outbox primitives rather than local copies; if a
  primitive is missing, file it against `distributed-core`, do not fork it.
- Multi-node: subscription state survives node departure
  (`handleCrossNodeDeparted`), leases are node-agnostic, revalidation does not
  fan out N× across nodes.
- Pins: SHA pins only (`npm-tag-resolution-bug`), verify after install.

**message queue (mq) seams**
- Work-graph source events and run-lifecycle events travel over the message
  queue publisher/consumer pair per `.agent/MQ_ROLLOUT_PLAN.md` phases (platform
  activity consumer, gateway subscriber, pipeline-worker publisher, gateway
  publisher), not a bespoke HTTP fan-out; consumer offsets preserved across
  restart; poison events go to the dead-letter path with the event id logged.
- Back-pressure: outbox drain and MQ publish are bounded per tick; no unbounded
  `Promise.all`; duplicate delivery is idempotent at the projection.
- Metrics: publish/consume latency, lag and DLQ counts exposed via the existing
  observability seam.

**Deployability / optimisation**
- Feature flag default off; flag name documented; enabling requires no schema
  migration for v1 readers; v2 writer enablement is a separate flag.
- Env/config: every new URL, secret, table prefix and interval has an env var,
  a Tiltfile entry, a docker-compose entry and a Kubernetes manifest entry;
  `DDB_TABLE_PREFIX` honoured everywhere new tables/keys are touched.
- Migration/backfill/rollback rehearsed locally; DDB access patterns recorded
  in `.agent/DDB_PATTERNS.md`; no scans on hot paths; bundle size delta of the
  frontend chunk noted (renderer lazy-loaded behind the panel).
- Health: gateway/platform `/health` include the work-graph subsystem; a
  dashboard or log line shows subscription count, replay failures, lease
  expiries.
- Two-account acceptance (owner + viewer) recorded with screenshots in
  `docs/design/active-now/evidence/`.

When every checklist item has a `matches` or `fixed` row and no `gap` rows
remain, say so explicitly and stop making changes; keep recording `matches`
only if something regressed.
