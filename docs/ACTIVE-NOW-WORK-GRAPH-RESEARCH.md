# Active now: shared work graph

Research date: 2026-09-19. This is an implementation proposal, not a claim that the feature ships today. The request is to research the full experience; no application behavior was changed for this report.

An independent GPT-6 Astra agent using ultra reasoning inspected the compute and graph foundations. Its detailed source/API findings are preserved in [the compute research appendix](ACTIVE-NOW-COMPUTE-RESEARCH.md).

Inspected baselines: realtime-examples `54d27d92`, ui-components `3b0a7e57`, aws-agentcore `818b6ba`, platform-api `828f84a`, realtime-modules `27c66b2`. The frontend declares realtime-modules pin `df2b0aff9b708cc08d46d9cffe28d58175d4e049`; the gateway declares `08771183e29b6a560912a66328879c9e442518be`. Library checkout findings need verification against each installed consumer artifact before implementation.

Audit revision: 2026-09-19, against realtime-examples `69eac3bf` and the same sibling HEADs. AWS AgentCore has uncommitted changes, including authorization and dependency files; its working files were inspected without modifying them. Its commit alone does not reproduce the inspected state. Before implementation, freeze the exact source/dependency revisions through coordinator task C0 below. The appendix preserves the original research; where terminology or defaults differ, this revised plan governs.

### Audit findings resolved in this revision

- Split voluntary sharing grants from actual work sessions; pausing disclosure must not stop a terminal or erase work history.
- Specify pause, stop, expiry, historical access, and source-unavailable behavior instead of leaving workers to choose incompatible defaults.
- Standardize the panel kind as `work-graph` and the new API namespace as `/api/work-graph`. AWS AgentCore already mounts a separate `/api/work` queue router in `middleware/src/index.ts`.
- Assign one durable backend owner and separate internal source records from viewer payloads. Add the missing rail-summary and node/edge detail operations.
- Require a consistent snapshot/delta boundary, atomic revocation, and viewer-bound cursors; a sequence number alone does not solve reconnect races.
- Append bounded implementation tasks with exclusive files, dependencies, tests, and separate coordinator integration gates. These tasks are queued, not implemented.

## Product contract

Keep the **Active now** label. Presence answers whether someone is online; voluntary work sharing answers what they want others to see and collaborate on. Do not infer that being connected, opening a tab, or emitting terminal output proves someone is working.

1. A person chooses **Share what I'm working on**, an audience, selected resources, and an expiration. They can pause or stop sharing and preview the graph as a viewer.
2. Their tile gains a distinct sharing pulse and an accessible text status. Ordinary presence and call indicators remain independent. Reduced-motion users receive a static sharing marker.
3. Clicking a sharing person's tile opens their work graph beside the conversation with that person. Keep a direct Message action. When entering from a different conversation, make the destination explicit and preserve any draft. A non-sharing person's tile retains the current messaging behavior.
4. The graph shows the selected person's day: projects, work sessions, terminals, agents/runs, document edits, conversations, meetings, and transcripts. Group repeated activity into meaningful work units; do not render one node per keystroke or event.
5. Nodes and relationships carry statuses and times. For example, a project connects to two terminals; each terminal hosts an agent run; one run produces a document. A meeting links to its transcript and resulting task only when that relationship is known.
6. Select a node **or an edge** to inspect it, open the authorized source, reference it in a chat draft, or request collaboration. Sending the message remains an explicit action.
7. The same graph supports chat split view and a full-page view, preserving person, date, selection, and zoom. Full page is a viewing choice; it must not remove the split experience.
8. Sharing controls apply to individual nodes and relationships. Viewing a graph never grants terminal control, document editing, meeting access, or transcript access.

## Existing integration points and gaps

Paths in this table are relative to `/Users/dev/Projects`.

| Area | Evidence | Reuse and missing work |
| --- | --- | --- |
| Active now | `realtime-examples/frontend/src/pages/MessagesPage.tsx`, `activeNow` memo and `rail-active-now` | Currently filters online people, adds call state, and selects a DM. Add server-filtered sharing summaries and work-graph selection. Keep the label. |
| Person tiles | `ui-components/src/components/social/ActivePeopleGrid.tsx` | Has activity text/glyph, presence, and call ring. Add a separate sharing state and reduced-motion pulse; do not overload `inCall`. |
| Split panel registry | `realtime-examples/frontend/src/chat/sidePanels.tsx` | Already registers document, graph, run, and pipeline bodies. Add a `work-graph` renderer and stable URL reference rather than another bespoke split shell. |
| Expanded panel | `realtime-examples/frontend/src/pages/MessagesPage.tsx`, `sidePanelIsWhiteboard`, `boardExpanded` | Expand/restore currently depends on whiteboard kind. Generalize panel capability/state for work graphs and preserve existing whiteboard behavior. |
| Small graph viewer | `ui-components/src/components/graph/NodeGraph.tsx`, `types.ts`, `graphPanelRenderer.tsx` | SVG pan/zoom, deterministic layouts, selectable keyboard-accessible nodes. Current edges lack IDs, selection, status, and timestamps; animation is deliberately absent. Existing graph support alone does not satisfy the request. |
| Panel data extension | `platform-api/src/chat/chatPanelProviders.ts`, `routes/chatPanels.ts` | Providers receive a user ID. Existing route falls back to run context when a provider returns null. A protected work graph should use a dedicated authorized endpoint; denied work requests must not fall through into generic run lookup. |
| Activity input | `realtime-examples/frontend/src/hooks/useActivityBus.ts`, `src/realtime-fanout/activity/GatewayActivityService.ts`, `activity/adapters/RedisActivityHistoryStore.ts` | Existing shared broadcast and capped, expiring history can inform event integration, but cannot be the private per-person daily graph store or transport. |
| Document and pipeline activity | `realtime-examples/frontend/src/components/doc-editor/useRoomActivityNotices.ts`, `components/pipelines/hooks/usePipelineActivityRelay.ts` | Existing UI events show useful vocabulary. Browser relays are incomplete when a browser is closed and should not establish authoritative edits/run provenance. Add server-side source adapters. |
| Recording access | `platform-api/src/routes/recordings.ts`, `lib/authorize.ts` | Existing recording routes consult access policies and return transcript processing state. Reuse those resource decisions; graph sharing is an additional gate, not a bypass. |
| Chat sharing | `realtime-examples/frontend/src/hooks/useShareToRoom.ts`, `useDocumentShare.ts` | Existing explicit share/send flows and persisted message metadata offer integration points. Add a typed work reference whose preview resolves under each reader's current access. |

