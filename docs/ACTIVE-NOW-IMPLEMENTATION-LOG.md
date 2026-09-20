# Active now work graph implementation log

This log records implementation evidence for
[`ACTIVE-NOW-WORK-GRAPH-RESEARCH.md`](ACTIVE-NOW-WORK-GRAPH-RESEARCH.md).
The initial run used isolated feature worktrees. The user subsequently asked
to merge the work even if incomplete: all five feature tips are now merged
into each repository's local `main`. Resume from the normal project checkouts.
The [Claude handoff](ACTIVE-NOW-CLAUDE-HANDOFF.md) records current merged heads.
Historical worktree/branch tables below describe the initial run. No remote
push or deployment was performed during consolidation.

## Implementation wave result

Status: **source tickets complete; coordinator gates incomplete**.

| Repository / branch | Integrated head | Implemented scope |
| --- | --- | --- |
| realtime-examples `codex/active-now` | `8eafe9ff` plus final log commit | T17, T19, T25, C0 evidence |
| realtime-modules `codex/active-now-contracts` | `c646565` | C0/C0.1, T01–T07, T23, T26 |
| ui-components `codex/active-now-contracts` | `5d098e72` | C0, T08–T14, T24 |
| platform-api `codex/active-now-integration` | `12fc8df` | T18, T20–T22, atomic outbox, table/GSI/TTL provisioning and feature-gated startup |
| aws-agentcore `codex/active-now-integration` | `ca96266` | T15–T16 and mapper barrel |

Private consumer artifacts (not published) are:

- `/Users/dev/Projects/active-now-worktrees/artifacts/connorhoehn-realtime-modules-0.69.0.tgz`
  (`sha1 ebadaa8ff1d2afe25e2ce7def3d9f994ca66a5ba`);
- `/Users/dev/Projects/active-now-worktrees/artifacts/connorhoehnslalom-ui-components-2.330.0.tgz`
  (`sha1 798057d364648ae04ef321a032918815a11983e0`).

The tarballs were inspected for the `work-graph` contracts/client hook and
graph presentation exports. No manifest pin, original checkout, published
package, shared service, browser session, database, deployment, or main branch
was changed.

### Integrated verification

- realtime-modules: build/export verification passed; 9 focused suites, 66 tests.
- ui-components: build passed; 8 affected suites, 53 tests; source/demo lint had
  passed before the final canvas/reference integrations and those integrations
  passed their own full lint runs.
- AWS middleware: 2 suites, 22 tests; typecheck passed.
- realtime-examples gateway: document/conversation mapper suite, 7 tests;
  gateway build passed. T25 frontend tests (5) and frontend typecheck passed.
- platform-api: projection repository 9 tests and sharing repository 9 tests;
  pipeline mapper 17 and meeting mapper 15 focused tests. Full repository
  typecheck remains red on pre-existing unrelated test diagnostics; each new
  file passed focused strict TypeScript. No isolated real DynamoDB service was
  available without touching the other session's shared LocalStack.

### Coordinator review corrections

- Existence-only viewer nodes use viewer-local opaque IDs; sanitized labels are
  not duplicated into identifiers.
- Work status and sharing freshness are separate inputs all the way through the
  node/status presentation.
- Conversation audience membership and history date ranges were restored in
  C0.1 instead of granting from a viewer ID alone or dropping history fields.
- Projection entity writes, checkpoint/revision, event dedupe, and a bounded
  outbox row now share one DynamoDB `TransactWrite`.
- Work-graph table creation provisions `PK/SK`, the grant lookup GSI, and TTL on
  `expiresAt`, guarded by `ACTIVE_NOW_WORK_GRAPH_ENABLED`.

### Remaining release blockers

The following are not represented as complete:

1. Platform authenticated HTTP handlers and orchestration that join every
   source-owner ACL to sharing selection before calling `filterForViewer`.
2. Dedicated queue consumer and outbox drainer/reconciliation wired to the
   versioned declarations.
3. Gateway cursor signing/replay/WebSocket delivery and invalidation on live
   pause/stop/expiry/policy changes.
