# Active now: shared work graph

Research date: 2026-09-19. This is an implementation proposal, not a claim that the feature ships today. The request is to research the full experience; no application behavior was changed for this report.

An independent GPT-6 Astra agent using ultra reasoning inspected the compute and graph foundations. Its detailed source/API findings are preserved in [the compute research appendix](ACTIVE-NOW-COMPUTE-RESEARCH.md).

Inspected baselines: realtime-examples `54d27d92`, ui-components `3b0a7e57`, aws-agentcore `818b6ba`, platform-api `828f84a`, realtime-modules `27c66b2`. The application's installed realtime-modules pin is `df2b0aff9b708cc08d46d9cffe28d58175d4e049`; library checkout findings need verification against that pin before implementation.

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
| Split panel registry | `realtime-examples/frontend/src/chat/sidePanels.tsx` | Already registers document, graph, run, and pipeline bodies. Add a `work` renderer and stable URL reference rather than another bespoke split shell. |
| Expanded panel | `realtime-examples/frontend/src/pages/MessagesPage.tsx`, `sidePanelIsWhiteboard`, `boardExpanded` | Expand/restore currently depends on whiteboard kind. Generalize panel capability/state for work graphs and preserve existing whiteboard behavior. |
| Small graph viewer | `ui-components/src/components/graph/NodeGraph.tsx`, `types.ts`, `graphPanelRenderer.tsx` | SVG pan/zoom, deterministic layouts, selectable keyboard-accessible nodes. Current edges lack IDs, selection, status, and timestamps; animation is deliberately absent. Existing graph support alone does not satisfy the request. |
| Panel data extension | `platform-api/src/chat/chatPanelProviders.ts`, `routes/chatPanels.ts` | Providers receive a user ID. Existing route falls back to run context when a provider returns null. A protected work graph should use a dedicated authorized endpoint; denied work requests must not fall through into generic run lookup. |
| Activity input | `realtime-examples/frontend/src/hooks/useActivityBus.ts`, `src/realtime-fanout/activity/GatewayActivityService.ts`, `activity/adapters/RedisActivityHistoryStore.ts` | Existing shared broadcast and capped, expiring history can inform event integration, but cannot be the private per-person daily graph store or transport. |
| Document and pipeline activity | `realtime-examples/frontend/src/components/doc-editor/useRoomActivityNotices.ts`, `components/pipelines/hooks/usePipelineActivityRelay.ts` | Existing UI events show useful vocabulary. Browser relays are incomplete when a browser is closed and should not establish authoritative edits/run provenance. Add server-side source adapters. |
| Recording access | `platform-api/src/routes/recordings.ts`, `lib/authorize.ts` | Existing recording routes consult access policies and return transcript processing state. Reuse those resource decisions; graph sharing is an additional gate, not a bypass. |
| Chat sharing | `realtime-examples/frontend/src/hooks/useShareToRoom.ts`, `useDocumentShare.ts` | Existing explicit share/send flows and persisted message metadata offer integration points. Add a typed work reference whose preview resolves under each reader's current access. |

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
WorkSession: id, organizationId, actorId, startedAt, endedAt?, expiresAt,
             sharingState, audience, timezone
WorkNode: id, kind, sourceRef, actorId, sessionId, label,
          state, startedAt?, updatedAt, endedAt?, policyRef
WorkEdge: id, fromId, toId, relation, sourceEventId,
          state, startedAt?, updatedAt, policyRef
WorkReference: version, actorId, day, timezone, sessionId?,
               nodeId? | edgeId?, eventId?
```

Node kinds include project, terminal, agent, run, document, change, conversation, meeting, transcript, and task. Relations include works-on, runs-in, operates-on, produced, edited, attended, discussed, and derived-from. Record a relation only with explicit provenance or a user-confirmed link; temporal proximity does not prove causality.

Use stable opaque IDs, including edge IDs, so a chat reference still identifies the same relationship after layout changes. Distinguish references to a historical event from current resource state. Store UTC times and a chosen IANA timezone; resolve “today” to a precise interval, including daylight-saving boundaries and sessions spanning midnight.

Proposed API boundaries:

| Operation | Responsibility |
| --- | --- |
| `GET /api/work/people/:personId/graph?day=…&timezone=…` | Authorized snapshot, graph revision, pagination, and capabilities for this viewer. |
| `POST /api/work/sharing-sessions` | Start voluntary sharing for selected resources/audience with expiration; derive actor and organization from authenticated context. |
| `PATCH /api/work/sharing-sessions/:id` | Owner-authorized pause, stop, audience changes, and node/edge disclosure changes with optimistic concurrency. |
| `POST /api/work/references/resolve` | Resolve a batch of opaque chat references under the current reader's policies; no automatic permission grant. |
| Work subscription | Authorized snapshot cursor followed by viewer-specific upsert/remove deltas, including revocations; bounded replay and snapshot fallback. |
| Collaboration request | Source-specific invitation requesting a named capability, with accept/deny/expiry; reauthorize the actual source action on use. |

Validate every requested person, date range, resource, edge, and cursor. Paginate large days and aggregate old completed work into expandable groups so the graph stays readable. Bound fan-out and authorization lookups; batch resource decisions where supported without caching an allow beyond its policy revision. Selection and viewport should survive updates, and failures in one source should appear as an explicit partial-data state rather than a fabricated empty day.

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

Recommended defaults: sharing starts off; select specific resources and audience; stop/expiry removes the live sharing indicator; historical visibility remains governed by explicit sharing policy; private items are absent rather than locked unless existence disclosure is allowed. Retention and audience defaults should be configurable rather than hardcoded into the renderer.

The largest integration risks are compute ownership/observer permissions, consistent resource authorization across systems, durable source events, and revocation. Rendering a graph is a smaller part of the work. The research does not verify a live multi-user prototype or claim those gaps have been implemented.