### Supporting-project reuse map

The implementation spans the existing projects on disk. Workers must inspect the relevant producer and its installed consumer pin before adding a replacement. Local checkout availability does not mean the running application uses that checkout. The following additional projects were inspected for this revision; this table identifies reusable seams, not a claim that every current deployment enables them.

| Supporting project | Existing evidence | Required reuse / boundary |
| --- | --- | --- |
| `event-catalog` | `src/registry/types.ts`, `src/registry/schema-compat.ts`; current consumers declare events in `realtime-examples/src/observability/gateway-event-declarations.ts` and `platform-api/src/lib/event-catalog.ts` | Register versioned work events through the existing catalog/manifest system. Do not build a second event registry or broker. Separate durable lifecycle events from ephemeral live signals. |
| `message-queue` | `README.md`, existing platform-api activity consumer and pipeline event dispatcher | Reuse durable delivery, retry, and dead-letter infrastructure. Verify the deployed store is durable; the queue also supports an in-memory default. Give the projector its own fan-out subscription/queue where required: another consumer on an existing queue can steal events from its current consumer. Still make projection idempotent. |
| `distributed-core` | `src/index.ts` exports leases, registries, admission/rate-limit primitives | Reuse existing concurrency, lease, cache, and rate-limit primitives through current stack adapters; no independent process-local ownership map for shared state. Check the installed version before adopting an export. |
| `service-runtime` | `src/service-auth.ts`, `src/auth/verify-jwt.ts`, `src/context/request-context.ts` | Reuse service authentication, browser JWT verification, context, and logging. A service credential authenticates the producer; it does not by itself authorize any asserted actor/resource. Do not invent another token format. |
| `pipeline-runtime` | `src/bridge-types.ts`, `src/types/pipeline-execution.ts` | Use canonical pipeline/run types and the in-process bridge. Do not duplicate run enums or introduce a separate pipeline worker service for this feature. |
| `managed-nosql-store` | `README.md`, `src/store/ItemStoreAdapter.ts` | Existing DynamoDB-compatible backing option. Keep platform-api repository adapters on the established SDK/store interface; test the selected backend's conditional writes/transactions. No new graph database or storage-server rewrite is required. |
| `live-video-streaming` | `src/event-declarations.js`; platform-api `src/recordings/recordingPipelines.ts` and recording routes | Use call/recording lifecycle and the existing transcript-ready integration. Attendance, recording availability, and transcript access are separate facts. Do not duplicate media capture or transcription. |
| `platform-api` existing infrastructure | `src/services/activity-consumer.ts`, `src/services/pipeline-event-dispatcher.ts`, `src/services/outbox-drainer.ts` | Reuse repository, consumer, and reliable-publish conventions. Audit whether a source needs an outbox or reconciliation to close a write/publish crash gap; an in-process emitter alone is not durable evidence. |

`ui-components`, `realtime-modules`, and `aws-agentcore` remain the presentation, realtime-contract, and compute-domain owners described above. No blanket dependency upgrade or changes to every sibling repo are implied. If an installed dependency lacks a needed primitive, make an additive producer change, validate its consumers, then pin the built commit deliberately. Keep AWS AgentCore's SQL/provider ownership in that project; the graph consumes normalized events rather than reaching into its database directly.

## Proposed data architecture

### Graph and computer-lab reuse

Build a shared `WorkGraph` in ui-components on the existing `@xyflow/react` foundation. Use `aws-agentcore/portal/src/pages/distillation/CompactionFlowFrame.tsx` as the concrete pattern for running edges, moving SVG dots, status tones, stable graph IDs, and reduced-motion behavior. Extract reusable presentation into the library rather than importing an application page or copying its distillation-specific model.

`ui-components/src/components/compute/components/ComputerLab.tsx` and `aws-agentcore/portal/src/pages/admin/DevboxPage.tsx` provide the terminal workspace drilldown. ComputerLab is a pane-tree multiplexer, not the work graph itself. Reuse its compute/session vocabulary and authorized open actions. The lightweight `NodeGraph` remains appropriate for existing static chat graphs; do not change all those graphs to animate as a side effect.

AWS AgentCore's `middleware/src/lib/devbox-visibility.ts` already distinguishes personal owners, project membership, and fleet roles. Those checks do not create an opt-in observer grant. Compute summary visibility, terminal-output visibility, and shell control need distinct policies. In particular, do not assume an explicit tenant filter exists everywhere merely because requests have signed sessions or role checks; enforce organization scope in the new projection and its adapters.

Concrete compute-adapter requirements from that trace:

- `aws-agentcore/middleware/src/routes/devbox.ts` serves filtered boxes and read-only tails; the fleet buffer holds at most 500 events and is not restored as history after hydration. `currentTask` contains a truncated raw prompt, so it is not a safe sharing label by default.
- Local-compute machine sessions are ephemeral and owner-scoped; even fleet-wide listings deliberately omit session detail. Extend the server's sharing authority rather than exposing another person's existing owner-only response.
- Durable job history is available through `middleware/src/providers/agent-jobs.ts`, but local/pull transitions use `jobEvents` while cloud/push transitions use `middleware/src/lib/job-dispatcher.ts`'s `dispatcherEvents`. A projector listening to only one misses real activity.
- Reuse `portal/src/components/compute/ComputeHost.tsx`'s shared compute context where applicable. Avoid one fleet poller or terminal-tail subscription per graph node. A default ComputerLab pane opens a shell, so ordinary lab embedding is not a safe read-only drilldown.
- Verify account/organization mappings across apps using authenticated identities, never display-name matching or client-supplied owner IDs. AWS AgentCore consumes different pinned library versions, including a realtime-modules fork; coordinate actual consumer pins before adopting shared contracts.
- Existing tails authorize on connection; shell URL expiry limits connection establishment, not an already-open shell. Live policy revocation needs explicit removal/downgrade of subscriptions and termination of any revoked control session.

### Event and query flow

Use a durable **work projection**, with a short-lived live-state layer. The graph is a view over it, not the event store itself.