4. Collaboration request persistence plus source-specific accept/decline,
   observe/control enforcement, and active-session revocation.
5. Frontend provider, split/full routes, MessagesPage sharing-summary merge,
   draft/reference send and recipient resolution, and source drilldowns.
6. T27 two-identity adversarial payload tests and isolated real DynamoDB/runtime
   verification. Shared Chrome/Tilt/ports/databases were deliberately untouched.
7. Coordinated producer publishing, exact consumer pins, deployment, feature
   rollout, rollback pins, and live visual verification.

## C0 — frozen contracts and integration choices

Status: **complete** on 2026-09-19.

### Owned worktrees and commits

| Repository | Worktree | Branch | Base | C0 commit |
| --- | --- | --- | --- | --- |
| realtime-examples | `/Users/dev/Projects/realtime-examples-active-now` | `codex/active-now` | `d2ae0a015e5ede1c51c03513b36745e483405b08` | this log and plan status |
| realtime-modules | `/Users/dev/Projects/active-now-worktrees/realtime-modules-contracts` | `codex/active-now-contracts` | `27c66b22689d82d9f4ae5bd016359e8f54f87093` | `b481aceca977a9ee8e0ce8b61bc91799e777a069` |
| ui-components | `/Users/dev/Projects/active-now-worktrees/ui-components-contracts` | `codex/active-now-contracts` | `3b0a7e57fcb91a107b1aeeaa6087b76523c75e55` | `c18bf6435fa85ce79eb64eecfdefd11ff8b97a65` |

The `aws-agentcore` original checkout was already heavily dirty. Its relevant
working files were inspected read-only; no worktree was populated from those
uncommitted bytes. Any AWS implementation branch starts from committed
`818b6baac10fa0759b47357cbf404cde3c9c2103` and must explicitly re-audit the
authorization changes before integration.

### Consumer pins verified from package manifests and lockfiles

| Consumer | Dependency | Declared / resolved commit | Installed package version in lock |
| --- | --- | --- | --- |
| gateway | realtime-modules | `08771183e29b6a560912a66328879c9e442518be` | `0.51.0` |
| frontend | realtime-modules | `df2b0aff9b708cc08d46d9cffe28d58175d4e049` | `0.51.0` |
| frontend | ui-components | `3b0a7e57fcb91a107b1aeeaa6087b76523c75e55` | `2.330.0` |
| gateway | distributed-core | `52d1bb77c7d5b42eec24ec8f9c2f152398fc4b5d` | `0.45.5` |
| platform-api | distributed-core | `ab89e3b0fc348ec2c385366049872794b7477ac7` | `0.45.8` |
| gateway and platform-api | event-catalog | `474ed44e6df286e92abaaeb705fcd79e871178b5` | `0.3.59` |
| gateway and platform-api | service-runtime | `7b93fa32ed93b1863ec6fc9f3a819101908f6ad8` | `0.3.4` |
| platform-api | pipeline-runtime | `9c308b0b15b62f7f0644cca1c5e8ba8f928b7668` | `1.2.1` |
| AWS middleware and portal | slalom realtime-modules fork | `ccf37b6c2b97aa3c5339444c348847c5c5595023` | `0.17.0` |
| AWS portal | ui-components | `81dca942d3bd55cc897e8c58576ab2af893238b5` | `2.277.2` |

The realtime-modules source checkout is `0.69.0` at `27c66b2`; it is newer
than both realtime-examples pins. The AWS fork is a separate package scope and
version line. C3 must build and install private artifacts deliberately; source
checkout success is not installed-consumer evidence.

### Frozen public vocabulary

The canonical dependency-free contracts are in
`realtime-modules/src/work-graph/contracts.ts` at C0 commit `b481ace`.
They freeze:

- schema version `1`, opaque IDs, authenticated actor and producer identities;
- sources `cloud-compute`, `local-compute`, `document`, `pipeline`,
  `conversation`, and `meeting`;
- nodes `project`, `terminal`, `agent`, `run`, `document`, `change`,
  `conversation`, `meeting`, `transcript`, and `task`;
