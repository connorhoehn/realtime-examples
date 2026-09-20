# Active Now — design and implementation handoff

**Owner:** Connor Hoehn  
**Date:** September 20, 2026  
**Status:** Approved interaction direction; production integration remains to be implemented and verified.  
**Audience:** Codex working in the existing application and component repositories.

## 1. Build this experience

Extend **Active Now** in Social so a peer can discover someone's voluntarily shared work, open a graph of their current activities beside chat, trace the inputs and outputs, inspect authorized artifacts, and reference that work in the conversation.

The entry remains a **circular avatar bubble** under the existing **Active Now** label. Shared work has a pulsing activity indication while fresh work is running. The main surface is a graph of related work, with clear boundaries between independent efforts. Current work receives the most attention; earlier activity supplies compact context.

Use the application's existing Social shell, pipeline node components, buttons, cards, and panel components. This feature observes and explores work. Pipeline authoring remains in the existing Pipelines feature.

### Authoritative visual references

- [Latest split-view prototype, including the real Social UI components](/Users/dev/Documents/Codex/2026-09-19/goal-image-1-so-there-is/outputs/active-now-social-shell-preview.html)
- [Full-view prototype with parallel activity groups](/Users/dev/Documents/Codex/2026-09-19/goal-image-1-so-there-is/outputs/active-now-parallel-activities-preview.html)

The split preview can expand into full view. Both exports share the latest implementation. This document and those two previews supersede earlier concept boards and screenshots where their layouts conflict.

The previews contain sample data, a fixed sample clock, local-only messages, and simulated transcript answers. They demonstrate presentation and interaction, not a working production integration. The **2 / 3 / 5 activities** selector is a fixture control; omit it from the production interface.

## 2. Design requirements to preserve

1. Keep the label **Active Now**.
2. Use avatar bubbles with presence and work-sharing indications, not a row-based presence list.
3. Open shared work in the existing side-panel area where documents and whiteboards open.
4. In split view, chat is on the left and the work graph is on the right.
5. In full view, chat is absent. **Never place chat, a chat history, or its composer at the bottom of the right inspector.** Discussing or referencing work returns to the left chat in split view.
6. Open at **Now**, with current efforts first. Explore backward using the compact timeline.
7. Preserve the graph's source relationships. Do not replace it with a social feed or chronological activity list.
8. Reuse the existing pipeline node appearance, buttons, Social cards, and inspector chrome.
9. Give parallel, independent efforts visibly separate groups. Two active efforts sit side by side when the desktop canvas supports it; additional efforts compact and wrap intelligently.
10. De-emphasize past nodes, give direct inputs intermediate emphasis, and make active nodes opaque and clear.
11. Represent a presentation as one artifact with revisions. Feedback is a small circular chat badge attached to the artifact, not a separate “Connor's review” node.
12. Keep nodes, connection labels, ports, and badges legible and free of overlap or clipping.

## 3. Reference user journey

Connor starts at 08:00. He opens cloud terminals, works on two internal sprint items with agents, commits, runs builds, and updates the items. At 08:30 he joins a planning meeting. The meeting produces a transcript and action items. He updates the release-plan document. He then uses meeting notes and project documents to generate a sprint-review presentation with cloud agents. He reviews v2 while v3 generates. In a separate cloud session, coverage tests continue for WORK-144.

A peer clicks Connor's Active Now avatar. They immediately see the presentation effort and the independent coverage effort. They can inspect the available presentation, see that the next revision is generating, and trace its inputs. They can inspect a shared transcript, ask “Anything for me?”, and follow the answer's supporting citations. They can attach a specific artifact, revision, transcript passage, or relationship to a message draft.

“Jira” and “Confluence” in the original scenario refer to **the application's internal work items and Documents**. External Jira, Confluence, or SharePoint integration is not required to demonstrate this journey. Transcripts should resolve through the application's existing recording/document storage and authorization.

### Graph shape

```text
SPRINT REVIEW — one effort

  Planning meeting → Transcript ──────────────┐
                                            ↓
  Project documents ───────────────→ Generate presentation → Sprint review
                                     tools: Slides,          v2 available
                                            Charts, Files   v3 generating
                                                            [feedback: 2]

COVERAGE CHECKS — independent effort

  Cloud project / WORK-144 → Cloud terminal
       contextual input       tests running
```

