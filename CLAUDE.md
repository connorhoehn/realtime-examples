# realtime-examples — agent context

WebSocket gateway service. Local-dev via Tilt; consumes shared
backing services (DDB-local + Redis) from
`agent-hub/services/docker-compose.yml`.

**Read `.agent/CONSTITUTION.md` first** — agent's north star and
backlog priorities.

## Current state pointers (2026-05-30)

- **Platform milestones:** `.agent/VISION-2026-05-22.md` (M1-M9 plan).
  M1 complete; M2 ~80% per the doc, though the multi-node sprint has
  shifted focus — vision doc is stale on that front.
- **Multi-node sprint:** `.agent/MULTI-NODE-BURNDOWN-2026-05-28.md`.
  As of 2026-05-30, all 5 original top-5 items SHIPPED: #8/#14/#15/#17
  earlier, #1 `handleCrossNodeDeparted` rewrite confirmed via 4561dc9
  + regression tests in commit 7e91b22. Burndown counts need
  refreshing (hub#970 open for that doc work).
- **Live UI audit:** `.agent/LIVE-AUDIT-FINDINGS-2026-05-29.md`.
  Playwright-driven. Gateway-side surface **functionally closed** as
  of 2026-05-30: A1/A2/A3/A4/A5/A6/A7/A8/B1/B2 all shipped (see the
  "Shipped after the doc" table for commit SHAs). Remaining open
  items are cross-repo (platform-api C1, C2) or build-hardening
  notes (D1, D2 — operator-gated CI / runbook work).
- **Hub backlog:** agent-hub task IDs 963–1171 cover the multi-node
  sprint, audit closure, and recent self-driven test-coverage +
  ui-components migration work. hub#1074/#1076 remain blocked
  pending operator scope decision.

## Workflow conventions

- **Typechecking the frontend: `npm run typecheck` (or `tsc -b`), NEVER
  `tsc --noEmit`.** `frontend/tsconfig.json` is a solution-style config
  (`{"files": [], "references": [...]}`), so a bare `tsc --noEmit` builds
  an EMPTY program and exits 0 having checked nothing. It looks like a
  passing typecheck. Verified with `--listFiles`: zero files. This hid a
  real bug in the pipelines editor for weeks — `describeTrigger` matched
  on trigger types that do not exist — because every check "passed".

- **Solo project, no PRs.** Stage, commit, push to `main` directly.
- **No destructive ops without explicit ask.**
- **Frontend rule (load-bearing, global):** All gateway frontend pages
  MUST use `@connorhoehn/ui-components` shells/composites and
  `@connorhoehn/realtime-modules/client` hooks. Hand-rolled HTML/CSS
  and inline `style={{...}}` BANNED. If a primitive is missing, ship
  it in `ui-components` first, then use it. See global
  `~/.claude/CLAUDE.md` for full enforcement rules.

## Local-dev

- **Tilt auto-detects shared-services mode.** When the shared
  `agent-hub-dynamodb-local` + `agent-hub-redis-local` containers are
  running, Tilt skips spinning up its own and uses them.
- **`DDB_TABLE_PREFIX`** env var when running against shared DDB so
  table names don't collide with other consumers.

## Dependencies (pinned)

- **`distributed-core`** — `#edcf6912…` = **v0.41.0**, the convergence
  release all consumers pin (2026-08-16 sweep). Sibling checkout at
  `../distributed-core` for source inspection only — not used as a
  file pin. Prefer SHA pins over tag-pins (see memory:
  npm-tag-resolution-bug + feedback_avoid_tag_pins_when_tag_not_cut).
- **`@connorhoehn/realtime-modules`** — `#e4cb8ebe…` = **0.15.2**.
- **`@connorhoehn/service-runtime`** — `#b6d8579d…` = **v0.3.3**
  (root export unchanged from 0.2.x; ./express + ./raw-http subpaths
  additive. Never pin v0.2.4 — its tag ships a broken
  `file:../distributed-core` dep that crashes npm arborist).
- **`@connorhoehn/event-catalog`** — `#474ed44e…` = **0.3.59**
  (EC repo has a v0.4.0 line — AdmissionHttpServer server rework —
  not yet adopted by consumers).
- **`@connorhoehn/ui-components`** — consumed by `frontend/`; see
  frontend/package.json for the pin.
- **`agent-hub`** — for hub registration when running as an agent.

## agent-hub retired (2026-08-16)

This repo was previously coordinated through `agent-hub`. That system was
retired on 2026-08-16: the server is gone, the MCP registration removed, and
`~/.agent-hub` (task database, handoffs, blockers) deleted. Do not look for
hub tasks, do not attempt to register/heartbeat, and do not call
`mcp__agent-hub__*` tools — they no longer exist. `hub#<id>` references in
docs and commit history are historical breadcrumbs, not live tickets.
Current state and open work live in this repo (constitution/roadmap/CHANGELOG).
## Memory loaded on startup

`~/.claude/projects/-Users-dev-Projects-realtime-examples/memory/MEMORY.md`
indexes persistent context — read the global rules and any
`feedback_*` entries before making style/process decisions.