- relationships `works-on`, `runs-in`, `operates-on`, `produced`, `edited`,
  `attended`, `discussed`, and `derived-from`;
- work status `idle`, `running`, `waiting`, `completed`, `error`, `stopped`,
  and `stale`, independent from sharing freshness;
- separate current and history grants with optimistic revisions and explicit
  `active`, `paused`, `stopped`, and `expired` states;
- browser-safe node/edge DTOs without source refs or policy IDs;
- viewer/org/person/day/timezone/policy-revision-bound cursor claims;
- atomic snapshot/delta operations and stream invalidation/reset messages;
- node-or-edge references without copied private labels or URLs; and
- capability-specific requests for message, document view/edit, conversation
  or meeting join, terminal observe/control, transcript/run view, and dispatch.

Presentation-only mirrors and callback names are frozen in
`ui-components/src/components/graph/work/types.ts` at `c18bf64`. The renderer
has no API/auth dependency and accepts only sanitized viewer data.

### Numeric limits and retention

These are server validation limits, not UI hints:

| Limit | Value |
| --- | --- |
| source event | 32 KiB |
| serialized reference | 2 KiB |
| ID / title / description | 128 / 160 / 1,000 characters |
| page | 100 nodes and 200 edges |
| snapshot | 250 nodes and 500 edges |
| delta batch | 200 operations and 256 KiB |
| replay | 1,000 batches or 15 minutes, whichever is reached first |
| fresh / stale heartbeat | 45 seconds / 5 minutes |
| normalized event retention | 30 days |
| sharing expiry | minimum 5 minutes, maximum 24 hours |
| explicit history grant | maximum 7 days |
| collaboration request | maximum 24 hours |

An erase request removes the actor/day projection and emits tombstones for
live viewers. Stopping disclosure does not erase private history. References
to erased, denied, deleted, expired, or revoked targets all resolve to the
same generic unavailable shape.

### Source and authorization decisions

| Source | Authoritative lifecycle | Allowed normalized fields | Authorization and capability owner | Known gap / denial rule |
| --- | --- | --- | --- | --- |
| Cloud compute | AWS `agent-jobs` durable row transitions plus both `jobEvents` and `dispatcherEvents`; box lifecycle from `devbox-fleet` | box/job/agent/project stable IDs, attempt, lifecycle, server-approved safe label | AWS middleware maps verified service subject to platform actor/org; source adapter decides summary, `requireBoxAccess`-equivalent observe, and separate management/control | `currentTask`, prompt, output, shell URL, tokens, credentials are forbidden. Missing account/org mapping denies. Existing tail auth is connection-time only; control cannot ship until active revocation exists. |
| Local compute | authenticated machine announce/session end, durable job transitions, heartbeat freshness | machine/session/job/project IDs, lifecycle, heartbeat, safe label | AWS owner-scoped local-compute policy; accepted observer grant is additive and never upgrades to control | Worktree path, repo detail, intent, logs, and session detail are forbidden by default. Offline or incomplete heartbeats produce partial/stale data, never inferred human presence. |
| Document/change | authoritative server save/version record with authenticated actor | document/revision IDs, save/delete lifecycle, attributed actor only when recorded, explicit produced-by run, safe label | existing document read/edit membership checks in the source owner | Current CRDT/browser activity does not provide durable per-revision actor attribution. Until a server write records it, mapper returns partial/unsupported rather than inventing edits. Open/view events are never edits. |
| Pipeline | canonical pipeline-runtime run snapshot/transition and explicit artifacts | pipeline/run ID, attempt, lifecycle, artifact IDs, safe label | platform-api pipeline read policy; dispatch remains a distinct source action | Browser relay state is non-authoritative. Synthetic event-trigger actors are not converted into a human actor. |
| Conversation | authenticated persisted chat contribution and membership mutation | conversation ID/kind, contribution or membership lifecycle, explicit related resource | gateway chat membership/channel audience policy | Message content and read/presence events are forbidden. A viewer must be authorized for both the sharing grant and conversation disclosure. |
| Meeting/transcript | call attendance binding, LVS recording lifecycle, platform-api transcript status transitions | meeting/recording/transcript IDs, attendance and readiness/failure/delete states, recording owner ID, safe label | platform-api recording participation/policy checks; join meeting and transcript view are separate | Transcript text, join secrets, playback/share tokens are forbidden. Attendance is not recording ownership. No authorization response means withhold the affected entity. |

