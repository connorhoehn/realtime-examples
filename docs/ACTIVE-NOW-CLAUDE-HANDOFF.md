> **Current handoff (2026-09-20):** [Active Now revised-design checkpoint](design/active-now/README.md). Read it first; the status and percentages below are historical and refer to the earlier scope.

# Active now work graph — Claude Code handoff

**Latest continuation:** Read [the resume checkpoint](ACTIVE-NOW-RESUME-CHECKPOINT.md) first. It supersedes the historical status and heads below. Integration advanced, then stopped on a model-capacity error; audited fixes are now on local main.

Prepared 2026-09-19 from current source and the completed Codex run. The user subsequently requested consolidation, even if unfinished/broken. All five feature branches are now merged into their repositories' **local main checkouts**. Resume there; do not recreate the completed source tickets or merge the historical worker branches again.

## Outcome and current state

The user wants **Active now** to remain the label but support voluntary sharing of a person's work: a pulse, a live/historical graph of terminals, agents, projects, documents/changes, conversations, meetings/transcripts, selectable nodes and edges, chat references, split/full-page views, and permission-controlled collaboration. The graph must enforce node/edge privacy server-side.

The feature is **not operational end to end and is not deployed**. The coordinator implemented the bounded source tickets T01–T26 and recorded focused checks. C1/C2 application/backend integration, T27 adversarial verification, and C3 release/installed-artifact checks remain. The prior “about 50%” figure was an effort estimate, not an acceptance-test completion metric.

Codex coordinator session `01a0bb57-0b7c-7173-857d-e116728e200c` ended normally with exit code 0. It is not continuing in the background. Remaining integration is unfinished engineering, not an established external blocker; continue it. The user is moving execution to Claude because their Codex quota is nearly exhausted.

## Start here

Working directory: `/Users/dev/Projects/realtime-examples`.

Read, in order:

1. Applicable `AGENTS.md`/`CLAUDE.md`, including this repo's `.agent/CONSTITUTION.md` and each supporting repo's instructions.
2. This handoff.
3. [Implementation log](ACTIVE-NOW-IMPLEMENTATION-LOG.md), especially the result, verification limits, remaining work, and C0.1 correction.
4. [Design and task plan](ACTIVE-NOW-WORK-GRAPH-RESEARCH.md), including the supporting-project reuse map and full requirement-to-evidence checklist.
5. [Compute research appendix](ACTIVE-NOW-COMPUTE-RESEARCH.md) when implementing compute authorization/integration.

The plan is the intended product scope. Current code and tests are authoritative about what exists. Historical research/C0 notes may describe proposed behavior in the present tense; they are not proof that a route, consumer, or permission check is wired.

## Consolidated checkout and commit inventory

All five local main checkouts were clean after consolidation. All feature tips
are verified ancestors of their corresponding main branches. Source merging
is complete; installation, integration, and release verification are not.
The app head below precedes the final documentation-only consolidation commit.

| Repository | Resume directory | Branch | Verified merged source head |
| --- | --- | --- | --- |
| App/gateway | `/Users/dev/Projects/realtime-examples` | `main` | `10ea917404117697d5c770fda85ee9565ca35791` |
| Realtime library | `/Users/dev/Projects/realtime-modules` | `main` | `c64656539b168a1ffafcf730983fe70f9d0c2128` |
| UI library | `/Users/dev/Projects/ui-components` | `main` | `5d098e72b5dd29c9ba5c2a7e20b998c4b6400fbe` |
| Platform API | `/Users/dev/Projects/platform-api` | `main` | `12fc8dfb09adc64b70e202f76e74059eba68fe5b` |
| AWS AgentCore | `/Users/dev/Projects/aws-agentcore` | `main` | `95d5053baaee79351a41142c480b4cb15705973a` |

Four merges fast-forwarded. AWS main had advanced to `f837bd68c5a688e32cf7ab3d10c0780c95551a0e`; merge commit `95d5053b` preserves that work AND feature tip `ca96266ca6ff32ab73a28478ccdbb7c81c3097ec`. No conflicts or uncommitted changes were discarded.

These are separate Git repositories, consolidated onto their own local main branches, not converted into a monorepo. Nothing was pushed remotely or deployed as part of consolidation. Consumer pins and installed packages still need coordinated updating; merging a library source branch does not update applications consuming an older Git SHA. Tracked library bundles were not rebuilt on main for this merge.

The former app worktree `/Users/dev/Projects/realtime-examples-active-now` and worktrees under `/Users/dev/Projects/active-now-worktrees` are retained as historical checkpoints. They are no longer the resume targets. Do not cherry-pick their already-merged commits again or delete unrelated worktrees.

## Current ownership and runtime boundaries

The user's consolidation request supersedes the earlier rule to edit only feature worktrees. Continue in the main checkouts above, inspecting their current status first and preserving any new unrelated work. The original AWS audit/security changes are now in its main history; revalidate compute integration against that combined state rather than the old feature base.