Ownership decision: realtime-modules owns dependency-free contracts, projection/policy algorithms, and the client hook. Platform-api owns the durable work/sharing repositories, authenticated HTTP endpoints, and ingestion orchestration. The gateway owns WebSocket delivery adapters using that same authority; it must not maintain a second independent policy or durable projection. AWS AgentCore supplies a service-authenticated source adapter and source authorization decisions. ui-components owns presentation, and realtime-examples owns route/provider composition. Freeze cross-service authentication and account mapping in C0; an unresolved mapping denies access.

```mermaid
flowchart LR
  C[Compute and agent events] --> N[Normalize and deduplicate]
  D[Document and conversation events] --> N
  M[Meeting and transcript events] --> N
  N --> P[Durable work projection]
  S[Sharing grants] --> V[Viewer authorization and filtering]
  A[Current source permissions] --> V
  P --> V
  V --> G[Snapshot and live deltas]
  G --> W[Work graph beside chat or full page]
  W --> R[Node or edge reference in draft]
  R --> Q[Preview resolved for each recipient]
```

- **Source adapters:** compute session lifecycle and agent/task events; authoritative document save/revision events; pipeline run transitions; conversation participation when explicitly shared; call attendance and transcript lifecycle. Local terminals are invisible unless a separately installed, explicitly authorized local adapter publishes selected metadata. Cloud terminals cannot stand in for all local activity.
- **Normalized events:** stable event ID, schema version, authenticated actor, source, resource reference, occurrence/receipt times, source sequence, relation/provenance, and a minimal allowlisted payload. Deduplicate replayed events. Handle late/out-of-order events without reviving finished work. Never ingest raw terminal output, shell history, environment variables, prompts, document bodies, or private messages merely to draw the graph.
- **Projection:** durable sessions, nodes, relationships, resource references, time intervals, sharing grants, and revision cursor. Preserve source identity independently of the graph layout. Index by organization, person, time, and resource; paginate history. A graph database is not required to implement this adjacency model in the existing persistence stack.
- **Live state:** authenticated, expiring leases/heartbeats identify active sessions. A lost connection becomes stale/unknown, not permanently active. Keep human availability distinct from an unattended agent still running. Persist finished work separately from the heartbeat.
- **Delivery:** authorize the viewer, build a filtered snapshot, then send ordered authorized deltas with a revision cursor. Reconnect replays or refetches the snapshot. Do not place private graph details on `activity:broadcast`. Reuse the project's WebSocket transport and persistence adapters; reusable service/client contracts belong in realtime-modules, deployment wiring here/platform-api.

Suggested resource model (proposed, not existing API):

```text
WorkSession: id, organizationId, actorId, source, startedAt, endedAt?, timezone
SharingGrant: id, organizationId, ownerId, audience, selectedRefs,
              state, expiresAt, revision, historyGrantId?
WorkNode: id, organizationId, kind, sourceRef, actorId, sessionId?, label,
          state, startedAt?, updatedAt, endedAt?, policyRef
WorkEdge: id, organizationId, fromId, toId, relation, sourceEventId,
          state, startedAt?, updatedAt, policyRef
WorkReference: version, actorId, day, timezone, sessionId?,
               target: {kind: node | edge, id}, eventId?
```

This sketch is not a wire schema. C0 must freeze discriminated unions, validation limits, state enums, store interfaces, and versioning before workers implement them. Internal nodes may contain source references/policy IDs; viewer DTOs contain only authorized fields and capabilities. Public graph IDs are opaque and must not encode source credentials, paths, or private endpoint IDs. A resource node has stable identity across sessions; a work episode or document change gets a separate node when needed. Link sessions to resources instead of duplicating every document for every actor.

Node kinds include project, terminal, agent, run, document, change, conversation, meeting, transcript, and task. Relations include works-on, runs-in, operates-on, produced, edited, attended, discussed, and derived-from. Record a relation only with explicit provenance or a user-confirmed link; temporal proximity does not prove causality.

Use stable opaque IDs, including edge IDs, so a chat reference still identifies the same relationship after layout changes. Distinguish references to a historical event from current resource state. Store UTC times and a chosen IANA timezone; resolve “today” to a precise interval, including daylight-saving boundaries and sessions spanning midnight.

Proposed API boundaries:

| Operation | Responsibility |
| --- | --- |
| `GET /api/work-graph/people` | Batched, viewer-authorized sharing summaries for the rail; reveal no hidden activity counts. Presence remains a separate input. |
| `GET /api/work-graph/people/:personId/graph?day=…&timezone=…` | Authorized snapshot, graph revision, pagination, source health, and capabilities for this viewer. |
| `GET /api/work-graph/nodes/:id` and `/edges/:id` | Reauthorized details and source-specific actions; consistent unavailable response for missing or undisclosed targets. |
| `POST /api/work-graph/sharing-grants` | Start voluntary sharing for selected resources/audience with expiration; derive actor and organization from authenticated context. |
| `PATCH /api/work-graph/sharing-grants/:id` | Owner-authorized pause, stop, audience changes, and node/edge disclosure changes with expected revision; reject stale edits. |
| `POST /api/work-graph/references/resolve` | Resolve a batch of opaque chat references under the current reader's policies; no automatic permission grant. |
| Work subscription | Authorized snapshot cursor followed by viewer-specific upsert/remove deltas, including revocations; bounded replay and snapshot fallback. |
| Collaboration request | Source-specific invitation requesting a named capability, with accept/deny/expiry; reauthorize the actual source action on use. |

Validate every requested person, date range, resource, edge, and cursor. Paginate large days and aggregate old completed work into expandable groups so the graph stays readable. Bound fan-out and authorization lookups; batch resource decisions where supported without caching an allow beyond its policy revision. Selection and viewport should survive updates, and failures in one source should appear as an explicit partial-data state rather than a fabricated empty day.

Freeze a snapshot watermark and subscribe/replay handshake so mutations between the HTTP read and WebSocket join cannot disappear. Bind opaque cursors to viewer, organization, person/date query, and policy revision; reject a cursor reused with a different scope. Paginated results must not expose dangling edges or counts from the unfiltered graph. Apply a delta batch atomically, removing incident edges when nodes disappear. On a policy revision change, remove affected data or invalidate/refetch before further upserts; discard delayed packets from the old subscription generation. Historical state and current authorization are separate: a valid old event never overrides a newer denial.

### Sharing lifecycle and history