Show provenance supplied by actual source events or explicit user links. Working on two resources at similar times does not establish a relationship between them. Tool annotations describe the generation process; each tool does not need its own node.

## 4. Screens and interactions

### Social shell

Keep the application's existing navigation and Social layout. The left rail contains:

- Chat header with new-chat and collapse controls, followed by search.
- Activity and Mentions destinations.
- Active Now avatar bubbles with names below them.
- Teams, Direct Messages, then Channels.
- Existing DM rows with colored avatars, presence, timestamps, truncated previews, and a soft selected background.

The conversation header contains avatar/name, phone/video actions, and **Chat / Files / Documents / Pinned / Calls** tabs beneath the identity row in a split pane. Use the existing conversation renderer and rich composer. Incoming messages align left; outgoing messages align right with the existing lavender treatment and sent status. A short conversation rests near the bottom of the message area.

The current application already owns this shell. The prototype's `SocialRail.tsx` and `ChatPane.tsx` are visual integration examples; do not replace the real application's message, call, or conversation logic with the prototype's local sample behavior.

### Entry points

| Entry | Result |
| --- | --- |
| Shared-work avatar | Open that person's authorized graph in split view; use their DM when initiating a peer conversation. Preserve the previous conversation's draft. |
| Existing document/work card → Open | Open the referenced work beside the current chat. Preserve the current draft and conversation. |
| Existing agent-run result → Open | Open the resulting artifact/work context. Keep disclosure and Accept/Reject actions separate from opening it. |
| Expand | Hide the left conversation pane and give its space to the graph. Keep the Social rail. |
| Return to split view | Restore the originating conversation and unsent draft. |
| Node or edge selection | Open contextual details in the existing right-side inspector. |
| Feedback badge / Reference in chat | Return to split view and attach or reveal the relevant context in the left conversation. Do not send automatically. |
| Close graph | Return to the conversation without discarding its state. |

If the selected work belongs to a different person than the current conversation, make the destination conversation explicit. Never silently insert a reference into an unrelated draft.

### Right inspector

Start with the inspector closed so the canvas has room. Reuse existing panel headers, tabs, buttons, and details components. Open it when a node or edge is selected.

- **Presentation:** authorized preview, available revisions, generating revision state, slide navigation, Open presentation, Reference in chat.
- **Transcript:** Transcript and Ask tabs; speaker/timestamp excerpts; an answer with transcript citations and authorized artifact references; Open transcript and Reference in chat.
- **Generation:** run status, authorized inputs, tools, output and failure/retry details supported by the existing run UI.
- **Terminal:** associated cloud project/work item, session status, available observation action. Offer control only if separately supported and authorized.
- **Relationship:** readable relationship, authorized endpoints, context/time, and Reference in chat.

A transcript Q&A tab is a query against an artifact, not a second peer-chat surface. Do not add a peer Discussion tab, chat bubbles, or message composer to this inspector.

## 5. Timeline and state continuity

Use a compact timeline directly above the graph. Put the selected interval and previous/next controls, Following now / Back to now, and duration selector in a short control row. Below it, show event markers and a range track with two handles. Avoid the earlier oversized heading and “Working on now” banner that consumed the graph's height.

**Initial state:** current local day, last 15 minutes, following live work. Provide 15 minutes, 30 minutes, 1 hour, and full-day intervals. The day is interpreted using the graph scope's IANA timezone; display that timezone where it can be understood without crowding the toolbar.

- Move either range handle or step backward to stop following live time.
- Back to now restores a moving window with the chosen duration.
- Order current efforts before recent completed efforts. Within a graph, layout follows relationships rather than event timestamps.
- Keep necessary authorized upstream context even if it predates the selected interval. Distinguish that context visually.
- For a historical interval, render statuses and available revisions as of the interval's end. Do not display a revision, transcript, feedback count, or result that did not exist then.
- If exact historical reconstruction is unavailable, expose an honest recent-work view until the data path supports replay. Do not label a latest-state graph as a historical snapshot.
- Day boundaries and daylight-saving changes must use the shared day-window utilities, not fixed 24-hour arithmetic.

Preserve person/day/timezone scope, selected interval, following mode, selection, focused effort, source disclosures, viewport, and inspector selection through split/full transitions. Preserve rich-text drafts, references, and staged attachments by conversation. Scope viewer-specific caches to the authenticated viewer and organization; clear unauthorized data after identity or access changes.