The earlier session used shared Chrome, Tilt, ports, and databases. No manual service restart, package publication, or deployment was performed for consolidation. Running file watchers may observe merged source; the live environment was not revalidated. Keep runtime tests isolated unless the user has coordinated shared-environment use.

If parallelizing, use disjoint worker worktrees and one integration owner. That owner handles central exports, lockfiles, routes/startup, `MessagesPage.tsx`, generated bundles, and review. Do not let several workers mutate the same main checkout concurrently.

Main checkouts have their existing dependency installations, which may still reflect old consumer pins. Verify what is actually installed. Private tarballs below are available as a starting point; rebuild after source changes. Never run package installation through a symlink into a concurrently used dependency tree.

## Implemented source to reuse

Paths below are relative to the corresponding main checkout.

| Owner | Existing implementation |
| --- | --- |
| realtime-modules | `src/work-graph/`: contracts, validation, fixtures, timezone windows, projection reducer, sharing lifecycle, viewer filtering, references, event declarations. `src/client/work-graph/`: snapshot/delta reducer and `useWorkGraph`. |
| ui-components | `src/components/graph/work/`: `WorkStatus`, `WorkNode`, `WorkEdge`, `WorkInspector`, `WorkEntityList`, `WorkSharingControls`, `WorkGraph`, `WorkReferenceCard`, presentation types/barrel. `ActivePeopleGrid` has a separate work-sharing affordance. |
| platform-api | `src/work-graph/sources/mapPipeline.ts`, `mapMeeting.ts`; `src/repositories/WorkGraphRepository.ts`, `WorkSharingRepository.ts`; `src/lib/work-graph-dynamo.ts`; feature-gated table provisioning in `src/index.ts`. |
| aws-agentcore | `middleware/src/work-graph/mapCloudCompute.ts`, `mapLocalCompute.ts`, barrel. These are mappers, not running cross-app ingestion or collaboration grants. |
| realtime-examples | `src/work-graph/sources/mapDocument.ts`, `mapConversation.ts`; `frontend/src/chat/workGraphPanel.ts` and focused tests. These do not yet wire MessagesPage or live source hooks. |

Important accepted corrections:

- C0.1 added server-resolved viewer conversation IDs and a live/history sharing-grant union with history date ranges. Use current contracts, not the initial C0 commit. Verify repository/mapper structural types against those contracts during integration.
- Existence-only placeholders use viewer-local opaque IDs, not sanitized labels reused as IDs.
- Work status, sharing freshness, and human presence remain separate.
- Projection entities, revision/checkpoint, event dedupe, and an outbox row commit in one DynamoDB transaction. This does **not** mean an outbox drainer or ingestion consumer is implemented.
- Table provisioning includes grant lookup GSI and TTL. Expiry enforcement is synchronous; TTL deletion alone is not authorization.
- Proposed feature flag: `ACTIVE_NOW_WORK_GRAPH_ENABLED`, default off. Verify all read/subscription/kill-switch paths actually respect it; startup provisioning is only one piece.

## Resume sequence — the actual remaining work

### 1. C1: connect the durable backend and authorization

First inspect current store/contracts and expose a minimal authenticated owner/viewer graph flow using the existing implementations. Keep every new seam testable with injected source policy and transport adapters, but wire the real adapters before declaring the feature done.

- Implement `/api/work-graph` orchestration and authenticated routes for rail summaries, person/day graph, node/edge details, sharing-grant mutations, reference resolution, and collaboration requests. The exact proposed routes and errors are in the implementation log. Derive viewer/org/membership from the authenticated server context.
- Join sharing policy with each source owner's summary/read/action permissions before sending any DTO. Resolve cross-app account identity on the server. Missing mapping or source authorization fails closed. The pure filter is not itself an ACL lookup or endpoint authorization layer.
- Connect authoritative source hooks for all six sources. Existing document/CRDT records may lack durable per-revision actor attribution: add the necessary server-side evidence rather than treating browser presence as editing. Compute needs both `jobEvents` and `dispatcherEvents`; in-process emitters alone do not guarantee restart-safe ingestion.
- Register work events through event-catalog, give the projection its own durable delivery path, and implement outbox draining/reconciliation. Do not add a competing consumer to another feature's queue. Verify the configured queue backend is durable.
- Add gateway snapshot-watermark handshake, viewer/org/query/policy-bound signed cursors, bounded replay, live delivery, and invalidation on pause/stop/expiry/source-ACL change. Delayed old packets must not restore revoked data.
- Persist capability-specific collaboration request/accept/decline/expiry/revoke behavior. Enforce source-approved observe versus control and revoke already-open sessions. Graph viewing must never auto-open ComputerLab's default writable shell.
- Exercise both repositories on an isolated real DDB-compatible instance. Previous repository checks used mocks; actual conditional writes, transaction limits, pagination, GSI, TTL semantics, and restart recovery remain unproven.

### 2. C2: wire the user experience