Producer authentication uses the installed service-runtime HMAC/JWT/context
seams. A valid service credential authenticates the producer only; it cannot
assert an arbitrary actor or organization. Platform-api resolves the tuple
`(source, producer organization, source subject)` through a server-owned
account mapping. Missing, ambiguous, or cross-organization mappings deny and
quarantine the event.

### Persistence and delivery choices

C0.1 correction (storage integration): the initial repository interface took
only a viewer ID, which could not safely evaluate conversation audiences, and
accepted only live grants, which would have dropped the separate history
grant's day range. The producer contract now requires a server-resolved viewer
context (`viewerId` plus authenticated conversation IDs) and stores/returns the
live/history grant union. This is a type-level tightening; browsers still
cannot assert audience membership and missing conversation evidence denies.

Platform-api is the single durable owner. The implementation uses existing
DynamoDB repository conventions and a dedicated message-queue subscription;
it does not add a graph database or consume another service's queue
competitively.

Frozen logical keys:

- projection item: `PK=WG#<org>#<actor>#<day>`, `SK=NODE#<id>`,
  `EDGE#<id>`, `SESSION#<id>`, or `META`;
- event dedupe/checkpoint: same partition, `SK=EVENT#<source>#<eventId>` and
  source checkpoint fields on `META`;
- grant item: `PK=WGGRANT#<org>#<owner>`, `SK=GRANT#<id>`;
- viewer query index: audience-specific, opaque audience key plus expiry;
- collaboration item: `PK=WGCOLLAB#<org>#<owner>`, `SK=REQUEST#<id>` with a
  requester index.

Projection mutations, event dedupe marker, source checkpoint, revision, and
an outbox row commit in one `TransactWrite`. Expected revisions use DynamoDB
condition expressions. Expiry is checked synchronously on every read; TTL is
cleanup only. Source hooks that cannot share that transaction use an outbox or
periodic source reconciliation before they count as durable evidence.

Snapshots use the committed projection revision as the watermark. HTTP
returns a viewer-specific snapshot plus an opaque signed cursor. The gateway
subscribes using that cursor, replays mutations strictly after the watermark,
then switches to live delivery. Cursors expire after the replay window and
are bound to the complete query scope and policy revision. A gap, reused
scope, expired cursor, or policy change forces reset/refetch. Revocation first
increments the policy revision and commits invalidation/removals, then closes
or downgrades affected source observation/control sessions; delayed packets
from the prior subscription generation are discarded.

### HTTP, WebSocket, and panel contract

All HTTP routes require browser JWT/session authentication and derive viewer
and organization from that context:

- `GET /api/work-graph/people`
- `GET /api/work-graph/people/:personId/graph?day=YYYY-MM-DD&timezone=<IANA>&cursor=<opaque>`
- `GET /api/work-graph/nodes/:id`
- `GET /api/work-graph/edges/:id`
- `POST /api/work-graph/sharing-grants`
- `PATCH /api/work-graph/sharing-grants/:id`
- `POST /api/work-graph/references/resolve`
- `POST /api/work-graph/collaboration-requests`
- `PATCH /api/work-graph/collaboration-requests/:id`

Malformed input is `400`; unauthenticated is `401`; stale expected revision is
`409`; rate/size limits are `413` or `429`; source authorization outage is
`503` with affected sources marked partial. Missing, denied, stopped, expired,
deleted, and revoked node/edge/reference detail all return `404` with
`WORK_GRAPH_UNAVAILABLE` and no distinguishable private metadata.