| Action/state | Disclosure behavior | Work behavior |
| --- | --- | --- |
| Off | No work summary or graph disclosure through this feature. | Work can continue normally. |
| Active | Selected resources appear only to the allowed audience; pulse means sharing is active and fresh. | Source state independently says running, waiting, finished, failed, or stale. |
| Pause | Temporarily suspend this grant's current and historical disclosure; invalidate viewer state. Resume requires fresh authorization and an unexpired grant. | Do not stop processes or lose authorized private history. |
| Stop / expiry | Revoke this grant, remove its pulse and disclosed data, and invalidate reference previews. Starting again creates a new grant. | No implicit terminal termination or document mutation. |
| Source disconnected | Stop the fresh pulse, label permitted cached history as stale/partial, and remove live capabilities. If authorization cannot be checked, withhold affected details. | Do not turn an unknown state into completed or active. |

Default history follows the same grant. Keeping a completed day's graph shared after stopping requires a separately explicit, expiring history grant; stopping one grant does not silently create it. A resource remains visible only if some current grant and its source policy still permit it. Deleting retained activity and stopping disclosure are separate operations; revocation cannot retract content a viewer already copied. Retention limits and deletion propagation must be fixed in C0, including references to removed events.

The rail merges online presence with permitted sharing summaries; an offline owner can have an allowed historical graph or an unattended agent running, without being labeled online. Keep past-day access available through an authorized graph route/reference after the live tile disappears. Compute state never determines human availability.

## Access and privacy rules

For a normal visible node:

```text
visible = same permitted organization
          AND owner sharing grant permits viewer
          AND resource policy permits requested disclosure
          AND node policy permits viewer
```

For an edge, also require that **both endpoints are visible** and its independent relationship policy permits disclosure. An edge can reveal participation or provenance even when each endpoint is public. Do not return hidden edge labels, endpoint IDs, counts, search matches, timestamps, layout gaps, or ancestor relationships that expose hidden activity.

Default to omitting denied items entirely. A locked placeholder is optional only when a separate disclosure rule explicitly permits revealing that something exists. It must use a sanitized viewer-facing reference; the UI cannot receive secret data and merely blur it. The owner cannot make somebody else's private document or meeting readable by sharing their own work session.

For this implementation, selecting a resource is not permission to disclose its title or existence. Summary-only sharing without source read access is allowed only if the source adapter explicitly authorizes that disclosure level; otherwise deny it. Preview-as-viewer uses the same server projection under an owner-authorized preview operation, never arbitrary user impersonation.

Evaluate policies on snapshot, history, delta subscription/delivery, node/edge detail, source open, reference preview, and collaboration action. Recheck after membership or source ACL changes. Revocation removes affected nodes/edges from connected clients and invalidates viewer caches. Cache keys include viewer and policy revision; viewer payloads must not be shared across users.

Chat references store identifiers, not a copied private title/snippet/transcript. Resolve the preview for each recipient and reauthorize when opened. A group conversation can contain readers with different access. Sharing a reference grants no access and must not mint a recording share token automatically. Clearly indicate unavailable or revoked references.

Joining is capability-specific: message, view document, edit document, join room, observe terminal, or control terminal are separate actions. An authenticated, expiring invitation may request one capability from its resource owner. Never reuse the owner's terminal credentials or forward their writable terminal session to a graph viewer.

## Delivery sequence and completion evidence

These are stages of the full feature, not substitutes for it.

1. **Contracts and authorization:** normalized types, sharing policies, durable store, viewer projection, source adapter interface, snapshot/delta protocol, and node/edge references. Test owner, approved viewer, outsider, different organization, denied resource, denied relationship, source policy outage, and live revocation.
2. **Shared graph UI:** work node cards, stable selection, selectable relationship paths, status indicators, reduced motion, keyboard controls, inspector, privacy editor, date/session filters, and split/full-page state. Test edge selection without a mouse and stable viewport during updates.
3. **Active now integration:** explicit share/pause/stop/expiry controls, preview-as-viewer, sharing pulse, tile navigation, draft preservation, offline/stale behavior, and full-page return to chat. Confirm existing DM, presence, call, document, and pipeline flows remain intact.
4. **All requested sources:** computer-lab terminals and agents/projects, documents and changes, conversations, meetings and transcripts, with typed provenance. Test two live terminals/agents on separate projects plus earlier document/meeting work in one daily graph. This stage requires actual adapters, not seeded demo nodes.
5. **Collaboration:** node and edge references inserted into a draft and sent explicitly; receiver resolves permitted context, opens the source, and requests the appropriate collaboration capability. Test a group with mixed permissions and access revoked after sending.
6. **End-to-end verification:** two identities, shared and private resources, real source transitions, reconnect/replay, expiration, timezone boundaries, stopped sharing, failed adapters, empty days, and reduced motion. Inspect HTTP/WebSocket payloads for disclosure, not only the rendered UI. A graph screenshot and green component tests alone cannot prove privacy or source integration.

## Decisions to carry into implementation

Recommended defaults: sharing starts off; select specific resources and audience; use the lifecycle table above for pause/stop/expiry and history; private items are absent rather than locked unless existence disclosure is allowed. Retention and audience defaults belong in validated server configuration, not the renderer.

The largest integration risks are compute ownership/observer permissions, consistent resource authorization across systems, durable source events, and revocation. Rendering a graph is a smaller part of the work. The research does not verify a live multi-user prototype or claim those gaps have been implemented.

## Parallel implementation backlog for smaller models

This section preserves the implementation task definitions. Current status:
C0/C0.1 and T01–T26 source implementations have been merged into each repo's
local main at the user's request; C1/C2 composition, T27, and C3 acceptance
remain incomplete. The handoff supersedes the historical worktree-only
execution instructions below for the continuation session. See the
[implementation log](ACTIVE-NOW-IMPLEMENTATION-LOG.md) and
[Claude Code handoff](ACTIVE-NOW-CLAUDE-HANDOFF.md) for evidence and resume order.
A completed mapper, mock, component, or contract test is not evidence that the
feature works end to end.

### Assignment rules and shared boundaries