- Install the private library artifacts in isolated consumers and verify actual exports/imports. Finish the provider/data adapter, `frontend/src/chat/sidePanels.tsx`, app routes, and `MessagesPage.tsx` using existing shared shells.
- Keep **Active now** unchanged. Merge authorized sharing summaries with presence; preserve ordinary person-to-DM behavior and offer a distinct graph action. Wire self sharing controls, audiences/resources/edges, expiration, pause/stop, and authorized preview.
- Render the same WorkGraph in chat split and full view. Preserve selected person/day, node/edge, viewport, and unsent chat draft when switching.
- Insert typed node/edge references into the composer; send only on explicit user send. Resolve each recipient's preview against current permissions. Do not persist a private title/snippet in message metadata as a fallback.
- Wire authorized document, pipeline, meeting/transcript, and compute drilldowns plus collaboration actions. A hidden action or a button that only opens a mock is not completion.

### 3. T27/C3: prove the full behavior and prepare release

Use two identities and real selected resources to test sharing off/on, mixed-permission recipients, hidden node/edge payloads, source outage, stopped/expired grants, policy changes during a stream, reconnect gaps, restart/day boundaries, and read-to-control escalation. Test two terminals/agents/projects plus earlier document/conversation/meeting/transcript work. Inspect HTTP/WS payloads, not just the screenshot.

Run relevant builds/typechecks/regressions against the installed private packages, then verify the isolated live UI. Track remaining gaps explicitly. Only after this evidence, prepare exact producer SHAs, consumer pin changes, rollout/rollback instructions, and the coordinated publication/deployment handoff. Do not equate T01–T26 source availability with a finished feature.

## Reuse the supporting stack

The user explicitly asked us to account for the other projects on disk. Reuse:

- realtime-modules for reusable domain/client logic, ui-components for presentation, platform-api for durable ownership, and AWS AgentCore for compute identity/permissions.
- event-catalog and message-queue for declarations and delivery; service-runtime for service/browser authentication and request context.
- distributed-core for existing leases/cache/rate-limit/coordination primitives; pipeline-runtime for canonical run/bridge types.
- Existing DynamoDB SDK/repository conventions and the selected managed-nosql-store/DDB-compatible backend; live-video-streaming and platform-api's existing recording/transcript lifecycle.

Current source checkouts and installed consumer versions differ. AWS uses a distinct realtime-modules fork/package scope. Exact pins are in the implementation log; do not globally rename scopes or upgrade unrelated dependencies.

## Evidence and known limits

The previous coordinator recorded the following successful checks; these were **not rerun during handoff preparation**:

| Area | Recorded verification |
| --- | --- |
| realtime-modules | 9 focused suites / 66 tests; build and export verification. |
| ui-components | 8 affected suites / 53 tests; build. Lint passed at the noted component/integration stages; rerun on the final combined state. |
| platform-api | Projection 9 + sharing 9 + pipeline 17 + meeting 15 tests. Full typecheck reported unrelated existing test diagnostics; inspect the exact failures rather than assuming every future failure is pre-existing. New-file focused strict checks passed. Real DDB verification remains missing. |
| AWS middleware | 2 suites / 22 tests and typecheck. |
| Gateway/app | Mapper suite 7 tests and gateway build. |
| Frontend helpers | 5 URL-helper tests and frontend typecheck. The complete feature is not installed/wired in the frontend. |

Use each repo's current scripts. In particular, frontend typechecking is `npm run typecheck -- --force`, not bare `tsc --noEmit`. ui-components `npm run lint` checks source and demo. The task plan lists focused test commands. Gateway integration config discovers `*.localstack.test.ts`; choose the actual harness/config for T27 deliberately.

Private tarballs exist under `/Users/dev/Projects/active-now-worktrees/artifacts/`:

| File | SHA-256 verified for this handoff |
| --- | --- |
| `connorhoehn-realtime-modules-0.69.0.tgz` | `020846d48be2d3c05de610b14b536c333578a95896f491ad34df2fb612cdc74d` |
| `connorhoehnslalom-ui-components-2.330.0.tgz` | `257c148cf9a6440b86a46f38e137ff5d33416e9b7909340f70cbe5cfe0e8cd2d` |

These are existing snapshots, not published releases. Rebuild/repack after changes and verify consumers actually use the new artifact. Local absolute tarball paths are not final distributable dependency pins.

## Execution records and success condition

Detailed prior events: `/Users/dev/.codex/task-runs/active-now-20260919/events.jsonl`. Prior final response: `final.md` in the same directory. `state.json` records the finished run. Consult those only for a concrete missing detail; they are large and should not be reread wholesale.

Continue meaningful implementation until the full product is verified or a genuine external blocker remains. Update the implementation log with current task status, evidence, and exact branches. Preserve the original scope and the current ownership/runtime boundaries above. The first useful work is C1 backend composition with real source authorization, while an independent worker can prepare C2's isolated app integration against the frozen viewer contracts.
