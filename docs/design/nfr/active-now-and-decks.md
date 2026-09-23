# Non-functional requirements: Active Now, agent loops, decks

First pass 2026-09-22 (evening). Scope: the Active Now work-graph panel and its panes, agent loops
(`/agent`, `ChatLabShell`, devbox tail), and the PowerPoint path (`/deck`, `/api/deck/*`, presentation
documents, revisions, `.pptx` blobs, slide SVGs, `PresentationEditor`). This document is the backlog for
the hourly NFR loop: each iteration takes the head of the ranked list at the bottom, ships it with a
test and a live check, and updates the row.

Paths: `RE` = this repo, `FE` = `RE/frontend/src`, `PA` = `../platform-api/src`, `RM` =
`../realtime-modules/src/client`, `DC` = `../distributed-core/src`, `AC` = `../aws-agentcore/middleware/src`.

## How it was measured

Everything with a number was measured on the local Tilt stack on 2026-09-22 between 20:30 and 20:50
local, one gateway pod and one platform-api pod (Helm runs one of each, `RE/k8s/helm/realtime-examples/values.yaml:114`),
using curl against `:13001` with the dev bearer token from `scripts/seed-active-now-scenario.mjs:126`
(as `dev-frank` viewing `dev-connor`, or as `dev-connor`), platform pod logs (`durationMs` per request),
`kubectl top`, and the browser's Resource Timing buffer in one tab on the Active Now panel. Seeded day:
47 nodes and 37 edges in the viewer's graph, the Sprint review deck at v4.

| What | Measured |
| --- | --- |
| `GET /api/work-graph/people` | 99 B, 90–210 ms |
| Graph snapshot v1 | 28.8 KB, 105–160 ms |
| Graph snapshot v2 (activity layer) | 48.4 KB (8.4 KB if gzipped; the server does not compress), 215–330 ms |
| Of that 48 KB | edges 15.0 KB, nodes 12.6 KB, details 10.5 KB, efforts 7.6 KB |
| `GET /previews/:handle` (one 927 B slide SVG) | 180–430 ms |
| `GET /documents/:id/revisions/v4/slides/:slide` (782 B SVG) | 14–96 ms |
| `GET …/revisions/v4/file` (.pptx) | 127,926 B, 17–21 ms |
| `GET /documents/:id/revisions` | 5.9 KB, 9–10 ms |
| `POST /api/deck/preview` | 4.6–10.2 KB, 5–85 ms |
| `POST /api/deck/fixture` (model) | 10.2 s and 11.1 s; one of the two fell back to `source:'fixture'` because the model emitted `slides[0].subtitle` |
| Sprint review presentation row (4 revisions) | ~123 KB serialized (`revisions` 66 KB, `revisionSlides` 52 KB, `revisionPreviews` 4 KB) |
| Gateway `work-graph` frames rejected before the fix | 15 `UNKNOWN_SERVICE` in the prior hour |
| Live stream after the fix, one open panel | 1.68 `/internal/work-graph/authorize` per second, mean 366 ms, p50 241 ms, p95 1,059 ms; ~0.6 platform CPU-seconds per second; platform pod at 331 m CPU |
| One idle Active Now tab, 48 s | 16 × `GET /api/agent-loops` (two 5 s pollers), 6 × `/api/chat/conversations` |
| Platform metrics | `route_group="api_other"` count frozen at exactly 1000; work-graph, deck and agent-loop routes are indistinguishable in it |

## NFRs

Each section: what is true today (with evidence), the gap, the recommended primitive, priority (P0 = wrong
or unbounded today, P1 = breaks at modest scale or on a second replica, P2 = efficiency or polish) and
effort (S < 2 h, M ≈ half a day, L > a day).

### 1. Live update latency (Active Now)

**Today.** The panel takes an HTTP snapshot, then subscribes over the gateway socket through
`useWorkGraph` (`FE/work-graph/WorkGraphPanel.tsx:752-760`, `FE/work-graph/transport.ts:50-93`). Until
`560b5002` the gateway's validator did not list `work-graph` (`RE/src/validators/message-validator.ts:59`),
so every subscribe was rejected and **the panel never received a single live update** — it showed the
first snapshot until a reconnect or reload. That commit admits the frames; the stream now opens.

The stream itself is a poll behind the socket: `PlatformWorkGraphClient.openLive` runs a per-subscription
`setInterval` at 500 ms calling `authorize` and, when the watermark moved, `replay`
(`RE/src/work-graph/platformClient.ts:68,161-205`), and `revalidateAll` runs every 1 s for every
subscription (`RE/src/server.ts:1858`). So end-to-end latency is ~0.5–1.5 s plus authorize time (p95 1.06 s),
i.e. up to ~2.5 s.

**Gap.** Latency is bounded by a poll, not by the event. Platform already emits
`work-graph.projection.changed.v1` from its outbox drainer (`PA/services/work-graph-outbox-drainer.ts:113`),
but the gateway does not listen to it.

**Update 2026-09-22 (loop 2): shipped as backlog #5** (`a684dd0` platform-api, `8867ac5a` gateway). Platform
publishes a content-free `{organizationId, actorId, day, revision}` signal on the distributed-core pub/sub
topic `work-graph.projection.changed` (RedisPubSubManager wire format; the gateway's manager runs with
`channelPrefix: ''`, so the Redis channel is the bare topic) straight after each projection commit, and again
when the outbox drainer delivers the durable MQ event. Each gateway stream polls only on a signal for its
person, plus a 30 s safety poll. **Two gateway replicas:** each replica holds one Redis subscription while it
has at least one open stream (`PubSubProjectionChanges`, fanned out in memory); Redis delivers every signal to
every replica, and each replays only its own matching streams. The MQ queue was deliberately not used for
this: it is competing-consumer, so only one replica would hear each change, and it might not hold the
viewer's stream. The MQ event is still the durable record. Measured save → gateway replay: 1.9–2.4 s, almost
all of it the MQ hop into the projection (document lifecycle → social outbox → MQ → consumer).

**Recommend.** Subscribe the gateway to the projection-changed signal (Redis via
`RedisPubSubManager`, which the gateway already runs, `RE/src/server.ts:555`) keyed by person/day, and
replay only when a signal for that scope arrives. Keep a slow safety poll (30 s) for missed signals.
**P0 (was), P1 now · M.**

### 2. Throughput and fan-out cost of the live stream

**Today.** Every open panel costs ~1.7 platform authorize calls per second, and each authorize with a
view runs the full graph build twice (`PA/work-graph/runtime.ts:952-962`). A full build is not cached and
does, per request: viewer resolution with a chat-members Scan (`runtime.ts:93-131`; browser routes
also write principals first, §10), a second chat-members Scan for `policyRevision` plus a grants Query and one Get per
grant (`runtime.ts:846-857`, `PA/repositories/WorkSharingRepository.ts:363-417`), 2 META Gets + a Query per
UTC day, Scans of pipeline-runs and recordings with IN filters (up to 5,000 rows each,
`runtime.ts:383-428`), and for v2 a document-row Get (the row carries the inline SVGs), comment Query and
lifecycle Get per document node (`PA/work-graph/sources/activityReader.ts:332-372`). Measured: one panel
keeps ~0.6 platform CPU-seconds busy every second. Ten viewers saturate a pod; it is O(viewers), not
O(changes).

**Gap.** Cost scales with viewers × time instead of with changes. Two viewers watching the same person
do the same work twice.

**Recommend.** (a) The push from §1 removes the idle cost. (b) Cache the per-request authorization
inputs — viewer principal, grants, policy revision — for a few seconds keyed on
`(viewer, person, day, policyRevision)` with distributed-core `LRUCache` (`DC/persistence/cache`),
invalidated by the grant writer. (c) Coalesce concurrent replays for the same scope in the gateway with
distributed-core `UpdateCoalescer` (`DC/gateway/backpressure`). (d) Replace the Scans with Queries on
GSIs (`/people` Scans the whole work-graph table filtered on PK, `runtime.ts:185-189`). **P0 · L** (split
into the four items in the backlog).

### 3. Preview and slide-image cost

**Today.** `GET /api/work-graph/previews/:handle` re-runs a full `getGraph` plus the activity pass for
**each image** (`PA/work-graph/orchestrator.ts:811-866`) — 180–430 ms for 927 bytes. The panel fetches
one handle per slide, all at once, no concurrency limit (`FE/work-graph/previews.tsx:163`); a 7-slide
revision is 7 full graph builds. Object URLs for handles that leave the wanted set are kept until scope
change or unmount (`previews.tsx:125,161,173-178`). Responses are `private, no-store`
(`PA/routes/work-graph.ts:385`) although a revision's bytes never change.

**Gap.** Image cost is proportional to graph cost; nothing is reused across images or revisits.

**Recommend.** A batch route (`POST /previews:batch` with up to N handles, one authorization pass), or
authorize once and hand back short-lived signed per-handle URLs (the signed-cursor codec pattern
already in `RE/src/work-graph/signedCursor.ts`). Mark revision bytes `private, max-age=300, immutable`
(the handle includes the revision) so the browser cache absorbs revisits; revoke evicted object URLs.
**P1 · M.**

### 4. Multi-node correctness (second gateway or platform replica)

What breaks with two replicas, from code reading (not run):

- **Middleware already runs two replicas** (`../aws-agentcore/k8s/crds/middleware-workload.yaml:9`) with
  all state in process: the devbox fleet maps and 500-event tail buffers (`AC/lib/devbox-fleet.ts:132-176`),
  compute capability sessions and explicit shares (`AC/lib/compute-capability-sessions.ts:83-94,256`), and a
  60 s idempotency cache (`AC/routes/internal-work-graph-compute.ts:17,118-137`). `/tail` only works on the
  replica that ran the task (`AC/routes/internal-devbox.ts:237`); both replicas run the reaper. Lab tails
  and terminal sessions will fail roughly half the time behind a load balancer. **P1 · L.**
- **Agent-loop boot sweep kills other replicas' loops.** `failOrphanedLoops` marks every `pending` loop
  failed at boot (`PA/pipeline/bootstrap.ts:926-942`, `PA/chat/agentLoopRunner.ts:271-304`) — a rolling
  deploy fails in-flight planning on the surviving pod. Planning itself runs in memory after the 202
  (`agentLoopRunner.ts:230-257`). **P1 · S** (scope the sweep to rows this process owns by a
  `plannerNode` + heartbeat, or a `LeasedKVLock` per loop).
- **Devbox teardown depends on process-local state**: `RUN_SESSIONS` (`PA/pipeline/agent/DevboxAgentClient.ts:607-630`)
  plus local EventBus terminal events (`bootstrap.ts:945-957`). A run finished elsewhere leaves its box to
  the 20-minute reaper. `GET /agent-loops/:runId` merges `bridge.getRun`, which only sees this process's
  runs (`PA/pipeline/createBridge.ts:173`). **P1 · M.**
