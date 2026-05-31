# websocket-gateway — agent context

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

- **`distributed-core`** — `github:connorhoehn/distributed-core#93e891f9d21a5ae3`
  (SHA pin; DC repo is at v0.40.0 — bump candidate). Sibling checkout
  at `../distributed-core` for source inspection only — not used as a
  file pin. Prefer SHA pins over tag-pins (see memory:
  npm-tag-resolution-bug + feedback_avoid_tag_pins_when_tag_not_cut).
- **`@connorhoehn/realtime-modules`** —
  `github:connorhoehn/realtime-modules#realtime-modules-v0.11.1`.
- **`@connorhoehn/service-runtime`** —
  `github:connorhoehn/service-runtime#v0.2.4`.
- **`@connorhoehn/event-catalog`** —
  `github:connorhoehnslalom/event-catalog#v0.3.48`.
- **`@connorhoehn/ui-components`** — consumed by `frontend/`; see
  frontend/package.json for the pin.
- **`agent-hub`** — for hub registration when running as an agent.

## Hub coordination

Registered with `agent-hub` as the agent named `websocket-gateway`
(role `app`). agent-hub MCP is back online as of 2026-05-30 after a
2026-05-18 outage. Use `mcp__agent-hub__*` tools for cross-repo
coordination + task tracking.

## Memory loaded on startup

`~/.claude/projects/-Users-dev-Projects-websocket-gateway/memory/MEMORY.md`
indexes persistent context — read the global rules and any
`feedback_*` entries before making style/process decisions.
