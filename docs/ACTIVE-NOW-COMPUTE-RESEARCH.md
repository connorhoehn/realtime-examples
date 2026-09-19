# Active now work graph: aws-agentcore and ui-components research

Read-only research, 2026-09-19. No repository files changed. This report covers the graph/computer-lab foundations and their APIs and authorization, not the parent agent's separate realtime-examples/realtime-modules trace. Paths below are relative to `/Users/dev/Projects/` unless stated otherwise. `CLAUDE.md` was inspected in both repositories; neither repository contains an `AGENTS.md`. Source wins over stale orientation comments/version claims.

## Main conclusion

Reuse the **computer domain, status vocabulary, existing chat side-panel framework, and proven React Flow animation patterns**. A complete reusable computer-lab activity graph does **not** currently exist in these checkouts. `ComputerLab` is a terminal multiplexer using a binary tree of split panes. The library's separate `NodeGraph` is deliberately a small static SVG graph, and cannot currently express individually addressable/selectable edges, live statuses, or granular sharing.

Recommend an additive library `WorkGraph` (name proposed) on `@xyflow/react`, registered through `ChatSidePanelProvider` as a distinct `work-graph` kind. Keep existing `NodeGraph` and `PeopleGraph` APIs intact. A selected computer can open the existing lab or an authorized read-only tail; graph viewing itself must not mint a shell URL, attach a PTY, or confer permission to drive a computer.

The graph's durable activity projection and its sharing policy are the substantial new backend work. Existing fleet, presence, and event streams contain useful source signals but do not establish "everything this person worked on today" or permission to share it with another person.

## Implemented reusable UI

| Existing surface | Concrete source | What exists and what does not |
|---|---|---|
| Computer Lab | `ui-components/src/components/compute/components/ComputerLab.tsx:42`; `aws-agentcore/portal/src/pages/admin/DevboxPage.tsx:16` | Pane-tree multiplexer, focus, split panes, per-computer deep link, inline/overlay modes, keyboard commands, broadcasts. It is **not** a node-edge canvas. `focusComputerId` is the existing drilldown seam. |
| Shared compute host | `aws-agentcore/portal/src/components/compute/ComputeHost.tsx:83` | One `ComputeProvider` above routing; shared fleet, stable transport, 15-second foreground polling, models, projects, notification wiring, local-machine adapter. Avoid introducing another fleet poller. |
| Compute provider/client | `ui-components/src/components/compute/context/ComputeContext.tsx:66`; `src/components/compute/lib/computeClient.ts:20` | Host-supplied client, fleet/project data, mutation permissions, pluggable pane kinds. Client exposes list, create, task/command streaming, read-only tail, and presigned shell URL as separate calls. |
| Shell/tail kinds | `ui-components/src/components/compute/components/defaultPaneKinds.tsx:25`; `src/components/compute/lib/paneKinds.ts:57` | Real shell and read-only SSE tail are distinct kinds. Hosts can register kinds; tails need no shell slot. Default kind is a shell and auto-connects, so embedding an ordinary lab for graph viewers is the wrong permission default. |
| Compute statuses | `ui-components/src/components/compute/types.ts:17`; `src/components/compute/lib/status.ts:30` | `idle`, `running`, `waiting`, `stopped`, `error`; labels, help, semantic tones, pulse flag. Running pulses; waiting says "needs you". Shell "busy/output" is inferred from frame traffic and is not proof an agent is reasoning. |
| Static graph | `ui-components/src/components/graph/NodeGraph.tsx:19`; `src/components/graph/types.ts:8` | Pan/zoom, deterministic layouts, node keyboard selection, avatars/groups/weights. Header explicitly says no animation. Node data lacks activity state; `GraphEdge` has only `from`, `to`, label, weight and **no stable edge ID** or edge click callback. |
| Chat graph adapter | `ui-components/src/components/graph/graphPanelRenderer.tsx:46` | Load/error/retry wrapper, graph or people data, node/person callbacks. Loads once per panel kind+id, not a streaming subscription. Useful frame integration reference, not an existing live activity adapter. |
| Chat panel frame | `ui-components/src/components/social/ChatSidePanelRegistry.tsx:58` | Generic frame already has full-page navigation, `expanded`, `onToggleExpanded`, custom header actions, renderer registry. Rendering is keyed by kind+id. The parent agent traced the app-level expansion restrictions separately. |
| Panel URLs | `ui-components/src/components/social/chatCommands.ts:27`, `:179` | `ChatSidePanelRef` has kind, id, title and string params; query serialization supports a `work-graph` ref and person/date/selected entity parameters without a new windowing system. Never place private labels in the URL. |
| Status dot | `ui-components/src/components/shared/StatusDot.tsx:17` | Configurable color, label, pulse. `PresenceDot` defaults online to pulse, so use explicit graph-sharing semantics rather than interpreting ordinary presence as sharing consent. `StatusDot` itself uses `animate-pulse`; ensure the composed new surface honors reduced motion. |
| Chat references | `ui-components/src/components/social/RichChatComposer.tsx:95`; `src/components/social/ChatPanel.tsx:454` | Structured document refs already exist (`documents: [{id,label}]`, message metadata and document cards). No generic stable node/edge reference system was found. Extend additively with a generic resource-reference contract and viewer-side resolver; do not squeeze graph edges into document IDs. |