- Give a worker one task ID, the frozen C0 contract commit, its direct dependency commits, the relevant repository instructions, and the exclusive file list below. Each ticket is intended to fit one focused change. If it needs a schema redesign, new dependency, or edits outside its ownership, return the concrete gap to the coordinator rather than inventing a parallel contract.
- Use a separate worktree per worker in the target repo. Each worker owns its named source files and matching tests/stories only. Workers must not edit central exports, package manifests/lockfiles, generated `dist`, shared route registries, `MessagesPage.tsx`, or other workers' files. The coordinator integrates these shared files once. This follows ui-components' explicit instruction not to commit tracked `dist/` from parallel branches.
- New paths below are **proposed**, not claims of existing files. C0 reserves them and publishes the interfaces that they import. Relative paths are within the named repo. Test fixtures may contain synthetic data; production code may not fall back to fabricated work, permissive ACLs, guessed identities, or browser-local persistence.
- Every handoff includes changed paths, dependency SHAs, exact test commands/results, one remaining limitation if applicable, and any requested export/wiring. Only the coordinator publishes integrated producer commits and updates consumer pins. Do not have several workers push `main` independently.
- Schema, permissions, producer authentication, subscription security, and release integration need a coordinator review. Smaller models can implement bounded functions against frozen interfaces; they should not independently settle those cross-system rules.

### C0 — Freeze the contracts and integration choices (coordinator, first)

**Implementation status (2026-09-19): COMPLETE.** Frozen contracts are
committed in realtime-modules `b481ace` and ui-components `c18bf64`.
Consumer pins, source/authorization decisions, numeric bounds, repository and
cursor choices, owned worktrees, checks, and remaining source gaps are recorded
in [the implementation log](ACTIVE-NOW-IMPLEMENTATION-LOG.md). Subsequent task
status and verification evidence is maintained in that log; no later task may
replace the C0 vocabulary or relax its deny-by-default boundaries.

**Deliverable:** a committed contract package and integration note, not just a chat instruction. Inspect the current instructions and dirty state in every touched sibling without overwriting unrelated work. Record producer/consumer package names, exact installed pins, and the commits workers should use, including the realtime-modules fork used by AWS AgentCore.

Freeze these inputs before dispatch:

1. Pure types in proposed `realtime-modules/src/work-graph/contracts.ts`: authenticated source envelope; internal node/edge/session; separate sharing grant; viewer DTOs; snapshot/delta batches; source-health states; store/policy/source interfaces; reference discriminated union; collaboration capability/request states. Include schema version, IDs, ordering, optimistic concurrency, deletion, and backward compatibility.
2. Proposed `ui-components/src/components/graph/work/types.ts`: presentation-only props/callbacks adapted from viewer DTOs, without a server-runtime dependency. Reserve `WorkGraph`, node/edge/status/inspector/sharing/reference components and their import names. No raw source records reach these components.
3. Concrete allowlisted payloads and authoritative lifecycle source for each of the six adapter tasks. Identify missing document revision/participant attribution rather than pretending every CRDT update or recording creator represents a person's work. Record the service-authenticated identity mapping and resource authorization operations, including observe versus control.
4. Platform-api repository keys/indexes, conditional writes, atomic projection/checkpoint strategy, retention/erase policy, outbox/reconciliation, dedicated consumer topology, snapshot watermark, cursor scope, stream invalidation, and resource-policy revision source. Set numeric bounds for payload size, graph pages, batches, event retention, replay, heartbeat freshness, and sharing expiry.
5. Exact route schemas under `/api/work-graph`, auth/error semantics, generic unavailable response, preview-as-viewer authorization, feature flag, and `work-graph` panel URL contract. Choose capability-specific collaboration behavior for all source kinds, including unavailable actions.
6. Source adapters use existing event-catalog/message-queue/service-runtime/pipeline-runtime seams from the reuse map. Verify deployed durability, not just package features. No new broker, auth format, or database. Publish only the minimal contract exports needed by workers; reconcile central barrels and consumer pins as one coordinator-owned change.

**Acceptance:** contracts typecheck in intended producer and consumer contexts; fixtures specify the expected runtime validation outcomes for T01; an owner/viewer/outsider fixture specifies expected disclosure; fixtures use the same resource/edge IDs across URL, wire, and reference shapes. Record decisions explicitly enough that two workers cannot choose different states or ownership. No implementation task below may substitute its own version of these contracts.

### Lane A — Pure domain and client functions

These tasks can run in parallel after C0 except where another dependency is named. Each owns its named file plus a matching test file under the repository's existing test convention.

**T01 — Validate work protocol payloads**

Repo/files: realtime-modules, `src/work-graph/validation.ts`. Depends: C0.

Implement the frozen event, grant, snapshot, delta, and reference validators using the repo's existing validation approach; enforce discriminated variants, byte/count limits, and ID/date formats. Reject unknown dangerous fields rather than passing them through to the projection.

Acceptance: malformed source identity, invalid edge endpoints, oversized batches, mutually exclusive targets, and unsupported versions fail; representative valid payloads pass. Do not implement authentication or change contracts.

**T02 — Calculate day/session intervals**

Repo/files: realtime-modules, `src/work-graph/dayWindow.ts`. Depends: C0.

Implement UTC boundaries for a selected date/IANA timezone and interval overlap using the frozen time utility choice.

Acceptance: 23-hour and 25-hour days, invalid timezone/date, sessions spanning midnight, and ongoing work started yesterday. No ambient machine timezone or hardcoded 24-hour arithmetic.

**T03 — Reduce normalized events into a graph**

Repo/files: realtime-modules, `src/work-graph/projectEvent.ts`. Depends: C0.

Pure reducer over validated events and internal projection state; preserve stable IDs, provenance, terminal-state ordering, and resource/session distinction.

Acceptance: duplicate, replayed, out-of-order, deleted-resource, and two-agents/one-document cases; no duplicate nodes or invented causal edge. No storage or subscriptions.

**T04 — Apply sharing lifecycle transitions**

Repo/files: realtime-modules, `src/work-graph/sharingLifecycle.ts`. Depends: C0.

Implement the lifecycle table using injected time and expected revisions, including a distinct optional history grant.

Acceptance: pause/resume before expiry, denied resume after expiry, stop/restart, stale edit rejection, and independent history grant. No terminal/process side effects.

**T05 — Build a viewer-safe graph**

Repo/files: realtime-modules, `src/work-graph/filterForViewer.ts`. Depends: C0.

Pure filtering from explicit source/node/edge disclosure decisions to viewer DTOs; deny missing/unknown decisions. Source lookups belong to the coordinator's policy adapters.

Acceptance: denied endpoint removes incident edges; individually visible nodes do not expose a denied relation; filtered counts/search metadata contain no hidden items; authorized existence-only placeholder contains no private ID/title. Include the owner, allowed viewer, outsider, and wrong-organization cases.

**T06 — Apply client snapshot/delta batches**

