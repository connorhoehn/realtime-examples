# realtime-examples — agent context

**CDK constructs** (`ApplicationTables`, `DocumentWorkspaceServices`, `RedisService`, `MessageQueueTask`) are published as the dependency-free package `@connorhoehn/realtime-examples-cdk` from `cdk/` (see `cdk/README.md`). Rebuild with `npm --prefix cdk run build` and commit `cdk/dist` after touching `lib/*.ts` or `infra/dynamodb-schemas.json`.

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
- **Active Now (2026-09-21):** `docs/design/active-now/README.md` top
  section. Both Codex prototypes render in the real app; pins move
  fast (frontend/package.json is the truth — ui-components 2.343.0+,
  realtime-modules 0.77.0 on 2026-09-22); seed with
  `node scripts/seed-active-now-scenario.mjs [--variant failed] [--decks [--force]]`;
  audit with `/loop 30m /active-now-audit`.
- **Agent loops from chat (2026-09-21 evening):** `docs/design/agent-loops/README.md`
  + `BRIEF.md` (shared contract, §1–10). `/agent <instruction> [200k]` in the
  composer → planner → generated pipeline → agentcore devbox loop → `ChatLabShell`
  in the chat column (`?lab=<runId>`). Smoke: `scratchpad`-style curl flow in the
  README; only while no agent edits `platform-api/src` (live_update restarts the pod).
- **NFRs (2026-09-22):** `docs/design/nfr/active-now-and-decks.md` — measured
  gaps (live-stream cost, preview auth per image, revision row growth, multi-replica
  state) and the ranked backlog for the hourly NFR loop.
- **Visual audit (2026-09-23):** `node scripts/dev/visual-audit.mjs --out <scratchpad>`
  (`/visual-audit`) screenshots + measures the documents/chat surfaces in
  light/dark at 1640×960 and 1280×720 and writes a contact sheet + PASS/FAIL
  report; read the sheet, do not trust prose. Section "Visual audit" in
  `docs/design/documents-editor-handoff/REVIEW.md`.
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
- **2 replicas / relay off under Tilt (NFR #177):** `tilt args --port=11350 -- --gateway-replicas=2 --pipeline-relay=off`
  (also `--platform-replicas=N`); a rebuild keeps it. Back to defaults
  (1 replica, relay on): `tilt args --port=11350 --clear` (a bare `--` opens an editor). Affects every agent —
  note the flip in the NFR doc and restore promptly. Never `kubectl scale`.
- **`DDB_TABLE_PREFIX`** env var when running against shared DDB so
  table names don't collide with other consumers.

## Dependencies (pinned)

- **`distributed-core`** — `#52d1bb77…` = **v0.45.5** (root package.json;
  checked 2026-10-14; sibling checkouts are ahead). Sibling checkout at
  `../distributed-core` for source inspection only — not used as a
  file pin. Prefer SHA pins over tag-pins (see memory:
  npm-tag-resolution-bug + feedback_avoid_tag_pins_when_tag_not_cut).
- **`@connorhoehn/realtime-modules`** — `#085580ab…` = **0.99.3** (root and frontend; checked 2026-10-14).
- **`@connorhoehn/service-runtime`** — `#7a0e3387…` = **v0.4.0**
  (root export unchanged from 0.2.x; ./express + ./raw-http subpaths
  additive. Never pin v0.2.4 — its tag ships a broken
  `file:../distributed-core` dep that crashes npm arborist).
- **`@connorhoehn/event-catalog`** — `#5911f95e…` = **0.8.4** (the `connorhoehnslalom/event-catalog` fork)
- **`@connorhoehn/ui-components`** — consumed by `frontend/`; see
  frontend/package.json for the pin.

  **Shipping a change to it takes four steps, and skipping any one of
  them leaves the app running the old code with no error anywhere.**
  This has cost real debugging time twice; the symptom is always "my fix
  works in the library's tests and does nothing in the browser".

  1. **Commit `dist/`, not just `src/`.** `dist/` is checked in (240
     files) and the `prepare` script is `test -f dist/index.js || …`, so
     it does NOT rebuild for a consumer. A SHA ships whatever build was
     committed with it. Run `npm run build` and stage `dist` too.
  2. **Re-pin, and check the pin afterwards.** `npm install` REWRITES
     `package.json` to the SHA it resolved, and if its git cache has not
     seen your commit yet it will quietly substitute a different one —
     usually the previous HEAD. Always `grep ui-components package.json`
     after installing and confirm it is still your SHA.
  3. **Verify the bytes.** `shasum node_modules/@connorhoehn/ui-components/dist/pipelines.js`
     against the same file in the ui-components checkout. Equal means the
     right build is installed. Grepping for a function name proves
     nothing — the bundle is minified and locals are renamed; object
     PROPERTY names do survive, so grep one of those if you need a marker.
  4. **Restart the dev server process.** `ui-components` is in
     `optimizeDeps.exclude`, but Vite still caches its transform in
     memory. Deleting `node_modules/.vite` under a RUNNING server does
     nothing. Use Tilt (`tilt trigger frontend-dev`) and confirm the
     resource actually reaches `updateStatus: ok` — it can sit on
     `pending` indefinitely, and then it has not restarted anything.

  To check what the server is really serving, without guessing:

  ```sh
  cd frontend
  curl -s "http://localhost:15174/@fs$(pwd)/node_modules/@connorhoehn/ui-components/dist/pipelines.js" \
    | grep -c '<a property name from your change>'
  ```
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