`ui-components/package.json` is currently **2.330.0** and declares `/graph`, `/compute`, and the React Flow peer. Its `CLAUDE.md` opening version is stale. aws-agentcore's portal pins ui-components to SHA `81dca942d3bd55cc897e8c58576ab2af893238b5`, and its realtime-modules portal and middleware pins are the **slalom fork** at `ccf37b6c2b97aa3c5339444c348847c5c5595023`; do not assume source-checkout APIs are shipped at every consumer pin or conflate the two realtime-modules remotes.

## Best graph implementation precedent

`aws-agentcore/portal/src/pages/distillation/CompactionFlowFrame.tsx` is the strongest current animation reference:

- `:60` listens for `prefers-reduced-motion` changes.
- `:151` renders a custom React Flow edge with `BaseEdge`, semantic tone, optional breathing, a small SVG circle following the actual edge path using `animateMotion`/`mpath`, and a label.
- `:209` converts a pure view model to memoized node/edge arrays; stable identity avoids React Flow measurement/fitView churn.
- `:241` uses `animated: e.running && !reducedMotion`.
- `:297` enables visible-element culling.

That frame is domain-specific and deliberately disables pan/zoom and edge focus, so **extract/adapt its patterns**, not import it as the final activity graph. New graph edges must be selectable/focusable if users can cite them in chat. Provide accessible edge labels and a list alternative; retain layout on status updates; only animate a relationship during a real current operation and stop animation on stale/finished/error states.

`ui-components/src/components/agents/components/AgentFlowCanvas.tsx:88` already uses React Flow but animates when the source agent's protocol is `a2a`, not when an operation is happening. Its health statuses are infrastructure health and its edge IDs are array indexes. It is a useful dependency/style precedent, not a truthful live-work visualization. aws-agentcore's `OrgGraph` and `MultiEntityGraph` are people/skills/projects SVG force graphs with domain-specific models, not computer-lab activity graphs.

## Implemented compute data and event sources

### Cloud computers

- `aws-agentcore/middleware/src/routes/devbox.ts:402`: `GET /api/devbox/boxes` returns server-filtered `FleetBox` records plus expiry countdowns.
- `middleware/src/lib/devbox-fleet.ts:23`: authoritative box shape includes ownerId, projectId, runtime sessionId, status, createdAt, lastActivityAt, currentTask, last result, spend, token/context/model fields.
- `middleware/src/routes/devbox.ts:495`: `GET /boxes/:boxId/tail` replays the box's buffer and subscribes to new events. The task route tees headless agent run events into that buffer; background work uses the same fleet path.
- `middleware/src/lib/devbox-fleet.ts:397`: `appendEvent` updates server-derived state. `currentTask` is a **truncated raw prompt** (`:444`), not a privacy-safe work summary. Do not broadcast it unchanged to graph viewers.
- `middleware/src/lib/devbox-fleet.ts:102`: ring buffer caps at 500 events. `hydrateBoxes` at `:179` intentionally restores no event history. Durable `schema/devbox_fleet_schema.sql:41` and `middleware/src/providers/devbox-fleet-store.ts` preserve registry/status/billing, not the whole day's activity timeline.

### Developer machines