The existing workspace store currently persists selection and viewport. Extend that store for the additional view state rather than building an unrelated second graph state system. Avoid copying the prototype's global reference string or fixed sample times into production.

## 6. Node and edge presentation

| Tier | Meaning | Treatment |
| --- | --- | --- |
| Earlier context | Past meeting, earlier document, completed source artifact | Compact node, muted fill/border, reduced emphasis. Prototype uses approximately 48% opacity. |
| Immediate input | Resource directly feeding current work, such as WORK-144 or a transcript | Intermediate emphasis, lightly tinted border/fill. Prototype uses approximately 80% opacity. |
| Current work | Running generation, active output, terminal doing current work | Opaque node, clear status, stronger blue/purple boundary and active connection treatment. |

Those opacity values describe the prototype, not a requirement to reduce text contrast below an accessible level. In production, prefer muting surfaces, borders, and secondary details while retaining readable labels. Hover, focus, and selection reveal full detail. State must remain understandable without color or motion.

Specific behavior:

- The cloud project/work-item node is an input. An active terminal does not make the work item itself a running process.
- A presentation node shows available versions and a separate pending generation state. “v3 generating” cannot open a completed v3 preview until it exists.
- A small feedback badge annotates the artifact. Its count and content must use the same access rules as the discussion.
- Generation tools appear as compact annotations using existing chips.
- Past edges are subdued. Animate an edge only when its represented operation is currently running and the source is fresh. Do not animate every relationship adjacent to a running node.
- Respect reduced motion. A static status label/indicator must convey the same information.
- Edge labels sit in reserved space outside node bounds. Account for the entire label pill, not just the path midpoint. Selecting a label must select its relationship.

Presence, shared-work availability, human review activity, process status, and source freshness are independent signals. A background agent may run while its owner is away. A connected terminal alone does not prove the person is working. Expired heartbeats stop the live pulse and produce a stale/delayed indication; they do not fabricate a completed or idle work transition.

## 7. Parallel efforts and responsive layout

Use a subtle boundary and title around each work effort, using `TitledFrame` or an equivalent composition of that existing component. These are groups on one graph canvas, not a feed of activity cards.

### Group identity

Prefer a stable source-backed effort identity: a work item, run lineage, or explicitly associated work session. Do not group everything by day, person, or node kind. Sharing a project document must not merge all of its consuming efforts into one enormous connected component.

A source used by several efforts may have multiple visual instances, provided they resolve to the same canonical authorized entity/reference. Keep presentation instance IDs separate from domain IDs. Derive group titles, counts, and source summaries only from viewer-authorized data.

### Packing rules

1. Preserve meaningful left-to-right input → process → output flow.
2. With two active efforts on a desktop canvas, place their groups on the same row when readable. A narrower split pane can compact the internal graph while preserving separation.
3. With three or five efforts, first collapse secondary historical inputs behind a reversible “N sources” disclosure and condense artifact previews. Then pack whole groups into balanced rows/columns.
4. Do not interleave nodes from unrelated groups or imply connections between their borders.
5. Full view uses more generous spacing than split view. The prototype starts around 64 canvas units between groups in full view and 36 in split view; tune against measured node bounds.
6. Provide Focus for one effort and All activities to return. Preserve the previous overview viewport.
7. Prefer compaction, focus, and pan/zoom over reducing an entire five-effort canvas to unreadable text. Do not silently hide active work; any collapsed extra efforts need a labeled, reachable disclosure.
8. Keep positions stable during ordinary status updates. Fit on initial opening, explicit Fit graph, relevant mode/size changes, or topology changes when appropriate. Do not reset a user's pan/zoom on every heartbeat.

### Sizing and clipping

Measure actual rendered node dimensions after layout, including wrapped titles, previews, tool chips, feedback badges, and edge labels. Reserve a gutter for canvas controls. The prototype starts with 24 top, 32 left/right, and 72 bottom canvas padding, and caps automatic enlargement at 120%; manual zoom is separate.

Those constants are starting values, not a substitute for viewport tests. At ordinary desktop sizes the important node title/body should remain readable without zooming. Validate the live split pane, full view, and inspector-open view. Do not force the page wider to make the graph fit.

## 8. Existing implementation to extend