- **Gateway work-graph pipeline edges** use a per-node `GatewayPipelineRunLedger` and ignore runs this
  node did not start (`RE/src/work-graph/sourceHooks.ts:309-312`); pipeline events are competing-consumer
  on MQ, so with two gateways about half of run transitions never reach the graph. **P1 · M** (store the
  ledger in Redis or key the hook on the event's own run metadata).
- ~~**Presence shadow registry** is per node: `CrdtEntityRegistry` without `EntityRegistrySyncAdapter`~~
  **Fixed `23beeeaa` (#45):** the registry now syncs over Redis (`RE/src/cluster/presence-registry-sync.ts`,
  dc `RedisPubSubManager` + `EntityRegistrySyncAdapter`); confirmed live with 2 gateway pods — before the
  fix a fresh subscriber's snapshot was pod-local exactly as predicted here.
- Safe today: work-graph projection commits (conditional transactions, `PA/repositories/WorkGraphRepository.ts:570-669`),
  CRDT live sync and owner-gated snapshots, channel fan-out, `deckPreviewCards` (set and taken within one
  request).

### 5. Backpressure and bounded work

**Today.** No rate limit on `/api/work-graph`, `/api/deck` or `/api/agent-loops` — the distributed-core
`RateLimitStore` limiter is mounted only on pipeline routes (`PA/app.ts:146`). `/api/deck/fixture` holds a
request open for 10–11 s on a model call with a 30 s timeout (`PA/deck/deckFixture.ts:29`); nothing stops
a client from firing many. The work-graph outbox drainer Scans 25 rows per 2 s with no filter index
(`PA/services/work-graph-outbox-drainer.ts:95-136`), so delivery latency grows with table size (~2 h to
sweep 100k items). Gateway WS server has no `maxPayload` (`RE/src/server.ts:2465`; the 64 KB check runs
after parsing); egress shedding and send admission exist but are off by default (`WSG_EGRESS_SHEDDING`,
`WSG_SEND_ADMISSION`).

**Recommend.** Per-user `RedisRateLimitStore` token buckets on fixture (e.g. 6/min), graph (e.g. 2/s) and
previews; a GSI or a dedicated outbox partition so the drainer Queries pending rows instead of Scanning;
`maxPayload` on the `ws` server equal to the largest admitted frame (8 MB for `seedDocument`). **P1 · S–M.**

### 6. Idempotency and concurrent writes

**Today.** Presentation revisions are read-modify-write with no condition: the id is
`v{revisions.length+1}` and both the Put and the Update are unconditional
(`PA/deck/presentationDocuments.ts:235,296-410`). Two concurrent "Save as vN" get the same id, overwrite
each other's blobs, and one revision is silently lost. `POST /api/chat/commands/agent/run` has no
idempotency key; a double submit starts two loops. The web editor has no co-editing and no conflict
check (`FE/app/App.tsx:1133-1137`).

**Recommend.** Condition the row update on the expected `revisions` length (DDB
`ConditionExpression: size(revisions) = :n`) and retry with the next id; accept an `Idempotency-Key` on
revision and agent-run POSTs backed by a TTL row (distributed-core only ships in-memory
`InMemoryDedupStore`, so this one is a DDB conditional put). **P0 · S** for revisions, **P1 · S** for agent runs.

### 7. Durability across restarts

**Today.** `.pptx` bytes are mirrored into DDB `pipeline-images` with a **30-day TTL**
(`PA/pipeline/image/ImageBlobStore.ts:30,37,251`), while the document row keeps pointing at them forever:
after 30 days a Download returns nothing. The fs store is a hostPath per node with no GC. Blobs are
written before the row (`presentationDocuments.ts:305-333`), so a failed row write orphans them. Agent
planning state is in memory (§4). Middleware tail buffers are not restored on restart
(`AC/lib/devbox-fleet.ts:173-176`), so a restarted middleware shows an empty lab tail.

**Recommend.** No TTL on blobs a document row references (or refresh TTL on read); an orphan sweeper
keyed by the row's blob list; S3 in real deployments. **P1 · S.**

### 8. Payload size

**Today.** The presentation row stores each slide's SVG twice (`revisions[].slides[].svg` and
`revisionSlides`) and the cover a third time (`presentationDocuments.ts:372-373,467-474`), plus the spec.
Measured: ~30 KB per revision for the seeded simple deck, 123 KB at v4. DynamoDB's item limit is 400 KB, so
**this row stops accepting saves at roughly v12 with simple slides, far sooner with real ones**; the
300 KB guard counts the new markup once (`presentationDocuments.ts:182,338`) and the failure happens after
blobs are written. The graph snapshot is 48 KB uncompressed for 47 nodes (~1 KB/node; the "~130 nodes"
days are ~130 KB), and platform-api has no compression middleware (`PA/app.ts:70-91`, no `compression`
dependency). Every recovery refetches the whole snapshot (`RM/work-graph/useWorkGraph.ts:242-255`) and
each v2 activity frame replaces the whole activity layer (`RM/work-graph/reduceSnapshot.ts:108`).

**Recommend.** Store slide SVGs only in the blob store keyed by `(doc, rev, slide)` with the inline copy
kept for the newest revision only; gzip JSON responses on `/api/work-graph` (5.8× on the measured
snapshot); delta-encode the activity layer. **P0 · M** for the row, **P2 · S** for gzip.

**Re-measured 2026-09-22 23:05 (after composer edits became `deck-revise` runs).** `audit-deck-2355`
(`6cdfcbaf-…`, 6 slides, v1–v7, v6/v7 written by runs `5a68f791`/`ee808930`), DDB-local `get-item`,
attribute sizes summed the way DynamoDB counts them: **145,104 B (141.7 KB) of 400 KB**. Per revision
≈ 20.7 KB = 15.1 KB inline SVG (both copies) + 5.7 KB spec/cover preview/asset keys/`producedBy`.
The guard (`inlineSlideBytes`) now sees both copies, but it counts SVG only: it trips at ~20
revisions, when the whole item is ≈ 405 KB — so **revision ~19 of a 6-slide deck fails with DynamoDB's
raw item-size error, not the guard's message**. Pipeline edits make that reachable in one sitting (each
composer ask that changes something is a revision). Still #4; handed to the `presentationDocuments.ts`
owners with the numbers. Preview cost, same hour: `POST /api/deck/preview` of a 3-slide spec (783 B in,
3.6 KB of SVG out) answered in **108 ms**; `POST /api/deck/fixture` from the planning recording
(model draft, `source:'model'`) took **23.3 s** — the model, not rendering, is the cost of the preview path.