The gateway work subscription uses its existing authenticated WebSocket and a
single subscription per person/day graph, never one socket per node. The panel
kind is exactly `work-graph`. URL state may contain only person ID, date,
timezone, and selected opaque node/edge ID. Viewport remains scoped in memory
and is preserved while switching split/full mode; URLs contain no labels,
source refs, paths, credentials, or capabilities.

The feature flag is `ACTIVE_NOW_WORK_GRAPH_ENABLED`, default `false`. The kill
switch prevents new reads/subscriptions and sends invalidation to clear client
graphs; it does not erase retained private projection data.

### C0 checks

- `realtime-modules`: `npm run typecheck` — passed against source commit
  `b481ace` using the original checkout's dependency installation.
- `ui-components`: `npm run lint -- --pretty false` — passed against source
  commit `c18bf64` using the original checkout's dependency installation.
- Both original supporting worktrees remained unmodified. No service, shared
  port, database, Chrome tab, deployment, package publication, or consumer pin
  was changed.

## Task status

| Task | Status | Evidence / next dependency |
| --- | --- | --- |
| C0 / C0.1 | implemented | current contract commits and corrections above |
| T01–T26 | source implemented and integrated | focused verification above; repository/live/installed-consumer acceptance remains incomplete |
| C1 | partial | repositories, outbox transaction, and provisioning exist; routes, source ACL orchestration, delivery, and collaboration remain |
| C2 | not integrated | components and URL helpers exist; actual provider/routes/chat wiring remains |
| T27 | not completed | requires real two-identity API/WS and isolated runtime verification |
| C3 | partial preparation only | private tarballs built; consumer installation/release/live verification and coordinated rollout remain |

Resume instructions and exact verified integration heads are in
[the Claude Code handoff](ACTIVE-NOW-CLAUDE-HANDOFF.md). The prior Codex run
has ended; the unfinished integration work requires continued implementation.

## 2026-09-19 — C1 runtime integration milestone

- Mounted the authenticated `/api/work-graph` router in platform-api's real
  route tree. Browser identity and organization continue to come only from the
  verified request context; conversation audiences are resolved from the
  server-owned membership table.
- Started the shared-queue projection consumer and work-graph outbox drainer
  only after event-catalog connection and work-graph table/index provisioning,
  and registered both in graceful shutdown.
- Added the HMAC-authenticated platform boundary used by the gateway for
  authorization/barrier reads and viewer-filtered replay. It uses the existing
  `service-runtime` `v1` envelope and the shared `wg1` cursor codec; no new token
  or broker format was introduced.
- Registered the gateway `work-graph` service against authenticated socket
  metadata. Snapshot/replay/live handoff uses a platform revision barrier,
  periodic durable replay, per-batch reauthorization, a one-second policy
  revalidation safety net, generation fencing, and fail-closed invalidation.
- Corrected DynamoDB cleanup fields to the provisioned `ttl` attribute, added
  target and collaboration indexes, stored 30-minute contiguous delta rows,
  and made current+history grant creation atomic.
- Installed and consumed locally packed `realtime-modules` and
  `pipeline-runtime` artifacts. Event declarations are JSON-materialized at
  registration because event-catalog 0.3.x incorrectly classifies shared
  schema object references as cycles.

Verification:

- Platform focused suites: 61 tests passed (policy/orchestrator/source mappers,
  authenticated routes, repository, consumer, and outbox).
- Gateway production TypeScript build passed with the installed
  `realtime-modules` artifact.
- Isolated DynamoDB Local runs at `localhost:18000` under table prefix
  `active_now_` (separate from shared Tilt state). Provisioning produced an
  ACTIVE table with all three ACTIVE GSIs and TTL enabled on `ttl`.
- The opt-in real-DynamoDB integration test passed end-to-end: server-owned
  source-account join, durable consumer, atomic projection/dedupe/delta/outbox,
  idempotent redelivery, target lookup, contiguous replay, and outbox publish.

Remaining in this milestone: producer transition hooks, live two-identity
HTTP/WS revocation tests, and C2 application mounting/ref rendering.

## 2026-09-19 — capacity interruption and audited main checkpoint