The paths below were inspected locally on September 20, 2026. This is source evidence, not a claim that every integration works at runtime. Re-read the current checkout and applicable repository instructions before editing; other tasks may be changing these files.

### Application host — `/Users/dev/Projects/realtime-examples`

| Path relative to repository | Responsibility |
| --- | --- |
| `frontend/src/pages/MessagesPage.tsx` | Real Social rail, Active Now entry, conversation renderer, panel integration, message references. |
| `frontend/src/chat/workGraphPanel.ts` | Person/day/timezone panel parsing, selection and full-page routes. |
| `frontend/src/work-graph/WorkGraphPanel.tsx` | Authorized provider, controlled graph, action exchange, reference insertion, owner sharing controls. |
| `frontend/src/work-graph/WorkGraphView.tsx` | Converts the existing client graph into controlled renderer props; shared by split and full routes. |
| `frontend/src/work-graph/WorkGraphFullPage.tsx` | Full-page host for the same work graph. |
| `frontend/src/work-graph/workspace.tsx` | Scoped selection/viewport state and pending references; extend for view continuity. |
| `frontend/src/work-graph/OwnerWorkGraphControls.tsx` | Existing sharing/grant flow. |
| `frontend/src/work-graph/MessageWorkReferences.tsx` | Authorized work references in chat. |
| `src/work-graph/` | Gateway source hooks, publication and subscriptions. |

### Shared UI — `/Users/dev/Projects/ui-components`

| Existing components | Intended reuse |
| --- | --- |
| `ConversationRail`, `RailSectionHeader`, `ActivePeopleGrid`, `SearchInput` | Existing Social navigation and avatar grid. |
| `ChannelHeader`, `Tabs`, `Avatar`, `PresenceDot` | Conversation identity, tabs and presence. |
| `RichChatComposer`, `MessageBody` | Rich input and safe message rendering. Keep the real host's editor lifecycle and attachments. |
| `DocumentActivityCard`, `AgentRunCard` | Existing cards that open shared work; maintain suggestion-review behavior. |
| `ChatSidePanelRegistry` / `ChatSidePanelFrame` | Shared split/full panel chrome and routing. |
| `components/graph/work/WorkGraph.tsx` and `types.ts` | Current controlled graph boundary and sanitized UI contracts. Refactor its composition toward this design. |
| `WorkInspector`, `WorkActivityTimeline`, `WorkReferenceCard`, `WorkSharingControls` | Extend presentation while preserving existing interactions and authorization-aware inputs. |
| `components/pipelines/nodes/BaseNode.tsx` | Compact resource-node appearance. |
| `components/pipelines/nodes/agent/AgentNode.tsx` | Generation/agent-node appearance. |
| `components/pipelines/nodes/server-step/ServerStepNode.tsx` | Appropriate process-step appearance. |
| `components/pipelines/canvas/edges/AnimatedEdge.tsx` | Existing edge and label appearance. |
| `TitledFrame`, `Chip`, `Button`, `IconButton`, `Select`, existing icons | Effort boundaries, tool annotations and controls. |
| `components/compute/components/ComputerLab.tsx` | Candidate for authorized compute drilldown; it is not the activity overview itself. |

The existing `WorkGraph` composition includes a separate entity list and inspector. Change the default composition to a canvas with an on-demand inspector. A keyboard-accessible alternate list can remain available on demand; it must not become the main visual experience.

Production imports should use supported package exports. The prototype imports local source files directly to reuse actual components; do not ship those absolute filesystem imports. If pipeline primitives are too coupled to editing/runtime contexts, extract a shared presentational layer within `ui-components` and let both pipeline and work views consume it. Do not clone their styling into a competing node system or expose pipeline execution controls accidentally.

### Shared contracts and backend

| Repository | Existing extension points |
| --- | --- |
| `/Users/dev/Projects/realtime-modules` | `src/work-graph/contracts.ts`, `projectEvent.ts`, `filterForViewer.ts`, `dayWindow.ts`, references and client work-graph hook. |
| `/Users/dev/Projects/platform-api` | `src/work-graph/policy.ts`, `orchestrator.ts`, `runtime.ts`, source mappers and durable projection/repository services. |
| `/Users/dev/Projects/aws-agentcore` | `middleware/src/work-graph/` compute producers, mapping and capability sessions. |