**Row diet shipped 2026-09-23 (#4, `ebb24ef`).** Same measurement, after: a fresh 6-slide `audit-` deck saved 20 times is **45.7 KB** (2.25 KB per revision, was 20.7 KB); the old `audit-deck-2355` row went 228.0 → 216.9 KB on its first save under the new code (its specs moved to blobs, its inline slides stay readable). The guard now weighs the whole item (380 KB) and refuses with a sentence before anything is stored. Per-slide GET: p50 10 ms from the blob, 11–13 ms inline; the slide route is now cacheable (`immutable`, hash ETag).

### 9. Presence accuracy and where presence is missing

**Today.** Presence reaches these features only indirectly: the Active Now rail and the "Working now"
subtitle use `usePeopleDirectory` (`FE/hooks/usePeopleDirectory.ts:40-76`,
`FE/work-graph/WorkGraphPanel.tsx:243-252`), and document cards read `documents:presence` with a 10 s
polling fallback (`FE/hooks/useDocuments.ts:129-131,328`). There is no `usePresence`, `PresenceAvatars`,
`useChannel` or `useCRDT` in `FE/work-graph/`, the `Presentation*` files, `useAgentLoop` or
`DeckOutputCard`. The rail's sharing state (`GET /api/work-graph/people`) is read once per mount and never
refreshed (`FE/pages/MessagesPage.tsx:429-435`).

**Gap.** Nobody can see who else is viewing a deck, editing a presentation (and two people can save "vN"
blind, §6), watching the same activity pane, or following/instructing a loop (a second instructor only
learns of the first from a 409).

**Recommend.** One presence channel per object, using the existing hooks and components:
`usePresence('presentation:<docId>')` + `PresenceAvatars` in the presentation header (also drives a
"Frank is editing" warning before Save), `usePresence('loop:<runId>')` in `ChatLabShell`,
`usePresence('work-graph:<personId>:<day>')` in the panel header. Refresh the rail's sharing flags from
the work-graph stream instead of a one-shot fetch. **P1 · S each.**

### 10. Security / ACL cost

**Today.** Correct but expensive: authorization is recomputed from DDB on every request with no cache
(`PA/work-graph/runtime.ts:284`), and every browser request (graph, people, previews, ask) starts by
*writing*: `resolveViewer` does an identity Put and six create-only conditional Puts, and once the rows
exist each of those six fails its condition and falls back to a Get (`runtime.ts:147-169`,
`PA/repositories/WorkSourceAccountRepository.ts:159-196`) — 7 write attempts and 6 reads before any
authorization work, on every read. (The gateway's internal authorize uses `resolveViewerById`, which
does not write.) Opening one 7-slide revision's previews is ~50 write attempts. Compute sources add up to two sequential 5 s HTTP calls to the middleware (`runtime.ts:229-247,547`).

**Recommend.** Write principals only when they change (compare-then-put, or once per session); cache the
authorization decision per `(viewer, scope, policyRevision)` for the life of a stream (the gateway
already carries `policyRevision` and invalidates on change, `platformClient.ts:170-173`). **P0 · S** for
the writes-on-read, **P1 · M** for the cache.

### 11. Observability

**Today.** Platform's `http_handler_duration_seconds` groups these routes as `api_other`, and that
group's count is frozen at exactly 1000 (measured twice 30 s apart), so the metric cannot show request
rate for any of them. No feature metrics or spans in `PA/work-graph/`, `PA/deck/`, `agentLoops` or
`DevboxAgentClient`; the outbox drainer has no metrics (the social drainer has them,
`PA/services/outbox-drainer.ts:324`). Snapshot timing is behind `WORK_GRAPH_PROFILE=1`
(`PA/work-graph/orchestrator.ts:590`). The gateway logs `[event-catalog] Unknown inbound WS message type:
work-graph` on every subscribe because the catalog does not declare the service.

**Recommend.** Route groups for `work_graph`, `deck`, `agent_loops`, `internal_work_graph`; fix whatever caps
the count at 1000; histograms for graph build, authorize, preview, fixture (model latency + fallback
reason), drainer lag; declare `work-graph` in the event catalog. distributed-core already provides
`MetricsRegistry`, `createGuardedHistogram` and `withSpan`. **P1 · S.**

### 12. Cost and client polling

**Today.** One idle Active Now tab: two `GET /api/agent-loops` pollers at 5 s
(`FE/work-graph/agentLoopFleet.ts:181`, used by `MessagesPage.tsx:2982-2988` and `WorkGraphPanel.tsx:549-555`,
the latter always on despite its "off unless the lab is on screen" contract) — measured 16 calls in 48 s;
a third in `ComputerLabView.tsx:51`. `useAgentLoop` polls `GET /api/agent-loops/:runId` every 2 s until
terminal, with no backoff on error and no reconnect for the SSE tail (`FE/hooks/useAgentLoop.ts:93,386-446`).
Run cards poll every 1.5 s **on top of** their pipeline WebSocket subscription
(`RM/pipelines/usePipelineRunStatus.ts:807,897`). `MessageWorkReferences` polls `POST /references/resolve`
every 10 s per message with references (`FE/work-graph/MessageWorkReferences.tsx:32,54`). The documents
list issues up to 12 `GET /revisions` to show 12 labels (`FE/components/doc-editor/deckApi.ts:292-325`).
Nothing polls for a `/deck` generation to finish: the page stays blank until reload
(`FE/components/doc-editor/presentationDocument.ts:66-90`). The fixture model call costs ~10 s of model
time per preview and fell back once in two runs on a schema drift (`slides[0].subtitle`).

**Recommend.** Drive loop state from the pipeline run channel the gateway already fans out
(`pipeline:run:<id>`, `RE/src/services/pipeline-service.ts:899-930`) via `useChannel`, keeping one slow
poll as a safety net; one shared fleet store instead of per-component pollers; pause polls when
`document.hidden`; publish a `presentation.revision.created` signal and have `usePresentationDocument`
listen for it; a `latestRevision` summary on the documents list response; accept or strip unknown
fields like `subtitle` in the fixture's spec validation. **P1 · S–M each.**

### 13. Composer edits run as pipelines (`deck-revise`, 2026-09-22)

A composer edit of a presentation is a `deck-revise` pipeline run (`PA/deck/deckRevisePipeline.ts`,
`PA/routes/deck.ts` `POST /api/deck/revise-run`; platform-api `504ee33`, `e937f2f`). The run, not the
browser, writes the revision. Where each piece of state lives, and what two platform replicas do to it:

| State | Lives in | With 2 platform replicas |
| --- | --- | --- |
| requestId → runId claim | Redis `SET NX EX 24h` (`deck-revise:request:<user>:<doc>:<requestId>`); per-process map without Redis | Shared: a retried POST on the other replica answers the same `runId` (`replay:true`); a duplicate that races the first waits ≤ 5 s for the id, then 409 `request-in-flight`. Verified live: a retry after a process restart replayed run `5a68f791`. |
| The run and its steps | executor on the replica that took the POST; run row + step outputs in `pipeline-runs` (DDB) via run persistence | The run executes where it was triggered. `GET /api/pipelines/deck-revise/runs/:id` reads DDB, so either replica answers once persisted. A pod that dies mid-run leaves it to the existing interrupted-run resume; a resumed `write` is idempotent (below). |
| The revision | presentation row, conditional append (`expectedHead`, `0c32d20`) | Safe: two writers on one base → one wins, the other rebases (slide/field scope, head unchanged at that part) or fails `revision-conflict`. Nothing is overwritten. |
| Write idempotency | `producedBy {runId, requestId}` on the stored revision | A retried or resumed write step finds its own revision and returns it; no second `vN`. |
| Per-run event emitter + failure note | process memory (`runs` map in `deckRevisePipeline.ts`) | Correct because all steps of a run execute on its owner. A run resumed on another replica makes a fresh emitter there (versions restart at 1); a terminal `failed` for a run whose owner died is not sent — the hook marks it stale after 60 s. |
| Live progress (`pipeline.deck.revise.*`) | Redis relay → `pipeline:run:deck-revise:<doc>` | Unchanged from #24/#29: relay only, no replay on subscribe. |
| Outcome (`completed` / `failed`) | ALSO the durable outbox → MQ (`pipeline.deck.revise.completed|failed`, declared durable in `PA/lib/event-catalog.ts`) | Outbox drainer is leader-locked, at-least-once; consumers must dedupe on `eventId` / `requestId`. Verified live: both event types drained. The gateway does not consume these (it reads MQ `pipeline-events`, which nothing on the platform publishes to — see #35). |
| Work graph | run persistence → work-graph projection (the run + its 3 steps, "Edit <deck> · <instruction>") | Same as every run. Observed: step nodes of fast runs can stick at `waiting`/`running` though the step completed — see #34. |

Timings live (frank, `audit-deck-2355`): stale-base refusal 1.4 s end to end with no model call; a
field-scoped edit 14.5 s (model ~13 s, render + conditional save 0.75 s).

**Pane facts and the written revision (2026-09-22 ~23:45, PA `3f5023d` + `b5c15e7`).** Where each fact
lives and how it reaches the pane:

| Fact | State lives in | Published / consumed | 2+ replicas |
| --- | --- | --- | --- |
| Instruction, scope, base / written revision, model summary | the run row's `stepsSummary.<step>.output` (DDB `pipeline-runs`) | read on demand by `activityReader.documentEditFacts` when a graph is built; never copied into the projection | Any platform replica builds the same detail from the same row. The run-facts scan is now PAGED: one Scan page stops at 1 MB read before the filter, and 114 of 122 rows fit in it, so runs past it had blank panes. |
| The written revision as a graph node | presentation row → `pipeline:step:deck:produced` (emitted by the write step on the run's owner) → run persistence → `document-revision` source event with `producedByRunId` → work-graph projection | run-persistence hook on the owning replica only (it holds the run in `runCache`); the projection is idempotent per (document, revision) | A resumed run re-announces harmlessly. Before this the revision a composer edit saved never reached Active Now and the run had no `produced` edge. |
| "Open presentation at vN" | detail `workItem` = the deck node, `meta` = the revision id (load step: the revision it read) | host `panes.ts` offers it only when that id is in the deck's authorized revision list | Contract unchanged (`ViewerWorkNodeLink`), so older consumers keep validating. |

Preview cost: a revision preview used to build the whole day's activity (every run row, artifact,
transcript) per handle; it now builds only the named deck, its revision nodes and its producing run.
Measured per preview is still 1.8–2.9 s on the Tilt pod (dominated by `getGraph` + the capability
check, not the reader: the reader calls take 3–80 ms against DDB-local), so #43 below.

**Why the `/deck` "Read the conversation" step missed its 4 s join (PA `20246f0`).** Traced across
repos: the step (platform `chat:read-history`) opened a gateway socket as `agent:pipeline` and sent
`chat join` for `chat:dm:dev-connor:dev-frank`. realtime-modules `ChatService.handleJoinChannel` runs
the DM membership gate first (`_checkDmMembership`, a pure parse of the channel name) and refused in
~13 ms with `CHAT_DM_FORBIDDEN` — the pipeline is not one of the DM's two members. That refusal frame
carries no `channel`, and the platform client only waited for `joined`/`history` on the channel, so
it waited out 4000 ms, and the executor retried it twice more (~12 s, then failed). It does NOT depend
on which gateway replica takes the socket: the gate is deterministic and replica-local, and history
is served from the DynamoDB chat store (`OwnershipGatedChatStore` gates writes only; `listMessages`
passes through), merged with the process cache, so every replica answers the same. The join itself
was also unnecessary: it registers a distributed channel subscription through the message router
(a Redis/dc round trip, remote when another replica owns the channel) for a one-shot read. Fix:
`history` only (it is gated and answered on its own), read AS the requester (`kind: 'person'`, so the
gateway's DM and closed-channel gates judge exactly what that person may read), any chat error on the
single-purpose socket fails at once as `ChatRefusedError`, and the step's retry policy retries only
timeouts / connection failures (`retryUnknown: false`). Live: as dev-connor 6 messages in 27 ms; as
`agent:pipeline` refused in 11 ms (was 3 × 4000 ms).

**Preview path, node-scoped (2026-09-23 ~00:40, PA `cb3b782`, NFR #43).** Where each piece lives and what 2+ replicas do:

| State | Lives in | Published / consumed | 2+ replicas |
| --- | --- | --- | --- |
| The authorization decision | nowhere: recomputed per request from the projection (DDB `work-graph`), grants (DDB), source ACL rows | request/response only | Any replica decides the same; revoking a share is seen by the next request on every replica (live: 404 at once). No decision cache, so #16's revocation SLO is not at stake here. |
| Preview bytes | the presentation store (slide SVGs by content hash in the blob store since `ebb24ef`; older rows inline) | read through `WorkActivityReader.revisionPreview`; served with a sha256 ETag | Immutable per handle, so the browser keeps them (`private`); no shared/gateway cache, because a shared cache could serve a viewer the source no longer allows. |
| runId → run row | the `runId-index` GSI on `pipeline-runs` (hash `runId`, projection ALL; `1291b5a` platform-api, `ac8cbddf` IaC) | one Query per run, run concurrently (16); used by the source ACL and the activity reader | Nothing per-process: every replica reads the same index. A table without the index falls back to the paged filtered Scan, logs once, and retries the index every 5 min. Measured on local DDB (136 rows, 1.3 MB): Scan-per-lookup p50 64–68 ms / p95 120–127 ms → Query p50 2.1–2.5 ms / p95 6.7–8.7 ms. |
| Per-request read memo | request scope only (`memoizedReader`) | reads started during the ACL pass are reused by the revision listing | Nothing crosses requests. |

Phase costs now (warm, frank's 101-node day): load ≈ 60 ms (two UTC partitions × META/query/META), ACL + prefetched reads ≈ 50–100 ms in parallel, listing + capability ≈ 5–15 ms. The load fence is the next floor.

## distributed-core fit

The local checkout is v0.46.1; the gateway pins `#52d1bb77` (installed 0.45.5), not the 0.41.0 in
CLAUDE.md. Primitives that fit the gaps above and are already exported:

| Need | Primitive | Where |
| --- | --- | --- |
| Push instead of poll, cross-node | `RedisPubSubManager` (already in the gateway) | `DC/index.ts:439` |
| Shared rate limits | `RedisRateLimitStore` + `TokenBucket` | `DC/index.ts:621,637` |
| Coalescing bursts of replays/frames | `UpdateCoalescer`, `BackpressureController`, `AdmissionGate` | `DC/gateway/backpressure` |
| Short-lived auth cache | `LRUCache`, `InMemoryTTLStore` | `DC/persistence/cache`, `DC/persistence/ttl` |
| Single drainer / single sweeper / loop ownership | `LeasedKVLock`, `RedisLockProvider`, `LeaderElection` | `DC/cluster/locks` |
| Routing a devbox tail to its owning replica | `ResourceRouter` + `HashPlacement`, `ForwardingRouter` | `DC/routing` |
| Metrics and spans | `MetricsRegistry`, `createGuardedHistogram`, `withSpan` | `DC/index.ts:204-231,660-668` |
| Idempotency | only `InMemoryDedupStore` (single process) — use a DDB conditional put | `DC/messaging/queue/index.ts:167` |

## Ranked backlog

Loop 9 (2026-09-23 ~06:50–07:40 local; gateway scaled 1 → 2 for #63 with the relay off, then on, restored to 1 and the env override removed) shipped #63 (`47ee48bf`: MQ-consumed pipeline events republished over dc pub/sub so every replica hears them — MQ-only 14/14 frames per client, 0 duplicated, and the owner replica now sees its run's lifecycle; MQ + Redis 15/15, 0 duplicated), #61 (`d6675f6`: a `.pptx` over one DynamoDB item is chunked across items in the durable copy — the 40-slide long-notes deck saves at 428,349 B; 413 before any write over 8 MB), #59 (`1cf40f1`: 10 s leases, prompt leader takeover and a wake at the owner's lease expiry — force-delete → resume 15.6 / 17.3 s, was 49 s; complete 29.7 / 32.5 s, was 61 s; one revision each) and #60 (`a0bdcce1`: frames carry the BusEvent id and the client dedupes on it — seq ran 13–22 then 1–12 across the restart). Added #64 (the gateway's `pipeline` work events are all refused by the platform's producer rule) and #65 (stale Tilt image on pod replacement). Platform jest: 4 suites fail at HEAD without these changes too (definitions-cache, stepAttemptModel, failureDetectorBridge, runPersistence). **Where state lives after this pass:** every gateway replica hears every pipeline event on both transports (relay or MQ + dc fan-out); run recovery is paced by the owner's 10 s lease, not the sweep interval; a deck's durable `.pptx` may span several DynamoDB items. **Next head:** #65, #64, #22, #57.

Loop 8 (2026-09-23 ~06:10–07:00 local, activity loop, 2 gateway replicas then restored to 1) shipped #58 (`35751d6d`: relay-fed replicas deliver pipeline frames to their own sockets — 20 → 10 frames per client, 0 duplicated), #51 + #52 (`7001b6a9`: dc `PubSubHeartbeatSource` + `FailureDetector` drop a dead pod's viewers in 2.7 s after SIGKILL, was 91 s; a closed socket leaves the other pod's snapshot in 72 ms, was 5.8 s; a 2 s stall never flaps) and a deck deep-link fix from the pane sweep (`c669739d`: `?revision=&anchor=` now opens that revision and slide). Added #62 (pane leftovers). **Where state lives after this pass:** pipeline fan-out is per-pod from the shared Redis bus (no cluster re-send); presence liveness is a dc failure detector per pod over Redis heartbeats, with removals applied locally and never republished. **Next head:** #22, #60, #62; the MQ-only attribution gap noted in #58.

Loop 7 (2026-09-23 ~05:50–06:20 local) shipped #55 (`cc13cc9`: runs recover from the DynamoDB checkpoint, not the pod-local WAL — proved by force-replacing the pod mid deck-revise run: resumed at 49 s, completed at 61 s, exactly one new revision), #54 (`288beffd`: one gateway drainer via a dc `LeasedKVLock` on the chat table; 2 live replicas, one owner, 16 s takeover after a force-kill) and #35 (`75992b4` + `97511e07`: live progress on MQ `pipeline-events`, deduped by event id at the gateway; MQ-only 26 frames / 0 duplicated, MQ + Redis 30 / 0). 2-replica checks: gateway ×2 for #54 (restored to 1); platform ×2 not run this loop. New gaps #58–#60. **Next head:** #36, #58, #48, #51, #53, #57, #59.

Loop 6 (2026-09-23 ~05:10–05:45 local, activity loop) shipped #56: the platform outbox drains from a sparse pending-row index (numbers in its row: idle poll 592.5 RCU → 4 empty Queries; write → processed p90 11.2 s → 4.6 s). 2+ replicas: unchanged — one lease-holding drainer, conditional row writes, idempotent consumer. Adding the index on DDB-local broke writes to the table for ~9 min until DDB-local was restarted → new #57. **Next head:** as Loop 5, plus #57.

Loop 5 (2026-09-23 ~05:00–05:30 local) shipped #47 (`df63351`, plus requester pinning on every route where the payload is caller JSON — the payload could impersonate the deck's owner), the `runId` GSI replacing the per-process run locator (`1291b5a` + `ac8cbddf`; 64 → 2 ms p50), and #45 live on 2 gateway replicas: cross-pod updates 2–8 ms, but snapshots were pod-local until the presence registry was replicated with dc `RedisPubSubManager` + `EntityRegistrySyncAdapter` (`23beeeaa`). Active Now stream across pods: connor@B's CRDT edit reached connor@A's work-graph subscriber exactly once (1 frame, `invalidate: policy-changed`, 1.8–5.2 s after the edit, the snapshot debounce; watermark 178 → 179 → 180). Also fixed a gateway outbox retry storm (`3c7ed595`). #50 closed as a documented decision. Gateway replicas restored to 1 (the original). New gaps #51–#56. **Next head:** #36 (per-revision slide manifests), #56 (in progress elsewhere), #48, #51, #53, #21, #16, #22.

Loop 4 (2026-09-23 local) shipped #41 first on the coordinator's call (frank's run had written onto connor's deck): `0ad794d` (platform-api). No per-document ACL existed anywhere in platform-api in dev (the grant middleware is prod-only), so the rule is new: owner or named editor. New gap #47. Then #4 (`ebb24ef`, row diet: 20.7 → 2.25 KB per revision), #38 (`90b6b45`, root cause: the relay doubled the bus's own Redis channel under the gateway's pattern) and #39 (`6ddc234`, owner-conditioned run-row puts, two-writer check on DDB-local). 2-replica findings: replicas do not share a pipeline bus (node-scoped topic, NUMSUB 1), so the gateway now hears each event once per owning replica; the run-row race is ownership, now conditional. New gaps #48–#50. **Next head:** #36 (per-revision slide manifests), #47 (deck-step ACL), #50 (nodeId stability), #48, #21, #16, #22.

Loop 3 (2026-09-22 23:00–23:40 local) shipped #25, #26 (+#11), #27 (+#18) and #34 at the data layer (evidence in their rows) and added #38–#40. 2-replica findings: the boot scan could re-execute the other pod's runs (fixed in #26); every replica persists every run (#39); the bus delivers each event twice (#38). **Next head:** #4 (row diet, P0), then #39, #38, #21, #16, #22. Probe rows left in place (not deleted): `nfr26-probe-live-1790133399353` stays `pending` until this platform incarnation stops, then the sweep fails it.

Loop 2 (2026-09-22 22:00–22:30 local) shipped #2, #3 and #5 (evidence in their rows) and added #21–#27; the
coordinator asked for #24–#26. **Next head, re-ranked:** #4 (row diet; it is the next P0 — with saves now safe to race, revisions pile up
faster: this pass's 3-slide `audit-nfr-race-*` deck reached v15 in half an hour of testing), then #21, #27,
#16, #22.

Other gaps found this pass: a lost revision race leaves its uniquely keyed blobs behind (fold into #12's
sweeper); graph latency did not move with #2 because the floor is the chat-members Scan and the uncached
build (#16); restarting Tilt rebuilt platform-api and left `:13001` returning 000 for ~4 minutes until the
new pod came up.

Each iteration takes the top open row. "Done" means the check passes on the live stack and the row is
struck through with the commit SHA.

| # | Item | NFR | P / effort | Done-check |
| --- | --- | --- | --- | --- |
| 1 | ~~Admit `work-graph` frames in the gateway validator~~ — `560b5002` | §1 | P0 / S | Gateway logs show `work-graph` subscribe with no `UNKNOWN_SERVICE`; platform logs show `/internal/work-graph/authorize` and `/replay` after a panel opens. Verified 20:45. |
| 2 | ~~Stop writing principals on every read~~ — `77567cd` (platform-api) | §10 | P0 / S | **Done, half met.** Jest (`resolveViewerWrites.test.ts`): a second `resolveViewer` issues 0 Puts and 0 principal Gets (was 7 write attempts + 6 reads per request); a restarted process does 6 Gets and 1 identity Put. Live p50 did **not** move (v1 119–125 → 120–137 ms, v2 187–190 → 183–196 ms, `/people` ~100 → ~83 ms): the 13 ops already ran in parallel, one DDB-local round trip. The win is write capacity on real DynamoDB, not latency; the latency floor is #16. |
| 3 | ~~Conditional revision append~~ — `0c32d20` (platform-api), `61e8a6dc` (editor) | §6 | P0 / S | **Done.** Jest (`revisionConcurrency.test.ts`, gated fake that makes both writers read before either writes): two appends → v5 + v6, each key reads back its own writer's bytes; two editors on base v4 → one v5, one `PresentationRevisionConflictError` naming v5. Blob keys now carry a per-write suffix, so a losing write cannot overwrite the winner's `.pptx`. Live on `audit-nfr-race-*`: 5 concurrent saves → v2..v6 (11 retries logged, none lost); two editors on base v6 → one 201 (v7), one 409 `revision-conflict` naming v7; in the browser the editor's save alert read "v8 was saved while you were editing… Your edits are still here", the v8 tab appeared, and the open edits stayed. |
| 4 | ~~Presentation row diet: slide SVGs in the blob store~~ — `ebb24ef` (platform-api) | §8 | P0 / M | **Done.** Slide SVGs are stored by SHA-256 (`deck-svg-<hash>.svg`) on the volume and in the durable DDB copy, which the store now builds with no TTL (the row points at it); an unchanged slide is never written twice. The row keeps `{id,index,title,previewHandle,asset,sha256}` per slide; `revisionSlides` is no longer written; `revisionPreviews[rev]` names the cover slide instead of a copy. Only the head keeps its spec inline — older specs move losslessly to `deck-spec-<hash>.json` (`specRef`, `resolveRevisionSpec`). Guard: `estimateItemBytes` of the whole item as written, 380 KB, checked before any slide or spec blob is stored → `PresentationRowTooLargeError` (413) with a sentence. Old inline rows read unchanged; conditional save unchanged. Slide route: `private, max-age=31536000, immutable` + hash ETag (304). Live: fresh `audit-nfr4-1790136724`, 20 saves → **45.7 KB** (2.25 KB per revision, was 20.7 KB; ceiling ≈ 165 revisions); `audit-deck-2355` v12 on the old row 228.0 → 216.9 KB (11 specs moved out; v1 still renders inline, v1 spec reads from its blob). Slide GET p50 10 ms from the blob vs 11–13 ms inline. Jest: 20-save test (row < 150 KB, 25 slide writes for 120 slides), durable-copy fallback, guard, estimator. |
| 5 | ~~Push-driven live stream~~ — `a684dd0` (platform-api), `8867ac5a` (gateway) | §1, §2 | P1 / M | **Done, partly met.** One idle panel: authorize 1.68/s (mean 366 ms, half of them with-view full builds) → ~1.0/s (only the 1 s `revalidateAll`, p50 103 ms, no view); idle replays → 0; platform pod 331m → 131m CPU. Save → replay 1.9–2.4 s (not < 1 s: the MQ hop into the projection dominates; commit → signal is immediate). The < 0.1/s target needs #21 (event-driven revalidation). |
| 6 | Batch/signed preview reads + `immutable` caching + evict/revoke object URLs | §3 | P1 / M | Opening a 7-slide revision issues 1 authorization pass (platform logs), revisiting it issues 0 requests. |
| 7 | Presence on presentation, loop and pane via `usePresence` + `PresenceAvatars` | §9 | P1 / S each | Two `?as=` tabs on the same presentation show each other's avatar within 2 s; the Save button warns when another editor is present. |
| 8 | Route groups + un-freeze the `api_other` counter; drainer lag metric; declare `work-graph` in the event catalog | §11 | P1 / S | `/internal/metrics` shows `route_group="work_graph"` incrementing; no "Unknown inbound WS message type: work-graph" log lines. |
| 9 | Per-user rate limits on fixture/graph/previews (`RedisRateLimitStore`) | §5 | P1 / S | 10 rapid fixture POSTs: the 7th answers 429 with `Retry-After`. |
| 10 | Loop state over `pipeline:run:<id>` via `useChannel`; one shared fleet poller; pause when hidden | §12 | P1 / M | Idle Active Now tab makes ≤ 1 `/api/agent-loops` request per 30 s; lab still updates live during a run. |
| 11 | ~~Scope `failOrphanedLoops` to loops this process owns~~ — `a07a3f2` (platform-api, with #26) | §4 | P1 / S | **Done.** Loops carry `plannerNodeId`; the sweep skips a loop whose planner incarnation holds its liveness lease (jest `replicaLiveness.test.ts`; live below under #26). |
| 12 | ~~Blob lifecycle: no TTL on referenced `.pptx` mirrors; orphan sweeper~~ — `3aa7d64` (platform-api) | §7 | P1 / S | **Done (with #48).** `ImageBlobStore.putBlob` (deck slides, specs, `.pptx`) never sets `ttlEpoch` and clears an old one when it rewrites a shared blob; `put()` images keep their 30 days. `pipeline-images` has no table TTL setting (`infra/dynamodb-schemas.json:710`, both `init-dynamodb.sh`). The sweeper (`PA/deck/blobSweeper.ts`) is the only deleter — see #48. A forced row-write failure leaves blobs no row names; they go in the first sweep after the 24 h grace (jest). |
| 13 | Middleware multi-replica: route tail/task/session by `boxId` to the owning replica, or persist tail buffers | §4 | P1 / L | With 2 middleware replicas, 10 of 10 lab tail opens stream; reaper runs on one replica. |
| 14 | Gateway pipeline ledger cross-node | §4 | P1 / M | With 2 gateway pods, every run transition in a 5-step run appears in the graph. |
| 15 | `/deck` generation completion signal to the presentation page | §12 | P1 / S | After `/deck` from chat, the open presentation page shows v1 without a reload. |
| 16 | Authorization cache per `(viewer, scope, policyRevision)` | §2, §10 | P1 / M | Graph p50 < 100 ms warm (was 215–330 ms); revoking a grant still closes the stream within 2 s. |
| 17 | Gzip JSON on `/api/work-graph` | §8 | P2 / S | Snapshot over the wire ≤ 10 KB for the seeded day (was 48 KB). |
| 18 | ~~Outbox drainer: Query pending rows instead of Scan + `Limit`~~ — `870b1a9` (platform-api, as #27) | §5 | P2 / M | **Done** — see #27. |
| 19 | Fixture spec validation tolerates unknown fields (`subtitle`) | §12 | P2 / S | Five fixture runs from the seeded material all answer `source:'model'`. |
| 20 | `maxPayload` on the gateway WS server | §5 | P2 / S | A 9 MB frame is refused at the socket without parsing. |
| 21 | Event-driven stream revalidation: grant and membership writers publish a policy-changed signal on the same pub/sub; `expiresAt` checked from a local timer; `revalidateAll` drops from 1 s to a 30 s safety pass | §2, §10 | P1 / M | Idle panel < 0.1 authorize/s; revoking a grant still closes the stream within 2 s (security trade-off: do not slow revalidation without the signal). |
| 22 | Non-UTC local days replay as `reset` (platform will not delta-encode them), so every change on a New York day makes the browser refetch the whole snapshot (48 KB) | §1, §8 | P1 / M | A change on an America/New_York day reaches the panel as a `delta` frame, not a `reset` + snapshot GET. |
| 23 | Coalesce per-scope signals in the gateway (`UpdateCoalescer`, `DC/gateway/backpressure`): the commit nudge and the drainer's catch-up copy each trigger an authorize, and a burst of commits triggers one poll each | §2 | P2 / S | A 10-event burst for one person costs ≤ 2 authorize+replay pairs per open stream. |
| 24 | Deck-revise progress events ride the Redis pipeline relay only (no MQ path; a deployment without the relay gets no live progress), and `pipeline:run:deck-revise:<documentId>` has no per-document subscription check at the gateway (content-free by design, but ids, phases and requesters leak to anyone who knows a document id) | §4, §10 | P1 / S | Subscribing to another org's or an unshared document's revise channel is refused; progress still arrives with the relay off (MQ or pub/sub fan-out). |
| 25 | ~~Middleware compute registry under 2 replicas: compute capability sessions, explicit shares and the devbox fleet are process memory (`AC/lib/compute-capability-sessions.ts`, `AC/lib/devbox-fleet.ts`); a request on the other replica sees none of them. Move the registry to DDB/Redis or route by `boxId`/session with distributed-core `ResourceRouter` (#13 covers the tail stream)~~ — `dde480e9` (aws-agentcore) | §4 | P1 / L | **Done.** Box registrations, explicit shares, capability sessions and a revocation marker moved to DynamoDB (`agentcore-compute-registry`; the deployed middleware already has DDB and no Redis): TTL 15 min, each replica refreshes its boxes every 5 min, a refresh never resurrects a deleted/expired record; HMAC API unchanged; memory fallback backs tests (315 suites / 4,440 tests green). Live: `tilt trigger agentcore-middleware` → "2 box(es) restored", frank's `active-now-2026-09-22-cloud-terminal` still `/authorize` 200 `directAccess:true` with no re-seed. Two processes (:14030 + :14031): 20/20 identical for frank-shared, 20/20 for an unshared viewer, 20/20 for a box registered only on the second, and a session closed on B reads closed on A. Tail buffers stay per-process (#13). |
| 26 | ~~Platform boot sweep under 2 replicas: `failOrphanedLoops` (#11) and every other boot-time sweeper run on each replica; gate them on a distributed-core `LeaderElection`/`LeasedKVLock` and scope loop failure to loops whose owner heartbeat is stale~~ — `a07a3f2` + wiring in `504ee33` (platform-api) | §4 | P1 / S | **Done.** The orphaned-loop sweep, the running→interrupted scan + resume and the audit TTL sweep are tasks of a `ClusterSweeper` holding dc `LeasedKVLock` `platform-sweep-leader` (existing DDB `LeaseStore`, social-outbox) every 60 s; each replica holds `platform-replica#<nodeId>` with owner `<nodeId>@<bootedAt>`, runs carry `ownerNodeId` (the bus event's `sourceNodeId`), and a row is swept only when its owner incarnation is gone (not the Raft `LeaderElection`: the pipeline cluster is not guaranteed multi-member, so it would elect every pod). Jest: two sweepers on one store → one sweeps per tick, the other takes over on stop; A's planning loop and running run survive B's boot, a dead node's are failed/interrupted once. Live: a second contender's claim lost (leader TTL 26.9 s left); seeded `nfr26-probe-live-1790133399353` (owned by the live pod) stayed `pending` and `…-dead-…` (owner `node-gone-nfr26`) was failed on the next tick, log `skippedLive:1`; a replacement pod took leadership 2 s after boot (old one released). Latent bug fixed on the way: the boot scan would have interrupted and **re-executed** the other replica's in-flight runs. |
| 27 | ~~Outbox drainer latency is now the push path's catch-up: a paged Scan of 25 rows per 2 s over the whole work-graph table (2,025 items today = 82 pages ≈ 164 s to revisit a row). Promote #18~~ — `870b1a9` (platform-api) | §5 | P1 / M | **Done.** Before: 2,191 items, a probe outbox row waited **294 s** (a second >300 s). Outbox rows now go to `OUTBOX#0..3` (hash of the projection PK; SK ordered by receipt) and each tick Queries the four shards, skipping rows another replica leases. After, 2,285 items: **1.8–2.0 s** over 5 probes (= the 2 s poll). The table Scan stays only until one pass finds no stray row, then switches off. Not yet tested at 100k items; query cost is independent of table size by construction. |
| 28 | Pipeline subscriptions are not reference-counted at the gateway: `PipelineWsRouter` keeps one subscription per (connection, channel) and one `unsubscribe` drops it, so two hooks on one socket following the same run lose frames when either unmounts. The host now counts `pipeline` subscribes per socket (`useWebSocket.ts`, WS4 `ab5056b4`); other consumers of realtime-modules (`usePipelineRunStatus`, `useDeckReviseStatus`, `useAgentLoopRun`) are still exposed. Count in `PipelineWsRouter` (or `ClientChannels`) instead | §4 | P2 / S | Two subscribes + one unsubscribe from one connection: frames keep arriving; the second unsubscribe stops them (realtime-modules jest). |
| 29 | Deck-revise channel has no last-state replay: a tab that subscribes, reconnects or lands on another gateway replica mid-revise sees nothing until the next phase event, and a lost `completed`/`failed` leaves another tab's `Generating…` up until the 60 s stale mark (the requesting tab settles from its HTTP answer). Serve the latest event per open `requestId` on subscribe (Redis hash with a 60 s TTL, or distributed-core `EventReplay`) | §4, §12 | P2 / S | Reconnect a second tab mid-revise: its filmstrip shows the right phase within 1 s and clears within 1 s of completion. |
| 30 | Deck revision summaries are pulled, not pushed, and capped: the explorer's `vN` hover meta and the table chip come from one `GET /revisions` per deck for the first 12 decks (`MAX_DECK_ROW_SUMMARIES`), and the workbench Details reads once per selection — another tab's save changes neither. Carry `latestRevision {label, slideCount}` on the documents-list record (updated by the revision writer, broadcast as `documentMetaUpdated`) so every row has it and it moves live; this is also NFR §12's `presentation.revision.created` | §8, §12 | P1 / S | Save v5 in tab A: tab B's explorer row reads `v5` on hover and its workbench Details reads 5 revisions within 2 s, for a deck past the 12th row, with 0 extra GETs. |
| 31 | Workbench Activity starts empty after every reload: the `activity:broadcast` feed is live-only in the host (`useActivityBus`, no history), though the gateway answers `getHistory`. Hydrate per-document activity (last N by `documentId`) on open, from a store every gateway replica reads, not the per-process ring | §7, §12 | P2 / S | Reload a document with prior edits: its Activity tab lists them before any new event arrives, identically on either gateway replica. |
| 32 | A page's agent task lives only in the tab that started it: the page composer keeps the `document-agent-edit` runId in React state, so a reload, a second tab, or another person on the page shows no task strip and no workbench task card while the run is writing into the page. Add a per-document run index (`GET /api/documents/:id/runs?active=1`, or a `pipeline:document:<id>` channel the run's start/finish publish on, same relay as deck-revise) and read it with a realtime-modules hook | §4, §12 | P1 / S | Start "/run tighten the agenda" in tab A; tab B on the same page shows the strip with the same phase within 2 s, and after a reload of A the strip comes back. |
| 33 | "Make a deck from this page" is one HTTP request chain (`/api/deck/fixture` → create row → `v1` revision) with no events: a second tab sees nothing, a reload mid-draft loses the task, and the row is created only after the model answers (up to the fixture timeout). Emit `deck:fixture:started|completed|failed {documentId, requestId}` on the Redis pipeline relay beside #24's revise events | §4, §12 | P2 / S | Draft a deck from a page in tab A; tab B's page strip reads "Drafting slides" then "Opened the deck" without polling. |
| 34 | ~~Work-graph step nodes of fast runs stick at `waiting`/`running`: every pipeline bus event reaches run persistence twice ~250 ms apart (seen on `pipeline:all`: two `pipeline.run.started` and two of each step event per run), and the echoed `run:started` rebuilds the run state and re-announces every step as pending after the fast `load` step already finished. Also, steps that finish before `registerTrigger` attaches the plan are never projected (the route now registers first, `e937f2f`)~~ — `a07a3f2` (platform-api) | §4, §11 | P1 / S | **Done (idempotent consumer; root cause of the echo not fixed).** Run persistence drops a BusEvent `id` it has handled (bounded 10k), a second `run:started` for a started run never rebuilds it, and a step's `running` never replaces a terminal state unless newer (a real re-run still shows). Jest in `runPersistenceWorkGraph.test.ts`: same ids redelivered → 0 publishes, 0 puts; id-less late `started` → s1 stays `completed`. The live 3-step deck-revise graph check was not run this pass. dc `EventBus` has no dedupe of its own; the ~250 ms echo is probably the pub/sub self-echo (unconfirmed) — see #38. |
| 34b | ~~Reopened live 2026-09-23 00:41: `deck-revise` run `245cf53c` (frank, `audit-deck-1790063881`) — run row all steps completed, work graph `Save the new revision` stuck `running`, no `load` node~~ — `50fd23f` (platform-api) | §4, §11 | P1 / S | **Done. Root cause: the outbox drainer, not the bus.** #38, #39 and `a07a3f2` were all ruled out: a repro run (`57eb0b3d`) wrote all 14 of its `social-outbox` rows (run + 3 steps × waiting/started/completed + run completed) with distinct event ids, but only 3 were ever `PROCESSED`. Every drainer poll scanned the table from the top and stopped after `MAX_SCAN_PAGES × SCAN_PAGE_SIZE` = 4000 rows examined (`af3cdb4`); the table held 8308 (a day of terminal rows under the TTL), so a row whose ulid hashed past row 4000 sat `UNPROCESSED` for ever — 1406 of them, all since 01:58Z. Which of a run's rows were stranded was down to hash position, hence random missing steps. Fix: the walk keeps its cursor between polls, wraps at the end, and re-reads a page it only partly took, so every row is examined within ⌈table / 4000⌉ polls; lease, conditional status write and the consumer's per-event marker are unchanged (at-least-once into an exactly-once projection on 1 or 2 replicas; #38's single gateway delivery untouched). Jest `workGraphDelivery.test.ts`: a 3-step run through run persistence → real source publisher → drainer, behind 5000 terminal rows, delivers run and every step's started/completed exactly once (fails on the old drainer). **Live:** after the restart the backlog drained 1406 → 0; runs `13fccaf7`, `fc31cd25`, `98ff35e4` project `Read the deck`, `Write the edit`, `Save the new revision` all `completed` — the last within ~4.4 s of the run completing. No backfill was written: the old runs (`245cf53c`, `de8bb7ad`) healed only because their own stranded rows were finally delivered. Note: a curl token without `custom:orgId` gets a run with no organization, which is correctly never projected. |
| 35 | ~~No live pipeline events on the MQ path at all~~ — `75992b4` (platform-api), `97511e07` (gateway) | §4 | P1 / M | **Done.** platform-api's `PipelineEventMqRelay` (`src/pipeline/event-mq-relay.ts`) sends run/step/approval lifecycle and the deck-revise phases to MQ `pipeline-events` (the queue the gateway long-polls; before this it did not exist — `QueueDoesNotExist` at 05:58Z) as the unchanged BusEvent, id included; not tokens, heartbeats, checkpoints or context patches (they stay on Redis). One ordered sender, backlog capped at 1,000 (oldest dropped, counted), never fails a run; the queue is created at start with 1 h retention. `PIPELINE_LIVE_EVENTS_MQ=on|off`, default on when a queue URL is set. Single delivery: the gateway bridge keeps the first copy per BusEvent `id` (`pipeline-bridge/event-dedupe.ts`, last 4,096 ids / 10 min), so MQ + `PIPELINE_USE_REDIS_RELAY=true` is safe. **Measured** (deck-revise run on `audit-deck-1790063881`, WS client on the deck channel + `pipeline:all`): gateway MQ-only → 26 distinct frames, 0 duplicated (run started/completed, 4 step starts/completes, started + 4 phases + completed on the deck channel); MQ + Redis → 30 distinct, 0 duplicated (the 4 extra are `run.checkpoint`, Redis-only by design). Jest: `event-mq-relay.test.ts` (filter, order, one queue ensure, 404 re-ensure, bounded backlog), `pipeline-bridge-dedupe.test.ts`. Not run: 2 platform replicas (each relays its own node-scoped bus, so one MQ message per event is expected, not measured). |
| 36 | ~~Speaker notes (and the whole DeckSpec) inline in every revision of the presentation row~~ — `ebb24ef` + `2564f12` (platform-api) | §8 | P1 / M | **Done.** `ebb24ef` moved non-head specs to `deck-spec-<hash>.json` (`specRef`); `2564f12` moves non-head revisions' slide lists the same way: `deck-slides-<sha256[:40]>.json`, referenced as `slidesRef {key, contentType, sizeBytes, sha256}`; only the head keeps `slides` inline. Content-addressed (an unchanged list is never rewritten); the row-size guard still runs before any blob write; manifests go durable copy → volume → row (the sweeper's 24 h grace covers the gap). Readers resolve through `resolveRevisionSlides` / `withRevisionSlides` (configured store, then durable copy; `null` = named but unreadable): `GET …/revisions`, the slide SVG route, `store.slidePreview`, the work-graph activity reader. Old rows read unchanged and migrate lazily on their next save (no bulk rewrite); the save condition (`size(revisions) = :expectedCount`) is unchanged. Sweeper (#48): opens every manifest a row names and protects its slide blobs and the manifest itself; a missing / unparsable / throwing manifest makes the sweep delete NOTHING. **Measured** (`estimateItemBytes`): jest 40 slides × 1,900-char notes × 20 saves **290,679 → 108,016 B** (~10.3 KB → ~708 B per save); live `audit-nfr36-1790143756` (32 slides, same notes, 20 saves) **90,307 B**, 19 revisions on `slidesRef`, v1/v10/v20 slides + spec + .pptx all 200. Jest: `revisionSlidesManifest.test.ts` + sweeper cases; 195 in `src/deck`, 351 across deck/routes/work-graph. Live run-view check: deck-revise run `0d29ad6a…` (v11, non-head) card renders its slides. **Open:** a permanently lost manifest blocks every sweep until repaired (by design); see #61 for the 40-slide `.pptx` limit. |
| 37 | One deck tab can hold three subscriptions to `pipeline:run:deck-revise:<id>`: the editor's `useDeckReviseStatus` (WS3 `generatingSlideIds`), the workbench's, and WS4's `useDeckAgent`. Correct only because the host counts pipeline subscribes per socket (#28); a consumer without that count loses frames when any one unmounts. Share one subscription per document (a context in the host, or the #28 fix in the gateway) | §2, §4 | P2 / S | A deck tab with editor + workbench + composer open sends one `subscribe` for the channel; closing the workbench keeps the filmstrip's `Generating…` live. |
| 38 | ~~Every pipeline event reached the gateway twice~~ — `90b6b45` (platform-api) | §4, §11 | P1 / S | **Done. Root cause:** with Redis pubsub the dc `EventBus` already publishes each BusEvent on `dcore:topic:pipeline.events.<nodeId>`, and `event-redis-relay` published it again on `dcore:topic:pipeline.events.<type>`; the gateway's `pipeline-relay` pSUBSCRIBEs `dcore:topic:pipeline.events.*` (and unwraps the dc envelope), so it got both — the relay copy later by however long the bus's typed handlers (run persistence's DDB writes) took, the ~250 ms. Fix at the source: the relay stands down when the bus is Redis on the gateway's Redis (`sameRedisTarget`; `PIPELINE_EVENT_RELAY=1` forces it). Run persistence now counts and logs any duplicate it drops (#34's dedupe stays as the net). Redis capture of one deck-revise run, before: 20 bus events, all 20 also on type channels; after: 18 bus + 6 direct `deck.revise.*` frames, **max 1 copy per BusEvent id, one `run:started`**, 0 duplicate-drop warnings. 2 replicas: each bus is on its own nodeId channel (`PUBSUB NUMSUB` = 1), so the gateway hears each replica's events once and replicas never hear each other's bus. |
| 39 | ~~Two writers on one `pipeline-runs` row~~ — `6ddc234` (platform-api) | §4 | P1 / M | **Done.** #38's measurement showed replicas do not share a bus, so the race is not "every replica persists every run"; it is any node writing a row it does not own — a replica whose run was resumed elsewhere, or a state synthesized from a terminal event for an uncached run (unconditional full-row put). `PipelineRunRepository.putOwned`: put only if the row is absent, unowned, claimed for resume by this node, or owned by it with no claim; false → run persistence logs, counts (`ownershipLost`), drops the run and stops writing it. Terminal events carry `sourceNodeId` into the synthesized state. Live on DDB-local, two writers on one row: A writes; B racing → refused; B claims for resume → A refused, B writes; the row is never clobbered. A real deck-revise run still persists (`completed`, owner = this node). Jest `runOwnership.test.ts` (two services, one table). |
| 40 | Middleware follow-ups from #25: revocation on another replica is not pushed to open streams (next check only); `POST /api/__mock/reset` does not clear the shared registry; Tiltfile does not set the registry env (works via the DDB-local default); probe box `nfr25-probe-box` left registered | §4 | P2 / S | Revoke on B closes A's open stream within 2 s; mock reset leaves no box resolvable. |
| 41 | ~~Only a document's owner or an editor can change it (revise-run, revise, revision save, the deck-revise run)~~ — `0ad794d` (platform-api) | §10 | P0 / S | **Done.** New PDP policy `document:edit` (`PA/lib/authorize.ts`): owner = row `createdBy` or a user in row `editors`; `viewers` and strangers 403; a row with no readable owner denies. `PA/deck/documentEditAccess.ts` is the one check used by `POST /api/deck/revise-run` (403 before the requestId claim or a run), `POST /api/deck/revise` with a `documentId` (403 before the model or any channel event), `POST /api/documents/:id/revisions` (403 before rendering; a scoped grant is still checked by its own middleware), and the `deck-revise` run's load step (before model time) and write step (at write time, with the run's requester, so a queued run cannot write after access is revoked) — both fail the run with `code: 'forbidden'`. Jest: owner/editor/viewer/stranger matrix on the unit, both routes and the pipeline (incl. revocation mid-run → no append); 434 pass. Live (2026-09-23, frank → connor's `audit-deck-2355`): revise-run 403, revisions POST 403, revise 403; head stayed v11, no run, 3 refusal log lines. Not covered: the `/deck` generation step (`DeckStepHandler`) still writes into an existing presentation id from its run context as the run's requester (#47). |
| 47 | ~~The `/deck` generation step appended a revision to whatever presentation its run context named, as the requester, without #41's owner/editor check~~ — `df63351` (platform-api) | §10 | P1 / S | **Done.** `/deck`'s `prepare` answers 403 `{code:'forbidden', documentId}` before the run starts when the named presentation is not the caller's to edit (`assertCanEditDocument`); the `deck` step re-checks at write time and fails `deck forbidden: …` (one attempt, nothing written; a row it cannot read fails closed). Chose refusal over the row's "file as new" idea: the coordinator asked for 403 parity with #41. **Found on the way (fixed in the same commit):** the run context IS the trigger payload, so any caller of `POST /pipelines/:id/runs` (inline definitions allowed) could set `requestedBy` to the deck's owner and pass #41's and #47's checks; the manual-trigger, replay, webhook and automation-run routes now pin `requestedBy`/`trigger.requestedBy` to the verified caller (`pinRequester`). Jest: owner/editor revise, viewer/stranger/no-requester refused with no write, prepare 403 matrix, pinning. **Live:** frank `/deck` on connor's `audit-nfr-race-1790128431` → 403 forbidden; frank's inline deck run claiming `requestedBy: dev-connor` → log `pinned to the caller`, run `faa5921f` failed `deck forbidden` (role stranger) in 1 attempt; 15 revisions before and after. |
| 42 | ~~A run card posted into a DM by the pipeline (`postChatMessage` as `agent:pipeline`, when `clientPostsCard` is false) is refused by the same DM gate and swallowed as a 2 s timeout ("could not post the run card"). Post as the requester (`kind: 'person'`) or have the gateway admit a service identity per run, and recognise error frames like `readChatHistory` now does~~ — `971cb0e` (platform-api) | §4, §10 | P2 / S | **Done (unit-tested; not run live — it would post into the real connor/frank DM).** On a `chat:dm:a:b` channel the card is posted as the requester (the gate `ChatService._checkDmMembership` admits only the two members, no service bypass); any chat error frame now throws `ChatRefusedError` with the gateway reason in < 100 ms, a missing ack throws a timeout instead of counting the card as posted, and `/summarize` `/diagram` `/search` put `cardError`/`cardErrorCode` on the step output. Open: a refusal on the dispatcher path (`postCard: true`) is only logged. |
| 43 | ~~A revision preview costs 1.8–2.9 s even when its activity build is scoped (#13): `getGraph` + `authorizeWorkCapability` per handle~~ — `cb3b782` (platform-api), `83c229d4` (host) | §3, §12, §13 | P1 / S | **Done.** A preview authorizes only the decks its handles name (plus the changes that edited them and the runs that produced them) through the SAME day pass as the graph (`authorizeDay`: same grants, adapters, `filterForViewer`; narrowing drops targets, never allows one), then the revision listing and `view-document` as before. `POST /work-graph/previews/batch` (≤ 60 handles, one pass, per-handle `ok`/`unavailable`/`denied`/`authorization-unavailable`); the host asks 6 then 24 per batch. `GET /previews/:handle` carries a strong ETag (sha256 of the bytes) and `private, max-age=86400, immutable`; `If-None-Match` is answered 304 only after re-authorizing. `Server-Timing: load, acl, authorize, activity, bytes`. Live as frank, 45 handles serial: frank's 09-22 day p50 274 → 90 ms, connor's 09-22 167 → 92 ms, connor's today 151 → 68 ms; 45 handles in 3 concurrent batches 0.28 s (was 14.6 s serial). Pausing the share: single and batch 404 at once; resumed: 200. Remaining: a `runId` GSI on `pipeline-runs` (see §13 addendum). |
| 44 | Gateway presence is ONE entry per socket and every `presence:set` replaces it whole (status, metadata, `channels`). The app's chat presence (`general`) and a deck's `doc:<id>` presence therefore removed each other on every set, and a peer on a dropped channel was never told (the set is broadcast to the NEW channels only). Fixed client-side: realtime-modules 0.82.0 `presenceEntry.ts` (joins refcounted, frames carry the union of channels + merged metadata, leave = a `set` naming `_left` then one without the channel); the host chat hook sends through it (`f57fdb88`) | §6 | P1 / S | **Done (`61a1d50d`, `f57fdb88`).** Live: connor editing and frank reading audit-deck-2355, each sees the other in the byline, frank's slide marks connor's thumb, jump and follow move the stage. Gateway server unchanged (its rtm pin is older; the change is client-only). Open: a second chat-channel writer outside the library would reintroduce it — grep for raw `service: 'presence'` frames. |
| 45 | ~~Presence on 2 gateway replicas was code-confirmed, not live-tested~~ — live-tested 2026-09-23; one failure found and fixed: `23beeeaa` | §6, §9 | P2 / S | **Done.** Gateway scaled 1 → 2, frank@A / connor@B by `bearer-token-v1` sockets on per-pod port-forwards. Live updates across pods: join 2–3 ms, slide change B→A 2–4 ms and A→B 2–4 ms, deck-only leave 2–4 ms (chat presence kept), socket close → `offline` update on A 3–8 ms. **Failure:** a fresh subscriber on A got a snapshot WITHOUT connor@B on `general` and on the deck (also with a 2 s delay) — the dc CRDT presence registry was never replicated (pods are separate size-1 dc facades; only Redis is shared), so the union was pod-local. **Fix:** dc `RedisPubSubManager` + `EntityRegistrySyncAdapter` over a local-writes-only view (no echo). After: A's snapshot lists connor@B on both channels; after his deck-only leave `general` keeps him and the deck drops him (realtime-modules 0.82.0 shared entry holds across pods). Removal from a fresh snapshot: socket close 5.8 s; pod B force-deleted 91 s (= the 90 s stale threshold). Gaps → #51, #52. |
| 46 | A composer edit whose run resumed after a pod swap reported `5 slides changed of 6` for a one-bullet edit (run `a7eb07d5`, v14 → v15; the saved spec differed only in slide 2's bullets): `changedSlides` compared `JSON.stringify` strings, which depend on key order | §5 | P2 / XS | **Done (`ec52c03`, platform-api):** sorted-key comparison + test. The run itself survived the swap ("Resumed from a previous failure", v15 written once). |
| 48 | ~~Slide and spec blobs are shared by content (#4): one `deck-svg-<hash>.svg` backs every revision and every deck with that markup; a sweeper must not delete by per-revision key. Refused (#4 guard) and raced saves leave `.pptx` blobs~~ — `3aa7d64` (platform-api) | §7 | P1 / S | **Done.** **Mark-and-sweep with a 24 h grace**, not reference counts: a counter cannot share a transaction with the row write (and the fs store has none), so a save that dies between its blobs and its row would leave a count wrong forever, across unrelated decks that share a slide. The sweep lists candidate blobs FIRST, then scans the live presentation rows (every revision's slide keys, `specRef`, `.pptx` key), then deletes only blobs that no row names, are older than the grace, and are unchanged since they were listed (conditional delete; the grace covers a save whose blobs land before its row). Hourly, on one replica under the sweep-leader lease (`a07a3f2`); two overlapping replicas are still safe because every delete is conditional. Refuses to delete anything when the row scan finds zero presentations (a prefix mistake); `DECK_BLOB_SWEEP=off` disables it. A refused save now runs the row-size guard BEFORE writing its `.pptx` (leaves none); a raced loser's `.pptx` is named by no row and goes in the first sweep after the grace (not deleted inline: after a timeout the row write may have landed). Jest `blobSweeper.test.ts` 12: a slide shared by two decks survives deleting one + a sweep; young unreferenced kept; old unreferenced swept from both stores; rewritten-during-sweep kept; refused save leaves no `.pptx`; raced `.pptx` swept. 62 suites / 760 tests green. **Open:** no document-delete route exists yet (the deleted-deck case is a removed row in jest); the fs store's delete is check-then-delete (the DDB copy's conditional delete is the real guard; reads fall back to it). |
| 49 | Rows written before #4 still carry every old revision's SVG inline (`audit-deck-2355` 216.9 KB at v12); new saves add ~2.3 KB each, so they are safe for ~70 more saves but never shrink. A lossless backfill (inline SVG → content blob in the durable copy, then drop it from the row) on the next save would reclaim ~95% | §8 | P2 / S | After one save, `audit-deck-2355` is < 40 KB and every old slide still renders. |
| 50 | ~~The platform pod's cluster `nodeId` changed across a restart (`f11cb8e4…` → `44151fc6…`)~~ — no code change; the choice is documented | §4, §7 | P1 / S | **Done (decision + evidence).** The id is read-or-created by dc `loadOrCreateNodeId` at `/tmp/platform-api-node-identity` in the container filesystem, so every PROCESS restart keeps it: this pod logged `Stable identity loaded … nodeId=44151fc6…` on all 31 restarts since 04:24 (live_update, crashes), one id throughout. The change the row saw was the pod being REPLACED at 04:24 (new container, new file). Kept that way on purpose: a Deployment has no stable per-replica key, and a shared hostPath would hand two replicas the same id — worse than a new one. Ownership across a replacement rides the lease, not the id: #26's liveness lease (`nodeId@bootedAt`) expires, the orphan scan marks the run `interrupted`, and DC-25 `resumeInterruptedRuns` claims it conditionally and resumes from the row's checkpoint (row 46's "Resumed from a previous failure"). If a stable per-replica id is ever needed: a StatefulSet ordinal, not a volume. Gap: the pipeline WAL also lives in `/tmp` (lost on replacement; the DDB checkpoint is the durable copy) → #55. |
| 51 | ~~A killed gateway pod's viewers stay in the live rosters of clients on the other pod until the 90 s stale threshold~~ — `7001b6a9` | §9 | P2 / S | **Done.** distributed-core's `PubSubHeartbeatSource` publishes each pod's heartbeat on Redis every 500 ms into a dc `FailureDetector` over a standalone `MembershipTable` (the pods are size-1 facades with no gossip membership): ALIVE → SUSPECT at 1.5 s (removes nothing) → DEAD at 2.5 s (`WSG_PRESENCE_PEER_{HEARTBEAT,SUSPECT,DEAD}_MS`). On DEAD each survivor deletes the peer's `presence:*` registry entries at the entry's own version/author (a partitioned peer's next write wins again) and sends `offline` to its OWN sockets only (each survivor reaches the same verdict; a cluster send would repeat it per pod). A peer seen for the first time or back from DEAD triggers a resync (`wsg-presence-resync`): every pod re-writes the entries it owns, so a booting pod and a healed partition converge. **Live, 2 pods:** SIGKILL of B's node process → gone from A's snapshot 2.73 s, live `offline` 2.71 s (was 91 s); `kubectl delete --force --grace-period=0` → 5.5 s from the command, ~3 s of it the kubelet running the 10 s `preStop` sleep while B still heartbeats; SIGSTOP B 2 s → never dropped; SIGSTOP 5 s → dropped at 2.1 s, back 0.2 s after SIGCONT. Jest: `test/cluster/presence-peer-failure.test.ts` (kill, blip, partition heal, new pod, local-only offline). Gap: a live subscriber on A gets `offline` at the drop but no `online` when a healed peer re-announces (the snapshot is right; the live roster waits for the viewer's next move). |
| 52 | ~~A socket close takes ~5.8 s to leave a fresh snapshot on the other pod~~ — `7001b6a9` | §9 | P3 / XS | **Done.** `onClientDisconnect` releases the registry entry at close (after the `offline` shadow-write); the local map keeps the library's disconnect delay and its timer's release is a no-op retry. Live, 2 pods, 3 runs: gone from the other pod's snapshot 71–73 ms (was 5.8 s); live `offline` 4–6 ms. |
| 53 | The gateway still publishes `pipeline` source events (`sourceHooks.attachPipelineBridge`) that platform-api always refuses (`producer-or-source-mismatch`: the pipeline source is the platform's since `3f04dd9`/runPersistence). `3c7ed595` stopped the damage (a refused row is dropped after 1 attempt; before, each replica resent it every second for 24 h — 4 probe runs made ~705 ingest 403s/min on 2 replicas, and 25 such rows would have stalled every chat/document source event behind the partition head). Left for the pipeline-projection owner: stop producing them at the gateway | §4, §11 | P2 / XS | A WS-triggered run produces no ingest 403. |
| 54 | ~~Both gateway replicas drain the same work-graph source outbox partition with no claim~~ — `288beffd` | §4, §5 | P3 / S | **Done.** The platform's `social-outbox` drainer was already single (`OUTBOX_LOCK#drainer` lease, #56); the gateway's was not. The gateway outbox is one reserved partition of `chat-messages` and a retry buffer (put, sent inline, deleted), so one drainer suffices — sharding it would add leases without adding throughput. Now a distributed-core `LeasedKVLock` (`work-graph/outboxDrainLease.ts`) over a conditional-write `LeaseStore` on a second reserved partition (`__active_now_work_graph_outbox_lease__`; no new table or GSI), TTL 15 s; non-holders only publish inline; drains no longer stack behind a slow platform (in-flight guard). Jest `outbox-drain-lease.test.ts`: 2 contenders, 1 retained row → 5 attempts in 5 ticks fleet-wide (was 10); released → taken over next tick; a dead holder replaced after its TTL, not before. **Live, 2 gateway replicas:** one lease owner; holder force-deleted at 06:01:12, its lease ran out and a survivor held it at 06:01:28 (16 s). Replicas restored to 1. |
| 55 | ~~The platform's pipeline WAL lives in the container filesystem; nothing says what a restart recovers from~~ — `cc13cc9` (platform-api) | §7 | P3 / XS | **Done, as a decision + boot log.** No persistent volume: the bus WAL is node-local and only restores the bus version counter and `getHistory` replay. A per-pod RWO volume would need a StatefulSet and still could not hand a dead pod's runs to another replica. Runs recover from the DynamoDB run checkpoint through the cluster sweeper (orphan-scan + conditional resume claim, #26/#39/#50) on whichever replica holds the sweep lease. Boot now logs `pipeline recovery: fresh|carried|disabled` with the WAL size, naming the DynamoDB checkpoint as the run source (the old line claimed "pipeline state will survive restart"). Seen live: `walState: carried, walBytes: 68556` after an in-pod restart. **Proved:** deck-revise run `0d29ad6a` on `audit-deck-1790063881`, pod force-replaced 1.5 s in (`--grace-period=0 --force`); the new pod's sweep marked it interrupted at 49 s (30 s liveness TTL + 60 s sweep), resumed it from checkpoint (`frontier: load`, `resumeCount 1`, `claimLost 0`) and it completed at 61 s with exactly one new revision (v10 → v11). A graceful delete (run `1705815f`) finished on the terminating pod inside its 30 s grace: one revision (v9 → v10). |
| 56 | ~~The `social-outbox` drainer is still O(table size) per full pass after 34b (processed rows are kept ~a day)~~ — `614a699`, `66310cb`, `7e45530` (platform-api), `1f4b2004` (local table definitions) | §2, §5 | P1 / S | **Done.** Where state lives: every UNPROCESSED row carries `pendingShard` P0..P3 (last ulid char mod 4), set by all three writers (publishDurable, publishWithOutbox, the room-join transaction); the PROCESSED/FAILED conditional write REMOVEs it in the same UpdateItem, so the sparse `pending-index` (pendingShard HASH, outboxId RANGE, ALL) is exactly the backlog. How it is consumed: one drainer at a time (the unchanged `OUTBOX_LOCK#drainer` lease), four shard Queries per poll in ulid order, a batch of 25; row-level `#status = :unprocessed` conditions and the consumer's per-event marker unchanged, so 2+ replicas still give at-least-once into an idempotent projection. A listed row that is already terminal (index lag, or written by the new build and processed by the old one — 70 live) has its shard dropped, so it cannot fill a shard's page ahead of real work. Migration: boot adds the index with one additive UpdateTable (never drop/recreate; `status-index` kept); the drainer walks the table until DescribeTable says ACTIVE; rows written without a shard (an older pod mid-rollout) are adopted by a walk that switches off after one clean lap per process. TTL: processed/failed rows already carried a 24 h `ttl` and TTL is ENABLED; nothing bulk-deleted. **Measured** (9.5k rows, DDB-local consumed capacity): idle poll 592.5 RCU → 4 empty Queries (0 locally, 2 RCU on AWS); a stray lap 1,412 RCU once per process start. Write → PROCESSED, 15 min before: p50 4.5 s, p90 11.2 s, max 71 s; after, 157 rows: p50 2.6 s, p90 4.6 s, max 4.8 s. Jest `workGraphDelivery.test.ts`: a run behind 8,000 processed rows delivered with zero table reads after the stray check (fails on the old drainer); an unsharded stray adopted and delivered once; 200 terminal-but-sharded rows do not starve a run. |
| 57 | Adding a GSI to an existing table on DynamoDB Local (UpdateTable) can leave it `CREATING` without the SQLite column; from then EVERY write to that table fails `InternalFailure` (`no column named indexKey_N`) until DDB-local restarts. Hit live 2026-09-23 ~05:18–05:27Z on `social-outbox` (`pending-index`) and `pipeline-runs` (`runId-index`); a container restart (emptyDir kept) made both ACTIVE. Boot-time `ensure*Index` helpers (platform `ensureOutboxPendingIndex`, `ensureWorkGraphTable`) and `init-dynamodb.sh add_gsi` can all trigger it. Real DynamoDB backfills online and is not affected | §7 | P2 / S | A new index on a populated local table either reaches ACTIVE with writes working, or the tool refuses/warns and says to restart DDB-local; a runbook line exists. |
| 58 | ~~With the Redis relay on and N gateway replicas, every replica re-broadcast every pipeline event cluster-wide~~ — `35751d6d` | §4, §9 | P2 / S | **Done.** Measured first: 2 pods, one client per pod on `pipeline:run:deck-revise:audit-deck-1790063881` + `pipeline:all`, one revise → 20 frames per client, 10 distinct, every one twice (deck channel included). Once the relay has pattern-subscribed, the bridge delivers to this pod's own sockets only (`messageRouter.broadcastToLocalChannel`); the MQ copy on the consuming pod is still deduped by event id (#35); MQ-only gateways (relay off) keep cluster delivery. After: 10 frames per client, 0 duplicated (2 live runs). Jest `pipeline-bridge-replica-fanout.test.ts` (3 relay replicas, the old duplication, MQ + Redis mix, MQ-only). Work-graph streams were already per-pod (one Redis signal subscription, per-socket send). Gap: with MQ only and 2+ replicas, the run-lifecycle work event is published only by the pod that started the run (`pipelineRuns` is a per-process map), and MQ may hand the event to the other pod (`run-not-attributed`) — measured and fixed in #63. |
| 59 | ~~A run lost with its pod waits 49 s to resume (30 s liveness TTL, then the 60 s sweep interval)~~ — `1cf40f1` (platform-api) | §7 | P3 / S | **Done.** The liveness and sweep-leader leases (dc `LeasedKVLock`) default to 10 s (`PLATFORM_REPLICA_LEASE_TTL_MS`; renewed every ~3.3 s, so three missed renewals before a peer may act); a non-leader retries the leader claim every third of a TTL and sweeps the moment it wins; the orphan scan records when each live owner's lease lapses (`ownerLiveness` → `recheckAt`) and asks the sweeper to run that one task then (`ClusterSweeper.wakeAt`). Nothing resumes while the owner's lease is live; a resumed run takes the row with an owner-conditioned write (#39), so a slow-but-alive former owner's later writes are refused. **Measured** (deck-revise run on `audit-deck-1790063881`, platform pod force-deleted 1.5 s in, during `propose`): resumed **15.6 s / 17.3 s** after the delete (was 49 s), completed **29.7 s / 32.5 s** (was 61 s), exactly one new revision each (v14 → v15, v15 → v16). Timeline: new pod listening +5.6 s, leadership +11.4 s (old leader lease lapsed), first scan saw the owner live and woke at its expiry, resumed +15.4 s. Jest: `replicaLiveness.test.ts` (10 s default, `recheckAt`, `wakeAt` runs only the named task and only the earliest wake, follower claims within a third of a TTL of the dead leader's lapse). **Not used:** the platform's opt-in dc `FailureDetector` bridge (`PIPELINE_FD_BRIDGE_ENABLED`) — the lease is the fence that prevents double execution, so the detector could only move the wake, not the resume. **Found on the way → #65** (stale Tilt image). Not run: 2 platform replicas (the survivor path is the same code minus the boot). |
| 60 | ~~A fresh pod's bus version counter restarts at 0, so a resumed run's frames reuse `(step, seq)` pairs the client already saw~~ — `a0bdcce1` | §7 | P3 / XS | **Done.** Pipeline frames carry `eventId` (the BusEvent id — unique across incarnations, stable across a replay of the same event; declared on the `pipeline:event` frame schema); `EventStreamContext` dedupes on it when present, synthetic/local events keep the `(run, step, seq)` key (its replay contract is unchanged). **Measured** in the second #59 run: seq 13–22 before the delete, 1–12 after (two platform node ids), 22/22 frames with 22 distinct event ids; no `(step, seq)` collision that time, but nothing prevented one. Jest `pipeline-mq-cluster-fanout.test.ts` (frame carries the id), `pipeline-bridge.test.js` (mapper shape); vitest `contexts.test.tsx` (same seq, new id → both fire; same id twice → one). |
| 61 | ~~A 40-slide deck with ~1,900-char notes renders a ~428 KB `.pptx`, over the DDB durable copy's 350 KB item budget: the save failed with a generic 500~~ — `d6675f6` (platform-api) | §7 | P1 / S | **Done, chunked.** `ChunkedBlobStore` (`src/deck/chunkedBlobStore.ts`) wraps every DynamoDB blob store the deck path uses (the durable mirror, a DDB primary, the sweeper's stores): a body over one item is written as ≤ 320 KB parts FIRST, then a small head item naming them with sha256; reads reassemble and verify (a missing or altered part reads as absent, so callers fall through as for any missing copy); sweeper listing hides parts and deleting a head deletes its parts. Chose chunking over "primary only for big blobs" because the primary is a hostPath that goes with the node and is not shared by 2 replicas — the DynamoDB copy is the durable one. Over **8 MB** the save is a **413** with a sentence ("… nothing was saved. Shorten the speaker notes, remove images or split the deck.") before any blob or row write. **Measured:** `audit-nfr61-1790147230`, 40 slides × 1,900-char notes, v1 + v2 saved 201 (587 / 485 ms), `.pptx` 428,349 B served for both; durable copy = 522 B head + 2 parts, reassembled byte-equal. Jest `chunkedBlobStore.test.ts` (7: passthrough, parts-before-head, round trip, altered part → absent, sweep hides/deletes parts, 413 writes nothing, served from the durable copy after the volume is lost), `slideDurability.test.ts` updated. Not run live: the 413 (a zipped `.pptx` of text does not reach 8 MB). |
| 62 | ~~Activity pane sweep leftovers (card `aria-label` "completed" under "v5 generating"; reference chip invisible in the idle composer; lightbox "1 / 1"; seeded run steps "unknown" and a start time differing from the card)~~ — ui-components 2.373.2 `cfb9d0f2`, host `82b9ad10`, platform-api `378df86` | §3 | P3 / XS | **Done.** `WorkActivityNode` names the card from the state it renders (a generating/failed pending revision outranks the run status; no green ready border while generating); `RichChatComposer collapseWhenIdle` shows references in the one-row idle composer (attachment/draft/pending command still expand it); the lightbox takes every slide preview of the shown revision from the already-batched preview cache (no extra fetch; the lightbox's revision joins the fetched set) and pages them; `StepThread` titles a step with no definition node by its id; `buildWorkActivity` takes a run node's `startedAt` from the run record (a re-published "started" event had stamped seed time). Seed data: existing rows untouched; the seed now writes `definition {name, nodes}` only when the row is absent. Live as frank/connor: `Sprint review, v5 generating`; lightbox `1 / 8` → `3 / 8`; DM idle composer 42 px with the chip; run page `1. Slides / 2. Charts / 3. Files`. |
| 63 | ~~MQ only (Redis relay off) with 2+ gateway replicas: each pipeline event reached only the replica MQ handed it to; frames still reached every subscriber (cluster send), but the run's lifecycle hook ran on that replica only, which could not attribute a run another replica accepted~~ — `47ee48bf` | §4 | P2 / S | **Done.** Measured first (2 pods, `PIPELINE_USE_REDIS_RELAY=false`, one client per pod on the deck channel + `pipeline:all`, a WS-triggered run on pod A then a deck revise): frames 10 / 10 per client, 0 duplicated, but both lifecycle events of pod A's run landed on pod B (`run-not-attributed` ×2) and A never saw them. The consuming replica now republishes each MQ event once on a dc `RedisPubSubManager` topic (`gateway:pipeline-mq-fanout`, own publishes ignored by `publisherNodeId`); every replica emits it locally and delivers to its own sockets (`deliveryScope: 'local'`), deduped by event id (#35). `PIPELINE_MQ_CLUSTER_FANOUT=off` restores the old path. Chose republish over routing subscriptions to owner pods: every bridge consumer (frames, the run ledger, metrics) needs the event, not only the socket fan-out, and it is the same shape as the relay path (#58). **After:** MQ-only 14 / 14 frames per client, 0 duplicated, owner pod handles the run; MQ + Redis 15 / 15, 0 duplicated (#58 unchanged). Jest `pipeline-mq-cluster-fanout.test.ts` (3 replicas MQ-only, MQ + relay + fan-out collapse to one, self-publish ignored, the old gap, publish failure keeps local delivery). Replicas restored to 1, relay env override removed. **→ #64.** |
| 64 | The gateway publishes a `pipeline` work event for each run it accepted, and platform-api refuses every one: `pipeline` is a platform-api-only source (`workGraphProducersFor`, 403 `producer-or-source-mismatch`), and the gateway sends `attempt: 0` where the schema's minimum is 1. Two wasted HTTP calls and two `delivery-failed` error logs per run on the owner replica, plus `run-not-attributed` error logs on every other replica (seen on both transports in #63's runs) | §4, §11 | P3 / XS | The gateway no longer publishes `pipeline` work events (platform-api is the producer), or demotes them to debug; zero `work graph source transition denied` lines per run. |
| 65 | Tilt's platform-api image lagged the live-updated code by hours (it predated `cc13cc9`): a fresh pod booted the old build — 30 s lease, 60 s sweep, old WAL log line — until live_update resynced and restarted the process ~35 s later. Any pod replacement (the crash-recovery path) ran stale code; the first #59 measurement read 42 s because of it. `tilt trigger wsg-realtime-examples-platform-api` rebuilt the image | §7, deployability | P2 / XS | A pod replacement boots the committed code (image rebuilt on commit, or a boot check that warns when `dist/` is older than the synced source). |