- `middleware/src/routes/local-compute.ts:895`: `GET /api/local-compute/nodes` returns owned machines and live sessions. `:1016` `/events` provides a hello snapshot then owner-scoped presence/metrics and job status changes.
- `middleware/src/lib/local-compute-fleet.ts:1`: live sessions are explicitly ephemeral; paired machine/token records are durable. Heartbeat-derived status is connected within 90 seconds, stale within five minutes, offline afterward; offline listings drop sessions.
- `ui-components/src/components/compute/types.ts` has `MachineSession` fields for harness, project, repo, branch, worktree, distilled intent, model, memory, and startedAt. Worktree paths are owner-visible detail; no general viewer permission follows from having this type.
- `middleware/src/routes/local-compute.ts:1270`: `GET /runs` returns own machines' jobs (default 50, capped 200), using `listJobsForBoxes`; it is useful durable history but currently not a date-scoped complete activity-history query.
- Machine session announcements expose current sessions; the `/events` presence deltas contain status/metrics rather than every complete session detail. A new normalized projector should ingest source events at the provider boundary, not scrape browser-rendered state or assume every browser delta is a full entity replacement.

### Runs and projects

- `middleware/src/providers/agent-jobs.ts:42`: durable jobs have IDs, box/session IDs, createdBy, created/claimed/started/finished times, payload/results, status and bot attribution. `schema/agentic_work_schema.sql:19` is the durable queue schema.
- `middleware/src/providers/agent-jobs.ts:84`: `jobEvents` is an in-process emitter, instrumented for pull-side/local transitions. Push-side/cloud transitions use `middleware/src/lib/job-dispatcher.ts:49` `dispatcherEvents`. **Subscribing only to jobEvents misses some real cloud transitions**, even though mock mode happens to emit broadly.
- `middleware/src/routes/work.ts:189` `/api/work/jobs`, `:196` job detail, `:318` `/events` are useful existing sources, but are broad work-queue surfaces, not per-person sharing APIs. They must not be directly exposed as someone else's graph feed.
- Project links exist on computers and job payloads; aws-agentcore `ComputeHost` joins `/api/graph/projects` and `/api/budgets` separately because they have different authorization. Prefer stable project identity links over opportunistic title matching.

These sources cover computers, local agent sessions, jobs, projects, and some artifacts. Documents, meetings/transcripts, and conversations require the parent agent's realtime-examples/realtime-modules source adapters and their resource-specific access checks. There is no existing cross-repository activity projection joining all of them.

## Existing authorization and collaboration constraints

1. `aws-agentcore/middleware/src/index.ts:352` mounts `/api/devbox` with `readForRolesElseAction(['org-leader','hr-admin','program-owner'], 'ManageDevbox')`. GET can pass the explicit read-role tier; mutations require `ManageDevbox`. **There is no explicit `requireTenant` on this mount or router in the inspected code.** The signed session and Cedar principal have tenants, but the GET role fast-path bypasses Cedar. New cross-app sharing must enforce tenant membership explicitly.
2. `middleware/src/lib/devbox-visibility.ts:49` then enforces individual box visibility: org-wide roles see all, otherwise project boxes require initiative attachment, personal boxes require matching owner, unattributed boxes are denied. On a project box the project membership branch wins; `ownerId` does not independently override it. Initiative-wide roles are `org-leader`, `hr-admin`, `admin` (`lib/initiative-scope.ts:41`).
3. `routes/devbox.ts:495` checks access before sending SSE headers. Task/command/shell URL/stop paths call `requireBoxAccess`; `:668` presigned shell URL is a POST and therefore also passes the management capability gate. The presign validity only limits when a socket can connect, not how long an attached shell remains open (`ui-components/.../computeClient.ts:94`). Immediate revocation of active control sessions needs an explicit session termination design.
4. `routes/local-compute.ts:877` deliberately states that live work/session detail stays with the owner. `/nodes/all` strips sessions even for fleet-wide operators. Owner-scoped node/job logs, `/runs`, `/stream`, and `/events` follow the same boundary. Existing aggregate fleet visibility does not authorize interpersonal work sharing.
5. `middleware/src/lib/authz.ts:99` documents that Cedar checks target singleton `OrgIQ::Application::app`; this is a capability/property gate, **not an existing per-node/per-edge ACL**. A per-resource policy model or explicit shared-resource grant store is new work, not solved by adding one Cedar action string. Cache invalidation and active stream authorization must also be addressed.
6. `middleware/src/lib/session.ts:68` provides signed user/tenant/role grants; user IDs from realtime-examples must be linked to these identities through verified account mapping. Never trust an arbitrary userId or ownerId supplied by a graph client or equate display names across apps.