The existing UI contract already includes node/edge IDs, node kind, status, disclosure, timestamps, capabilities, selection, viewport, day/timezone, source health, open/reference/collaboration callbacks, and loading/empty/partial/error states. Preserve this boundary and extend it deliberately. Avoid introducing a separate unauthorized “activity” endpoint just for this renderer.

## 9. Data flow and production gaps

```text
Existing document, meeting, conversation, pipeline and compute events
    → authenticated ingestion and durable work-graph projection
    → sharing grants + current source permissions, evaluated for the viewer
    → existing authorized snapshot / live-update transport
    → client graph state
    → view adapter: interval, efforts, emphasis, compaction, measured layout
    → reused nodes, edges, inspector and existing chat references
```

The graph itself should be deterministic application logic. It does not require a model call per event, node, frame, or layout. Agents run the user's generation/coding work. A transcript question may invoke an authorized AI query. Neither a model nor a browser should invent the source permissions or provenance relationships.

### Extend contracts only where needed

Before adding fields, inspect the current shared contracts and source metadata. The following are required semantics, **not a declaration that these exact fields already exist**:

- Stable effort identity and authorized effort title/context.
- Distinct machine, terminal-session, agent-run, project and work-item identities.
- Explicit consumed-input and produced-output relationships across sources.
- Artifact identity, available revisions, pending revision/run, and authorized preview reference.
- Feedback annotation/reference and viewer-authorized count.
- Source freshness independent from process lifecycle.
- View-state interval, following mode, group disclosure/focus, and originating conversation.
- Historical event/revision information sufficient for accurate as-of rendering.

Prefer presentation-derived emphasis and geometry over persisting coordinates or opacity in backend events. Keep capabilities and source metadata server-derived. Map visual relationships to the existing relationship vocabulary consistently; document canonical direction if a visual input arrow reverses a stored `derived-from` relation. Maintain canonical IDs when referencing an edge.

### Verify these known risk areas before calling the feature complete

Earlier source research identified the following gaps. They may have changed since that inspection; reproduce or close them against the current checkout rather than treating them as confirmed current defects:

| Area | Verification / completion needed |
| --- | --- |
| Cross-source lineage | Existing metadata such as `producedByRunId`, `artifactIds`, and explicit resource links must actually create authorized document/transcript/run/output connections. |
| Compute identity | Multiple sessions on one machine remain distinct. Project/work-item/agent references resolve through source-owned authorization. Heartbeats do not overwrite run lifecycle. |
| Meetings | Distinguish live attendance from completed recordings. A recording-ready event does not establish every attendee or a live join capability. |
| Terminal sharing | Verify what observation/control actually does. A status read or cancel API is not shared terminal output or interactive input. |
| Revocation | A source ACL change must remove affected nodes, edges, previews, and references from an already-open peer view, even without a graph-content change. |
| Reliability | Check durable event handoff, deduplication, out-of-order transitions, replay/reconnect, outbox pagination and reconciliation after missed updates. |
| Time | Confirm local-day scopes, non-UTC updates and historical reconstruction without disruptive repeated graph clearing or future-data leakage. |

More detailed prior investigation: [backend and source research](/Users/dev/Documents/Codex/2026-09-19/goal-image-1-so-there-is/outputs/active-now-implementation-research.md). Use it as an investigation index, not as the current design authority or a substitute for verification.

## 10. Sharing and collaboration rules

Sharing is voluntary and has an explicit audience. “Public” in this scenario means shared with the selected people, conversation, or workspace audience; it does not mean publish everything to the internet.

- Effective access is the intersection of the owner's sharing grant and the viewer's current source-resource permissions.
- Filter before delivering graph data. CSS opacity, a lock icon, or hiding an inspector is not access control.
- Edges cannot expose hidden endpoints. Hide private entities entirely unless disclosing their existence is explicitly allowed; only then show the server-sanitized restricted placeholder.
- Apply filtering to group titles, counts, timestamps, thumbnails, tool metadata, revisions, feedback badges, transcript answers and citations as well as nodes.
- Reauthorize opening a resource, resolving a chat reference, querying a transcript, and joining/observing/controlling a session.
- Pause, stop, expiry, membership changes, and source ACL revocation must stop access and clear cached unauthorized content in open views. Stopping disclosure and deleting retained history are separate actions.
- Terminal observation and terminal control are distinct capabilities. Do not give a peer the owner's compute client, raw session credentials, or unrestricted fleet data.
- Asking “Anything for me?” uses the authenticated viewer and the transcript they may access. Answers cite permitted passages; unavailable capability or permission produces a clear unavailable state, not a sample answer.
- Referencing work adds a structured attachment to a draft. Sending requires the user's normal Send action. Recipient resolution must remain safe if access later changes.