The integration coordinator stopped with exit 1: `Selected model is at capacity. Please try a different model.` The queued follow-up did not start. This is not evidence of quota exhaustion. Estimated feature completion is about 65%; full source hooks, C2 mounting, and live multi-user acceptance remain.

Integrated the parent audit fixes on local main: RTM `c75d2c8` + `103c373`, generated output `3a31faa`, gateway `d2c0bf58`. Do not reapply their original worktree commits. Current-main verification: RTM 10 suites / 80 tests plus build/export checks; gateway 4 suites / 39 tests plus production TypeScript build. An obsolete nested RTM installation shadowing the root package was preserved outside source resolution, fixing the gateway test/runtime import failure. Latest producer fixes still need consumer repack/install verification.

Runtime integration changes in app/platform-api remain in their main working trees and must be preserved. The complete current resume state, remaining privacy findings, applied-commit mapping, and execution paths are in [ACTIVE-NOW-RESUME-CHECKPOINT.md](ACTIVE-NOW-RESUME-CHECKPOINT.md). No remote push, cloud deployment, or shared-service restart was performed for this checkpoint.

## 2026-09-19 — resumed C1/C2 and real adversarial verification

- Installed the audited RTM tarball from current main into the gateway,
  platform-api, and frontend using the package alias explicitly; verified that
  Node resolves the root installation rather than the retired nested copy.
- Wired authenticated gateway chat, membership, and CRDT transition hooks to
  synchronous HMAC ingestion, and integrated AWS cloud/local compute lifecycle
  producers plus startup/session reconciliation. Platform pipeline/meeting
  producers now persist organization attribution and reconcile startup state.
- Integrated the real Messages page provider, `Active now` people entry,
  split/full graph state, sharing controls, message node/edge references,
  per-reader resolution, and a standalone `/social/work-graph/:personId`
  route. Drafts remain in the mounted composer during split/full changes.
- Corrected the replay boundary contract: the gateway intentionally requests
  1,001 batches to detect truncation, so the platform repository now accepts
  that sentinel limit rather than returning a 500.
- Added a gated real HTTP/WS adversarial suite against isolated DynamoDB Local
  (`localhost:18000`, `active_now_`). It starts the actual platform Express app,
  exercises the actual gateway platform client/subscription service, and uses
  distinct owner, reader, same-org outsider, and cross-org identities.

Verified by the real suite: valid signed producer ingestion; denial of a
signed producer claiming a conflicting durable source account; owner and
recipient reads; same/cross-org non-disclosure; edge-with-hidden-endpoints
suppression; live-only grants denied for a historical day; reader-specific
reference resolution; read-to-control non-escalation; mutation replay across
the HTTP snapshot/WS subscribe race; expired cursor rejection; immediate
sharing revocation invalidation; post-revocation HTTP/reference denial; and
active stream invalidation when platform authorization becomes unavailable.
The suite passes with `WORK_GRAPH_REAL_HTTP=true` against the isolated real
storage namespace. No shared service, Chrome session, cloud resource, or
remote branch was changed.

Remaining after this milestone: finish and wire source-owned compute
capability sessions, commit/package current generated artifacts, run complete
cross-repository builds/typechecks, and perform isolated browser acceptance.

## 2026-09-19 — local integration acceptance and installed-artifact gate

- Completed source-owned compute observe/control sessions in platform-api and
  the AWS middleware. Session open/use now rechecks the accepted capability,
  target, requester, expiry, source authorization, and cancellation signal;
  grant/source-policy changes cancel already-open sessions and delayed use is
  denied. Platform commits are `90f769e` and `874b732`; AWS is `5ff0fd06`.
- Corrected the shared cursor limit in realtime-modules so a valid signed
  viewer/org/person/day/timezone/policy cursor is not rejected by the generic
  128-byte resource-ID limit. Current RTM is `4aa5cba`; its focused regression
  tests and build/export checks pass.