The existing lab supports multiple authorized clients tailing the same run and separate PTYs on a computer. That is not a request/accept/join collaboration workflow, nor a granular "allow this viewer to watch but never type" grant flow. These require explicit application-level grants and capability adapters.

## Proposed design, not implemented

### Graph and presentation

Keep the visible section label **Active now**. Preserve the distinction between "online", "sharing work", and "has running work". Use an explicit opt-in sharing indicator with an accessible label and reduced-motion support; the indicator must not imply every online person is broadcasting. Selecting a sharing person opens today's graph in the existing chat split; expanding/full-page uses the same model and selection. Keep ordinary message action available separately.

Use stable typed node IDs (`person`, `computer`, `agent-session`, `run`, `project`, `document`, `meeting`, `transcript`, `conversation`) and stable edge IDs (`operates`, `running-on`, `working-on`, `produced`, `discussed-in`, `collaborates-on`). Edges are domain facts with provenance, timestamps and policies; do not infer private collaborations solely from simultaneous activity. Represent state and time separately: current running/waiting/error/stale plus today's completed activity. Group repeated events into sessions/runs so thousands of keystrokes do not become nodes.

Define today from the selected person's declared IANA timezone and display it. Query start/end UTC boundaries, include sessions spanning midnight or still running, and retain ongoing items started earlier. Use event time plus ingestion time and source sequence/idempotency keys; late events must not reanimate completed nodes. State updates preserve canvas positions and viewport.

### Collection and privacy

Add a durable normalized work-event/projector contract, with per-source identity and authorization adapters. Source events remain private input; project only allowed summary fields. Persist enough lifecycle information for historical runs and ended sessions, rather than relying on the 500-event tail or ephemeral presence registries. Use snapshot+cursor followed by ordered upsert/remove patches, dedupe retries, recover gaps, and share connections rather than opening a tail per visible node.

Sharing grant should express owner, tenant, audience, expiry, node/edge selection or policy, and disclosure level (existence/summary/details). Sharing a graph summary does not automatically grant read access to its document, transcript, conversation, or terminal. It can publish a consciously selected summary under the owner's sharing authority while resource contents and actions remain governed by the original resource ACL. A viewer's effective detail/action permission intersects the share policy, tenant boundary, source permissions, and explicit collaborator grant.

Filter node content server-side **before transmission**. An edge is visible only when its own policy and both endpoint visibility checks pass. Counts, layout hints, search, notifications, references, SSE patches, and labels must follow the same rule; do not send hidden node placeholders or leaked edge labels. Revocation must remove nodes, incident edges, detail caches and reference previews and end or downgrade live subscriptions. Existing box tails authorize once on connection; do not assume ongoing revocation is already solved.

### Chat and joining

Store graph references as typed stable IDs with graph/person/date context and optional observation timestamp, not snapshots of private labels or entire node payloads. Resolve labels and content per viewer on display/open. A revoked reference becomes an unavailable reference. Citation selection highlights the corresponding node or edge when still visible. Attaching a reference to a broad channel must not widen its underlying visibility.

Use explicit collaboration request states (requested, accepted, declined, expired, revoked). "Request to join" records desired resource and capability; acceptance by an authorized owner grants the least required capability through that resource's existing membership/action API. Separate graph watching, document editing, conversation membership, meeting participation, run-tail access, terminal control, and dispatch. Approving the graph does not approve them all. Joining a finished job can open discussion/artifacts; it should not fabricate a live session.

### Delivery shape

1. Add backend contract and source-authoritative identity/access adapters, persistent sharing settings and lifecycle projection.
2. Ship self-preview and viewer-filtered summary graph first with representative real sources, plus sharing-off/revocation and cross-viewer tests.
3. Add shared library graph canvas/status/edge selection/accessible list, register app split/full-page integration.
4. Add reference cards and typed collaboration request/grant adapters per resource kind.
5. Verify history across restart/day boundaries, out-of-order events, disconnected source, private endpoint/edge combinations, revoked shares, reduced motion, graph selection preserved across updates, and rejection of read-to-control escalation.

No deployment, account changes, test suite runs, or implementation was performed for this research.