## 11. Implementation sequence for Codex

### Stage A — establish the integration boundary

Inspect repository instructions and current changes. Trace one existing avatar → graph snapshot → node open → reference → revoke path. Identify which findings above still apply. Record current package exports and tests. Agree on shared contract additions before concurrent edits to their consumers.

Deliverable: a small file-level plan grounded in the current repositories, with contract changes and genuine blockers called out.

### Stage B — integrate the approved UI using fixtures behind the existing graph interface

Refactor the reusable WorkGraph composition and host state. Implement now-first controls, emphasis tiers, effort boundaries, two/three/five-effort packing, on-demand inspection, feedback annotations, revision presentation, and split/full continuity. Keep the application's real Social shell and cards. Add representative fixtures for restricted content, long labels and delayed sources.

Deliverable: the approved interaction in the real app behind its existing development/feature mechanism. Fixture mode must be explicit and never masquerade as live shared work.

### Stage C — connect one genuine shared-work journey

Wire actual meeting → transcript and project-document inputs into a generation run and its presentation revisions. Add a separate work-item → terminal effort. Use the existing publishers, reducer, policy, provider, action exchange and reference path. Add missing explicit relationships and distinct source identities.

Deliverable: two signed-in users can exercise the presentation-plus-coverage scenario using real source state.

### Stage D — permissions, live behavior and artifact actions

Verify live/stale transitions, reconnect, revocation, historical state, version authorization and transcript query citations. Wire the available compute observation capability truthfully. If full terminal I/O needs a new source adapter, implement it as a separate bounded capability; do not claim it from the status-only milestone.

Deliverable: the same journey works with private meetings, partial sharing, delayed sources and access removal.

### Stage E — visual and regression acceptance

Run relevant unit/integration tests and actual browser checks at the viewports below. Compare against the latest prototype and the real Social shell. Capture split/full/inspector/three-effort/five-effort screenshots. Review the final change for accidental chat, pipeline, document, or compute regressions.

Deliverable: reviewable changes, screenshots, test evidence, and an accurate list of remaining limitations. A built HTML mock or passing fixture tests alone do not complete production integration.

### Optional division across Codex shells

If using several shells, use one coordinator and bounded workstreams with separate branches/worktrees. Agree on contracts first, then parallelize independent work:

| Workstream | Primary ownership | Handoff |
| --- | --- | --- |
| Coordinator / app integration | `realtime-examples` host state, panel routing, chat references, end-to-end verification | Integrates compatible changes and maintains the acceptance checklist. |
| Shared UI | `ui-components` work renderer, reused node composition, timeline, effort layout, inspector | Controlled components, fixtures, visual/interaction tests. |
| Sources / projection | `realtime-modules` contracts and projection plus the relevant gateway/platform/compute producers | Real identities, explicit lineage, revision/state events; contract fixtures. |
| Authorization / action delivery | `platform-api` policy/action paths and capability-scoped compute integration | Viewer filtering, revocation, source actions, negative-permission tests. |

Assign a single owner to each shared file. The source and authorization workstreams must coordinate on platform/compute files instead of editing the same modules independently. Do not launch every repository rewrite at once. Agent effort should go into integration and verification, with the prototype defining the visual destination.

## 12. Acceptance checklist