Repo/files: realtime-modules, `src/client/work-graph/reduceSnapshot.ts`. Depends: C0.

Pure reducer for atomic updates, scoped cursors, subscription generations, reset/invalidation, and stale source state.

Acceptance: duplicate batches, gaps requiring refetch, policy invalidation followed by delayed old upserts, node-plus-edge removal, and switching person/date while an old fetch completes. It must not reintroduce revoked data.

**T07 — Encode typed work references**

Repo/files: realtime-modules, `src/work-graph/references.ts`. Depends: C0, T01.

Encode/decode stable node-or-edge references and optional historical event context, reusing T01's validator rather than maintaining a second schema.

Acceptance: node and edge round-trips; malformed/unsupported references rejected; no private label, raw source URL, or credential in serialized metadata. Resolving permissions is not this ticket.

### Lane B — Shared presentation components

All components use existing ui-components primitives and design tokens. They receive sanitized props and callbacks; they do not fetch data, open terminals, alter grants, or send messages directly.

**T08 — Work status indicator**

Repo/files: ui-components, `src/components/graph/work/WorkStatus.tsx`. Depends: C0.

Represent running/waiting/completed/error/stale status separately from sharing freshness, using the frozen vocabulary.

Acceptance: accessible status text, non-color status distinction, fresh-only pulse, and live changes to reduced-motion preference; completed/stale work never keeps pulsing.

**T09 — Work node renderer**

Repo/files: ui-components, `src/components/graph/work/WorkNode.tsx`. Depends: C0, T08.

Render each frozen node kind with status, safe title, timestamp, selection, and capability affordances.

Acceptance: long labels, missing avatar, sanitized locked placeholder, disabled action, keyboard selection, and all requested resource kinds. No copying of raw ComputerLab node data.

**T10 — Selectable activity edge**

Repo/files: ui-components, `src/components/graph/work/WorkEdge.tsx`. Depends: C0.

Adapt the existing CompactionFlow edge pattern to stable IDs, independent selection, an adequate hit target, and the frozen status props.

Acceptance: edge selection by pointer and keyboard; animation only for current running work; reduced motion disables it; label and endpoints have an accessible description. Do not copy distillation routing/model logic.

**T11 — Graph inspector and accessible alternative**

Repo/files: ui-components, `src/components/graph/work/WorkInspector.tsx`, `WorkEntityList.tsx` in the same directory. Depends: C0.

Render selected node/edge details and a keyboard-accessible list of the same permitted entities and relationships. Report open/reference/request callbacks.

Acceptance: selection from list matches graph IDs; unavailable/revoked selection clears safely; no action for a missing capability; edges can be inspected without a pointer or animation.

**T12 — Sharing control form**

Repo/files: ui-components, `src/components/graph/work/WorkSharingControls.tsx`. Depends: C0.

Controlled audience/resource/edge/expiry form plus pause/stop/resume and separately explicit history-sharing controls. Receive available choices and validation responses from the host.

Acceptance: off by default; saving/error/conflict states; no misleading success before server acknowledgment; node and relationship changes are distinct; no arbitrary viewer impersonation option.

**T13 — Add voluntary sharing to person tiles**

Repo/files: ui-components, existing `src/components/social/ActivePeopleGrid.tsx` and its focused tests/story. Depends: C0.

Add the frozen sharing props/callback without changing the label, existing ordinary-click behavior, or call semantics when props are absent.

Acceptance: non-sharing person still messages; sharing person has a distinct accessible action/marker; reduced motion works; online/offline, in-call, and sharing states can coexist without relabeling one as another.

**T14 — Assemble the graph canvas**

Repo/files: ui-components, `src/components/graph/work/WorkGraph.tsx`. Depends: C0, T09, T10, T11.

Compose React Flow nodes/edges, selection, zoom/pan, empty/loading/partial/error states, and the accessible list. Accept controlled viewport/selection so the host can preserve them.

Acceptance: a two-terminal/agent/project/document/meeting fixture; status-only updates preserve layout and viewport; removal clears missing selection; split and full widths remain usable. No new graph fetching or local authorization.

### Lane C — Independent source mappers

Each mapper takes the source's existing authenticated domain event/record and returns a normalized work event or a typed unsupported/partial result. These are pure mappings, not production event subscriptions. C0 provides representative captured-and-redacted source shapes and provenance rules. Unknown source data must not become a fabricated successful event. Source hooks, durable delivery, source ACLs, and identity verification are integrated separately in C1.

**T15 — Cloud-compute mapper**

Repo/files: aws-agentcore, `middleware/src/work-graph/mapCloudCompute.ts`. Depends: C0.

Map box, cloud job, agent/run, and explicit project relationships from fleet/provider events.

Acceptance: idle/running/waiting/stopped/error, explicit project link, retry, and absent owner; raw `currentTask` prompt, output, presigned URL, and credentials are excluded. Fixture coverage includes both dispatcher and job event shapes.

**T16 — Local-compute mapper**

Repo/files: aws-agentcore, `middleware/src/work-graph/mapLocalCompute.ts`. Depends: C0.

Map machine session/job lifecycle and heartbeat freshness to selected work summaries with explicit identity references.

Acceptance: session start/end, stale/disconnected machine, missing project, and partial heartbeat; no inferred human online state, worktree path, or unselected repository detail in the allowed summary.

**T17 — Document/change mapper**

Repo/files: realtime-examples, `src/work-graph/sources/mapDocument.ts`. Depends: C0.

Map the coordinator-selected authoritative document revision/save records to document/change nodes and edited/produced relations.

Acceptance: actor attribution, repeated save, deleted document, and explicit run-produced link; no document body or invented edit from an open/view event. Unsupported attribution produces partial data, not an assumed author.

**T18 — Pipeline mapper**

Repo/files: platform-api, `src/work-graph/sources/mapPipeline.ts`. Depends: C0.

Use the installed pipeline-runtime bridge/types to map run transitions and explicit artifact references.

Acceptance: start/wait/complete/fail/cancel, retry attempt identity, and replayed completion; do not confuse pipeline definition with a run or import browser relay state.

**T19 — Conversation mapper**

Repo/files: realtime-examples, `src/work-graph/sources/mapConversation.ts`. Depends: C0.

Map selected, authoritative conversation participation events to permitted work episodes, without message content.

Acceptance: authenticated actor, membership changes, DM versus channel source references, duplicates, and explicit discussion links only; reading/presence alone is not attributed as a conversation contribution.