- Repacked RTM from that head and installed it into the gateway, frontend, and
  platform-api. SHA-256 is
  `850b084c27be42c802eca9118183d982bcac61a23380cea4b7ebf066d364e5fe`.
  A recursive comparison of every packaged file (excluding npm's additional
  dependency directory) matches the tarball in all three consumers. The
  frontend UI artifact likewise matches exactly; its SHA-256 is
  `97cd71dbf5aba148ee07a5df3d02e8e90b44e909f8b2dcc041f6d57b7811eb99`.
- Fixed a runtime provider loop found only in the real browser: gateway socket
  traffic replaced the context wrapper, which recreated the work-graph
  transport and restarted the snapshot effect indefinitely. The provider now
  depends on stable `send`/`onMessage` functions, with a regression test.
- Made live invalidation preserve grant lifecycle semantics: paused, stopped
  or missing, expired, and unavailable authorization now remain distinct from
  a generic policy-revision fence. The real revocation test uses explicit
  post-commit revalidation to avoid conflating that proof with the independent
  fast-poll policy race; the source-outage case still uses live polling.

Final local evidence from installed artifacts:

- Actual platform Express app + actual gateway client/subscription service +
  isolated DynamoDB Local: the two-identity adversarial suite passes. It covers
  producer/account joins, same- and cross-org denial, hidden endpoints/edges,
  historical-day denial for live-only grants, recipient-specific node/edge
  references, read-to-control denial, capability acceptance and cancellation,
  snapshot/subscription replay, expired cursors, pause revocation, post-pause
  graph/session/reference denial, and authorization-outage invalidation.
- Isolated Chromium against Vite `24179`, gateway `28080`, platform `23001`,
  Redis `16380`, and DynamoDB Local `18000`: 1/1 acceptance passed. Two browser
  identities see the exact `Active now` entry and authorized shared graph;
  an actual graph node renders; split/full/split preserves composer draft,
  selection, and URL-safe graph state; no work-graph HTTP request fails.
- Gateway production build passed; 5 focused unit suites / 47 tests passed,
  and the gated real HTTP/WS suite passed separately.
- Frontend production build passed, including emitted `MessagesPage`,
  `WorkGraphPanel`, full-view, and compute-session chunks. The final focused
  run passed 13 files / 54 tests; the broader work-graph/MessagesPage run passed
  24 files / 163 tests.
- Platform production build passed. The final explicit repository/routes/
  consumer/outbox/policy/source run passed 10 suites / 71 tests; the broader
  focused run passed 9 suites / 83 tests. AWS middleware production build
  passed. RTM's current focused cursor validation passed and all 29 exported
  subpaths verified; its full 105-suite / 1,328-test assertion run was green,
  although Jest retained a pre-existing open handle after reporting results.

The feature flag remains off by default. No shared Tilt/Chrome/service was
restarted, and no cloud deployment, package publication, remote push, or
production data migration was performed.

## 2026-09-19 — parallel audit fixes and durable dependency pins

- The chat composer now retains selected work references when a synchronous
  send fails and clears unsent references on conversation change. Two focused
  regression tests, frontend typecheck, and production build pass. The send
  hook accepts offline queueing without a delivery acknowledgement, so final
  server delivery is outside this frontend check.
- Platform API now rereads candidate sharing grants after paginated queries,
  preventing a grant revoked between pages from authorizing that response.
  The interleaved-revocation regression passes (12 repository tests total),
  as does the platform production build.
- Pushed RTM `4aa5cba1559a87098f8354d7a243f38c32c09698` and UI
  `cd80421ee64462272dcf24fa03ddae8442e5d22d` to their producer remotes.
  Root and frontend manifests/locks now pin these exact Git commits. Platform
  API declares RTM as a production dependency at the same commit, with its
  existing legacy peer-dependency resolution recorded in `.npmrc`.
- Local installed RTM/UI package contents were previously verified against
  those producer builds. A separate clean-`npm ci` probe was attempted for
  each consumer, but npm recursively spawned nested Git-package installs for
  over two minutes; the three isolated probes were stopped. Fresh-install
  completion and installed-byte parity from those new lockfiles remain
  unverified. After the green application gates and a fast-forward remote
  check, the app and platform-api consumer commits were pushed to `main`.
  Nothing was deployed and the feature flag remains off by default.