| ID | Required evidence |
| --- | --- |
| UX-01 | Active Now retains its label and circular bubbles; fresh shared work pulses; stale work stops pulsing; online presence stays distinct. |
| UX-02 | Existing document and run cards open beside the left chat. Suggestion Accept/Reject remains separate. |
| UX-03 | Split → full → split preserves rich draft, attachments, reference, conversation, time range, graph focus and selection. |
| UX-04 | Full view and its right inspector contain no peer-chat history, Discussion tab, or message composer. Feedback/reference actions restore left chat. |
| UX-05 | Initial opening shows current work and the last 15 minutes. Timeline handles, stepping and Back to now work. Earlier/future revisions render correctly. |
| UX-06 | Presentation flow includes compact meeting/transcript/project-doc inputs, generation with tool annotations, one versioned output, and a feedback bubble. No separate review node. |
| UX-07 | WORK-144 is an intermediate-emphasis input to the active terminal; unrelated efforts have separate boundaries. |
| UX-08 | Two efforts use horizontal space; three/five compact and pack without interleaving; sources can be restored; Focus and All activities work. |
| UX-09 | Long names, edge-label pills, ports, badges and active nodes do not overlap or clip in split/full/inspector-open views. Current node text remains readable. |
| UX-10 | A live status update does not reset user zoom or rearrange an unchanged graph. Resize/fit does not overscale or crop it. |
| DATA-01 | Connections are supported by source provenance. Parallel terminal sessions retain separate identities. |
| DATA-02 | Human presence, source health, process lifecycle, artifact availability and sharing freshness can change independently. |
| DATA-03 | Out-of-order/duplicate events, disconnect/reconnect and missing-source recovery do not invent completion or duplicate nodes. |
| ACL-01 | A private meeting and transcript are absent for an unauthorized peer, including their titles, metadata, counts, previews and derived references. |
| ACL-02 | Source ACL changes, grant expiry and stopped sharing remove previously visible content from an already-open peer view. |
| ACL-03 | A reference resolves per recipient and becomes unavailable safely after revocation. Query citations and artifact versions are also authorized. |
| ACL-04 | Observe-terminal never permits terminal input. Unsupported control is not presented as available. |
| A11Y-01 | Avatar, timeline, nodes, relationship labels, source disclosures, feedback and inspector actions are keyboard reachable and named; reduced motion works. |
| APP-01 | Real Social conversation lists, composer, call controls, document openings and pipeline authoring retain their existing behavior. |

Suggested browser matrix: 1440×900 and 1920×1080 desktops, the user's wide desktop around 2560×1440, plus a constrained 1280×800 viewport. Exercise split/full, inspector open/closed, rail expanded/collapsed, 2/3/5 efforts, long labels, browser zoom, loading/empty/partial/error, reduced motion and revoked access. These are verification targets, not a new fixed-size layout specification.

## 13. Prototype implementation and verification notes

Editable prototype source:

`/Users/dev/Documents/Codex/2026-09-19/goal-image-1-so-there-is/work/component-preview/`

| File | Useful reference |
| --- | --- |
| `App.tsx` | Split/full arrangement, compact timeline, graph and inspector composition. |
| `SocialRail.tsx`, `ChatPane.tsx`, `shared.ts` | Actual library components used to match the current Social shell. |
| `graphComponents.tsx`, `node-content.css` | Reused pipeline nodes, feedback badge, tools, effort frame and emphasis. |
| `activityLayout.mjs`, `viewport.mjs` | Prototype effort packing and fit margins. Replace hardcoded fixture IDs/geometry assumptions with measured production data. |
| `timeline.mjs`, `graphData.mjs` | Illustrative temporal projection and 2/3/5-effort scenarios. These are not production source adapters. |
| `Inspector.tsx` | Artifact/transcript presentation and left-chat reference behavior. |
| `interaction.test.tsx`, `edge-layout.test.tsx` | Prototype interaction and label regressions. |

At handoff, the latest prototype build passed. Its two Vitest files passed **26 tests**, and the separate timeline, parallel-layout and viewport geometry checks passed. These are fixture/jsdom/geometry checks; they do not establish production authorization, live-source correctness, or browser visual acceptance. Run those in the real application during integration.

The prototype can guide component composition and expected behavior. Do not paste its exported HTML bundle into the app or carry over sample identities, fixed time, simulated Ask responses, no-op call notices, local-only chat handling, or absolute source imports.

## 14. Starting instruction to give Codex

> Implement the Active Now experience described in this document in the existing application. Use the linked latest split/full prototypes as the visual reference and preserve the real Social shell. Inspect the current repositories and their instructions first. Reuse the existing work-graph provider, contracts, sharing policy, references, pipeline node appearance and UI components. Begin with a file-level plan and one integrated slice; extend missing source relationships and capabilities rather than inventing sample production data. Keep chat exclusively on the left in split view and absent in full view. Follow the acceptance checklist, verify the result in the real browser, and report completed behavior, test evidence and remaining gaps accurately.