**T20 — Meeting/transcript mapper**

Repo/files: platform-api, `src/work-graph/sources/mapMeeting.ts`. Depends: C0.

Map call attendance, recording lifecycle, and existing transcript-ready/failed events.

Acceptance: attendance differs from recording ownership; no-recording meeting, transcript pending/failure/deletion, and late readiness; transcript text, meeting join secrets, and recording share tokens are absent.

### Lane D — Storage, client, references, and catalog contract

**T21 — Durable projection repository**

Repo/files: platform-api, `src/repositories/WorkGraphRepository.ts`. Depends: C0.

Implement the frozen store interface using the existing DynamoDB SDK/repository conventions and C0's schema; projection data, source checkpoint, and idempotency commit together according to the chosen transaction boundary.

Acceptance: replay after restart, duplicate event, conditional version conflict, actor/day pagination, deletion, and organization partition isolation against the selected local DDB-compatible backend. Mock-only success is insufficient. No schema migration, consumer wiring, or public endpoint in this ticket.

**T22 — Sharing-grant repository**

Repo/files: platform-api, `src/repositories/WorkSharingRepository.ts`. Depends: C0.

Implement the frozen grant store with expected-revision writes and explicit expiry checks at read time, independent of asynchronous database TTL deletion.

Acceptance: stale concurrent update rejected, expired-but-not-yet-deleted row denied, revoked grant remains revoked after restart, owner/org scoping, independent history grant. Policy evaluation belongs to T05/C1.

**T23 — Shared work-graph client hook**

Repo/files: realtime-modules, `src/client/work-graph/useWorkGraph.ts`. Depends: C0, T06.

Compose injected authenticated HTTP/WS adapters, snapshot handshake, cancellation, loading/partial/error states, and reconnect using the existing realtime client conventions.

Acceptance: unmount unsubscribes, person/date switch ignores previous results, replay gap refetches, denied/expired subscription clears data, and retry preserves only currently authorized state. No per-node socket or application-global singleton.

**T24 — Work reference card**

Repo/files: ui-components, `src/components/graph/work/WorkReferenceCard.tsx`. Depends: C0.

Present the viewer-resolved node/edge reference or a generic unavailable state; emit selection/open callbacks.

Acceptance: both kinds, loading, deleted/denied/revoked target, keyboard open, and mixed-permission fixture. No private fallback title from sender metadata. Composer insertion and send-path wiring remain C2-owned.

**T25 — Work panel URL helpers**

Repo/files: realtime-examples, `frontend/src/chat/workGraphPanel.ts`. Depends: C0.

Use existing panel serialization with kind `work-graph`; implement person/day/timezone/selection and split/full-page helpers from the frozen route contract. Keep viewport in scoped view state unless C0 explicitly defines a safe URL form.

Acceptance: round-trip node/edge selection, escaping, malformed date/kind rejection, unrelated query preservation, and close/restore. No labels or credentials in URLs; do not edit routing or MessagesPage.

**T26 — Work event declarations**

Repo/files: realtime-modules, `src/work-graph/eventDeclarations.ts`. Depends: C0, T01.

Implement the frozen versioned event-catalog declarations and producer/consumer schemas using the installed catalog contract. The coordinator registers them in host manifests/queues.

Acceptance: lifecycle versus transient signal distinction, schema compatibility, allowlisted payloads, bounded size, and declared producer identity. No new broker or broad subscription to an existing consumer's queue.

### Coordinator integration gates

These gates retain the hard cross-system work; finishing the parallel tickets does not remove it.

**C1 — Backend composition and source authorization**

Depends: C0, T01–T07, T15–T22, T26. Integrate the library service with platform-api repositories/routes and gateway transport. Own central exports, runtime startup, migrations, event manifests, consumer subscriptions, and source-publish hooks. Reuse the ecosystem map and wire both AWS compute emitters; add outbox/reconciliation where source durability needs it. Verify source identity and organization and implement resource-specific summary/read/observe/control decisions for every source. Add owner-authorized preview, rail summaries, details, references, and expiring collaboration request/accept/decline/revoke flows. Acceptance must grant only the requested capability through its source owner; enforce revocation on an already-open observer/control session, not just the next URL request. No direct browser access to private source streams. Prove filtering and snapshot/delta consistency using two identities and a live policy change. A source that lacks required disclosure/action authority is an explicit remaining gap, not silently considered complete.

**C2 — Application composition**

Depends: C1, T08–T14, T23–T25. Own library barrels/build integration, app provider/routes, `MessagesPage.tsx`, `sidePanels.tsx`, composer/message rendering, and source drilldown actions. Register one shared WorkGraph in split and full views; preserve drafts/selection/viewport; merge authorized sharing summaries with presence; wire sharing controls and preview. Node/edge references insert into a draft and use the real explicit send path, then resolve separately for recipients. Use source-approved read-only compute actions; never auto-connect a default shell from graph selection. Maintain ordinary DM, whiteboard, pipeline, and call behavior.

**T27 — Adversarial integration cases (smaller-model test task)**

Repo/files: realtime-examples, new `test/work-graph-privacy.integration.test.ts` and task-specific fixtures only. Depends: C1, C2. C1 must supply the existing test harness entry point and isolated accounts/resources.

Acceptance: assert API and WebSocket payloads for outsider/cross-org access, hidden endpoint/edge, membership revoked midstream, snapshot/subscribe race, expired cursors, references sent to mixed-permission recipients, source outage, and stopped sharing. Include read-to-control escalation rejection. Inject no production bypass; failures go to the coordinator with a minimal reproduction. Do not weaken expectations to match the implementation.

**C3 — Release and full verification**

Depends: C1, C2, T27. Merge producer source once, regenerate tracked bundles once, publish exact SHAs, install consumer pins, and verify installed exports/bundles rather than testing only sibling source. Run relevant package tests/typechecks/builds and the end-to-end cases below. Rollout uses the existing feature-flag/config mechanism, initially off, with a kill switch that stops delivery and clears client graphs without corrupting private history. Record verified coverage, remaining gaps, and rollback pins. Do not mark the feature complete while any requested source, collaboration action, or privacy invariant is missing.

### Dispatch order

| Wave | Runnable tasks | Gate |
| --- | --- | --- |
| 0 | C0 only | Freeze contracts, source evidence, files, and dependency pins. |
| 1 | T01–T06, T08, T10–T13, T15–T22, T24–T25 | Independent tasks after C0; assign one ticket per worker. |
| 2 | T07 after T01; T09 after T08; T23 after T06; T26 after T01 | Start each when its direct dependency is integrated into the worker baseline. |
| 3 | T14 after T09/T10/T11; C1 after its listed backend dependencies | Canvas and backend composition can proceed independently. |
| 4 | C2, then T27 | Integrated UI first, adversarial system checks afterward. |
| 5 | C3 | Release/installed-artifact and live verification. |

This is a dependency graph, not a demand to run dozens of agents at once. A three-worker batch can begin with T01 (protocol), T08 (status), and T15 (compute mapping), then refill slots from the ready set. More workers do not justify editing shared barrels or routing concurrently.

### Validation and handoff commands

### Implementation status — 2026-09-19 isolated run

| Scope | Status | Evidence |
| --- | --- | --- |
| C0 / C0.1 | Complete | Contracts, fixtures, limits, pins, source decisions, and the conversation/history repository correction are committed and recorded in the implementation log. |
| T01–T07 | Complete | Realtime validation, day windows, reducer, lifecycle, viewer filtering, client reducer, and references: 9 integrated suites / 66 tests with T23/T26 included; package build/export verification passed. |
| T08–T14, T24 | Complete | Status, nodes, edges, inspector/list, controls, Active now tile affordance, canvas, and reference card: 8 integrated files / 53 tests; package build passed. |
| T15–T16 | Complete | AWS cloud/local compute structural mappers: 22 tests and middleware typecheck passed. |
| T17–T20 | Complete | Document/conversation/pipeline/meeting mappers committed; focused suites passed (7, 17, and 15 tests respectively). |
| T21–T22 | Complete in source; live DDB pending | Projection/outbox and sharing repositories committed with 18 focused tests. SDK transaction/index evidence passed; shared LocalStack was intentionally not used. |
| T23–T26 | Complete | Scoped live hook, reference card, URL state, and event declarations committed and packaged privately. |
| C1 | Partial | Durable schema/startup gate, repositories, outbox row, declarations, and source mappers exist. Authenticated routes, dedicated consumer/drainer, gateway WS adapter, source ACL joins, collaboration persistence/action revocation, and real two-identity policy-change proof remain. |
| C2 | Partial | Shared presentation and panel URL state exist. App provider/routes, MessagesPage/side-panel integration, composer reference send/resolve, split/full rendering, and source drilldowns remain. |
| T27 | Not runnable | Requires the missing C1/C2 harness; no production bypass or weakened test was added. |
| C3 | Handoff boundary | Private tarballs were built and exports inspected; publishing, consumer pin changes, deployment, shared-service/browser verification, and release merging were intentionally not performed. |

The source-ticket rows are implementation evidence, not a claim that the full
feature is release-complete. C1, C2, T27, and C3 remain explicit gates.

Run commands in the named package directory; replace `<test-path>` with the exact task-owned test, never an unbounded pattern supplied by a worker. Tests listed here are future implementation gates, not results from this documentation audit.

| Package | Focused worker check | Coordinator check after integration |
| --- | --- | --- |
| realtime-modules | `npm test -- --runInBand --runTestsByPath <test-path>` | `npm run typecheck` and `npm run build` (includes export verification). |
| ui-components | `npm test -- <test-path>` | `npm run lint` (source and demo) and `npm run build`; existing packaging/export tests and affected stories. |
| platform-api | `npm test -- --runInBand --runTestsByPath <test-path>` | `npm run typecheck` and `npm run build`; repository integration checks against the selected backing store. |
| aws-agentcore/middleware | `npm test -- --runInBand --runTestsByPath <test-path>` | `npm run typecheck` and `npm run build`; source auth/visibility regressions. |
| realtime-examples (gateway) | `npm test -- --runInBand --runTestsByPath <test-path>` | `npm run build`; relevant auth/routing/integration suites. |
| realtime-examples/frontend | `npm test -- <test-path>` | `npm run typecheck -- --force` and `npm run build`; existing chat, whiteboard, pipeline, and call regressions. |

Do not use bare `tsc --noEmit` for the frontend's solution tsconfig. Re-read each package's scripts when starting; this matrix reflects the inspected versions. realtime-modules tests live under `test/`; AWS middleware Jest discovers `src/**/__tests__/*.test.ts`. The gateway's separate integration config discovers `*.localstack.test.ts`, so C1 must choose and document the actual harness/config for T27 rather than assuming that suffixless test runs exercise live services. Pure mappers/components need focused tests; storage, authorization, transport, and source hookup need integration evidence. Release checks also exercise source delivery through a restart and dead-letter/replay recovery with the actual queue/store configuration. Use the existing `scripts/cross-repo-health.sh --consistency` report to identify pin drift; do not upgrade unrelated dependencies just to erase historical differences.

### Requirement-to-evidence checklist

| User requirement | Tasks / integration owner | Evidence required for feature completion |
| --- | --- | --- |
| Preserve Active now and show voluntary work pulse | T08, T13, C2 | Live tiles show independent presence/call/sharing states; sharing-off and reduced-motion checks. |
| Today's live and earlier work | T02–T04, T15–T22, C1 | Restart/day-boundary history with two real terminals/agents/projects plus earlier document, conversation, and meeting/transcript activity. |
| Graph statuses and meaningful relationships | T03, T09–T11, T14 | Real provenance, selectable edges, updates without viewport reset, stale source indication. |
| Chat split and full view | T14, T25, C2 | Navigate both ways while retaining the chat draft, person/date, selection, and zoom. |
| Node/edge reference in chat | T07, T24, C1, C2 | Explicit send to another identity; recipient resolves/highlights permitted target; denied recipient sees no private preview. |
| Join or discuss the work | C1, C2, T27 | Request/accept/decline/expiry/revoke with resource-specific capability enforcement; no graph-to-terminal-control escalation. |
| Node and edge privacy, locked/hidden states | T05, T06, T12, C1, T27 | Payload-level denied/placeholder checks, source ACL intersection, no hidden counts, live revocation and mixed-permission references. |
| Reuse supporting filesystem projects | C0, T15–T22, T26, C1, C3 | Named producer seams, durable queue topology, installed SHA/export verification, no duplicate infrastructure. |

Documentation-audit completion means this plan is internally consistent and the tasks are assignable. Feature completion remains the full evidence checklist above; none of the new task statuses is advanced by this document alone.
