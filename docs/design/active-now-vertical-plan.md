# Active Now upgrade — vertical implementation plan

Status: implementation authorized as an active goal, 2026-09-20. Reconciled against the supplied design handoff and new Social-shell prototype. This document defines the full scope; current progress and evidence live in [the implementation ledger](active-now-implementation-progress.md). Proposed contract names and operational budgets below remain engineering decisions to validate in Stage A; they are not claims about existing support.

## Target and references

- Upgrade the existing Social chat `work-graph` panel, including the Carol demo at `/social/chat/c/general?as=frank&panel=work-graph%3Adev-carol&panel.day=2026-09-20&panel.timezone=America%2FNew_York`.
- Primary specification: [Active Now design handoff](/Users/dev/Documents/Codex/2026-09-19/goal-image-1-so-there-is/outputs/active-now-codex-design-handoff.md).
- Primary prototype: [Social split view](/Users/dev/Documents/Codex/2026-09-19/goal-image-1-so-there-is/outputs/active-now-social-shell-preview.html). SHA-256 inspected: `cefc1855f0ba6817f9c48b28bed3701b1279adef61d29791401bccf8081e0bed`.
- Companion prototype: [Full view](/Users/dev/Documents/Codex/2026-09-19/goal-image-1-so-there-is/outputs/active-now-parallel-activities-preview.html). Both exports now share the latest source; filenames alone do not identify the older design.
- Its editable source is in the sibling `work/component-preview/` directory. This is the source of the prototype behaviors below, not a deployed implementation.
- The supplied handoff takes precedence over prototype shortcuts and earlier concept boards. Earlier research is an investigation index, not a runtime audit or design authority.
- This planning pass inspected source and exercised the static prototype. It did not validate every backing service or perform a new security audit. Older handoffs contain stale completion estimates and artifact warnings; current source and installed build verification must supersede them.

## Product invariants carried forward

1. Keep Active Now and its circular avatar bubbles. Peer entry opens an authorized split panel and may initiate that peer's DM; work-card entry keeps its originating conversation. Make the conversation destination explicit and preserve each conversation's draft, attachments, references, and scroll position. Full view is a deliberate transition and contains no peer chat.
2. A person's day contains independent activities. Connect resources only when their relationship is supported by the source or explicitly confirmed by the owner. Same person, day, project, or cloud machine is insufficient evidence.
3. Reuse existing pipeline nodes, runtime, approvals, run details, document components, and chat. Activity is an authorized view over that work.
4. Distinguish online presence, opt-in sharing, current human attention, and background agent execution. One does not prove another.
5. Sharing and source permissions apply to nodes, relationships, previews, revisions, timelines, aggregate counts, and references. Opening or controlling the underlying resource requires its own authorization.
6. Internal documents and work items fulfill the earlier Confluence/Jira scenario. Do not introduce external connectors just to reproduce that example.

## What the reference prototype actually does

| Behavior | Observed implementation | Production implication |
| --- | --- | --- |
| Graph components | Shared `BaseNode`, `AgentNode`, `ServerStepNode`, `AnimatedEdge`, `TitledFrame`, and chat panel components on React Flow | Compose library primitives through supported exports; remove the prototype's absolute source imports |
| Parallel activities | Separate titled frames; scenarios with 2, 3, or 5 efforts | Define durable or derived effort membership with real provenance; do not hard-code scenario IDs |
| Density | Uniform 200px node width; variable heights; source folding and condensed deck thumbnail at 3+ activities | Agree dimensions and density rules against the revision; retain accessible details when condensed |
| Layout | Whole-group packing, wide/compact candidates, column balancing, focus on one effort, fit-to-view | Replace hard-coded node positions with stable layout rules; avoid moving the canvas on ordinary live updates |
| Time | Fixed 08:00–09:45 fixture; latest 15 minutes by default; 15/30/60-minute/full-day presets; handles move in one-minute steps | The prototype does not implement a real clock, 15-minute snapping, or server-backed historical reconstruction |
| Source context | Recursively includes earlier upstream `input` nodes, but never future sources; moves relevant meeting/doc context into the presentation group | Resolve and authorize needed context outside the selected window without including unrelated history |
| Live edges | Reused edge animation; historical windows disable active-edge animation | Drive live motion from fresh source activity, not a permanent `running` flag |
| Artifact | One deck node; ready v1/v2 remain available while v3 generates | Model logical artifact, immutable revisions, generation attempt, and human review separately |
| Inspector | Closed initially; selection opens detail; full view allocates a sidebar, split view overlays it | Use the existing right inspector; return to the left chat for peer discussion, with focus restoration on close |
| Feedback | Deck badge and “Reference in chat” restore split view and attach context to the existing draft | Persist structured revision/anchor references; do not send automatically or create another chat system |
| Transcript | Hard-coded transcript, answer, and citations | Real Ask must use the existing authorized transcript/agent path and return source-grounded anchors |
| Sharing | Static “Shared with you” text and preselected fixtures | Keep the real application's grant, capability, and revocation machinery; the prototype demonstrates no ACL enforcement |

The prototype also resets focus and selection on range changes, preserves the chat draft through expansion, hides chat in full view, and distinguishes selecting pending v3 from viewing a completed slide. Its review buttons and messages only change local React state.

### New Social-shell behavior and precedence

- `SocialRail.tsx` composes `ConversationRail`, `RailSectionHeader`, `ActivePeopleGrid`, and `SearchInput`. Search, section folding, rail collapse, local channels/teams, and conversation selection work in the fixture. Production retains the existing directory, membership, unread, channel, and team logic.
- `ChatPane.tsx` uses `ChannelHeader`, `MessageBody`, `RichChatComposer`, `DocumentActivityCard`, and `AgentRunCard`. It saves rich editor JSON per channel through unmounts. Its attachments are local file names, its calls display an unavailable notice, and its messages are local state: none of those paths replace the real application.
- Prototype `openActivity`, `openDeck`, and `addReference` all force Connor's DM. The handoff is more specific: only peer-conversation entry chooses that DM; document/run-card opening preserves its source conversation. Reference destination must be visible, never inferred from a global string.
- The handoff requires staged attachments to survive transitions. Editor JSON alone does not preserve the composer's `File[]`, upload state, reply target, or work references.
- The fixture's 2/3/5 selector, fixed 09:45 clock, simulated Ask answer, hard-coded feedback count, and local Accept/Reject state are demonstration controls/data. Omit them from the production surface.
- Default: local day, last 15 minutes, following now, inspector closed. Keep the compact time row; no oversized current-work banner. Keep the alternate accessible entity list available on demand rather than permanently below the canvas.

Browser checks performed on the new export: split initially opens two efforts; expansion removes peer chat; pending v3 has no completed slide; referencing v1 restores split with the unchanged draft and v1/slide-4 reference; switching to Nora and back retains both drafts; five efforts have no page-level horizontal overflow at 1600×1000; historical navigation disables SVG edge motion; no page exceptions occurred during those interactions. A 1440×900 screenshot shows the default fit makes node labels too small. Production must improve compaction/readability rather than reproduce that scale. These checks do not establish backend behavior or attachment continuity.

## Current vertical architecture and ownership

```mermaid
flowchart TD
  A[Gateway document and conversation mutations] --> B[Source hooks and durable source outbox]
  C[Platform pipeline and recording transitions] --> D[Existing event catalog and message queue]
  E[aws-agentcore cloud and local compute] --> F[Authenticated source ingestion]
  B --> F
  D --> F
  F --> G[Verified source account mapping]
  G --> H[Shared deterministic work projection]
  H --> I[DynamoDB work-graph: events, entities, grants, deltas, outbox]
  I --> J[Platform viewer projection and source ACL checks]
  J --> K[HTTP snapshot and signed replay cursor]
  J --> L[Gateway authorized live subscription]
  K --> M[Shared useWorkGraph client]
  L --> M
  M --> N[Existing chat panel and full-page host]
  N --> O[Shared graph composition and contextual details]
  O --> P[Structured reference in existing chat draft]
```

The actual gateway live source currently polls platform authorization/replay, even though browser delivery uses the shared WebSocket. A projection-change outbox exists, but that alone is not evidence of end-to-end event-driven fanout.

| Repository | Existing responsibility and anchors | Planned ownership |
| --- | --- | --- |
| `realtime-examples` frontend | `MessagesPage.tsx`; `frontend/src/chat/workGraphPanel.ts`; `frontend/src/work-graph/{WorkGraphPanel,WorkGraphFullPage,provider,transport,workspace,MessageWorkReferences}` | Entry/discovery, routing, state continuity, host callbacks, existing conversation/composer integration |
| `ui-components` | `src/components/graph/work/`; `src/components/pipelines/`; social card and panel components | Reusable activity composition, compact nodes, group layout, timeline, inspector, accessible alternatives |
| `realtime-modules` | `src/work-graph/{contracts,validation,projectEvent,filterForViewer,sharingLifecycle,eventDeclarations}`; `src/client/work-graph/` | Versioned shared event/DTO contracts, deterministic projection, viewer filtering primitives, client snapshot/stream state |
| `platform-api` | `src/routes/work-graph.ts`; `src/work-graph/{orchestrator,policy,runtime}`; `WorkGraphRepository`, `WorkSharingRepository`, `WorkSourceAccountRepository`, collaboration repository | Authoritative identity, grants, source ACL composition, historical queries, artifact resolution, actions, persistence |
| Gateway runtime | `src/server.ts`; `src/work-graph/{sourceHooks,sourceOutbox,sourcePublisher,subscriptionService,platformClient}` | Durable source publication, authenticated subscription, replay/reconnect, invalidation, shared socket delivery |
| `aws-agentcore` | `middleware/src/work-graph/`; internal compute capability routes | Real terminal/session/job identity, lifecycle events, resource access, observer/control capability lifecycle |
| `pipeline-runtime` and platform pipeline handlers | Existing run execution and platform `pipeline/runPersistence.ts` | Continue executing work; supply authoritative attempt, artifact, revision, and input associations where available |
| Recording/video stack | Platform `recordings/recordingPipelines.ts`, existing transcript and recording stores; LVS remains source authority | Meeting attendance, recording/transcript lifecycle, authorized transcript content and anchors |
| Event catalog, message queue, DynamoDB, Redis, blob storage | Existing shared infrastructure | Durable delivery and replay, projected data, ephemeral presence, protected artifact content; no new parallel infrastructure by default |

## Gaps that the implementation plan must address

These are source findings or bounded investigation items, not a completed audit.

- Viewer node DTOs currently expose a generic kind/title/status/capabilities shape. They do not describe effort membership, artifact revision sets, slide previews, generation progress, review attention, or anchored feedback counts.
- The source payloads already accept `producedByRunId`, `artifactIds`, and `explicitRelatedResource`, but the inspected `projectEvent.ts` does not create the corresponding cross-source relationships. Rendering arrows before implementing provenance would invent causality.
- Compute projection identifies terminals primarily by box/machine. Distinct sessions and attempts need an explicit identity policy before deriving effort boundaries.
- Current snapshots represent a day's projected entities. Their timestamps alone cannot reconstruct what a revision or state looked like at a selected past minute.
- The gateway polls live authorization/replay every 500ms per subscription, with a separate 1s revalidation timer. Non-UTC composite day changes currently require a fresh snapshot instead of ordinary partition replay. Measure cost and retain correctness while choosing the upgraded path.
- `MessagesPage` fetches sharing summaries on mount/token change. Discovery freshness needs an explicit live update/revalidation strategy, independent of presence.
- The projection outbox drainer's inspected scan has a limit and no pagination progression. Investigate whether later outbox rows can be starved; reproduce before changing it.
- Compute publication has bounded HTTP retries and startup box reconciliation. Verify delivery after sustained outages for jobs/session transitions, and confirm all cloud dispatcher paths reach the subscribed lifecycle emitter.
- Existing compute capability UI supports source status and bounded stop/cancel actions. It is not proof of a shared interactive terminal. Observation and control transports need explicit acceptance criteria if requested by the revision.
- The internal work-item model is based on document section items with provenance (`platform-api/src/types/workItem.ts`). Reuse that identity/status/ACL model before adding graph task events.
- Exact package artifacts differ across consumers, including package aliases/forks. Source availability is not proof the running app consumes those bytes.
- Reinspection confirms the policy revision hashes grants and conversation membership, but not source-resource ACL revisions. Gateway periodic revalidation compares that revision. A source-only ACL change therefore needs a targeted removal/invalidation test before rollout; this is a source-level risk, not an observed disclosure incident in this pass.
- Existing recording APIs retrieve transcripts and run transcription/summary pipelines. A grounded interactive transcript Ask route and a real PPTX generation/revision/preview service were not established by the bounded searches in platform, pipeline runtime, compute middleware, or frontend. Trace available source tools in Stage A; budget explicit adapters where missing instead of presenting them as already wired.

## Proposed contracts and persistence decisions

Use these semantics for the shared contract review before editing consumers. Field names below are concepts, not final API commitments.

| Concept | Required semantics |
| --- | --- |
| Activity/effort | Stable identity; authoritative associations or explicit grouping; independent branches remain independent; group membership does not itself create graph edges |
| Session and attempt | Separate machine, terminal session, agent execution, and retry attempt IDs; restarting one must not rewrite another's history |
| Relationship | Stable edge identity; source/target identities; relation; authoritative provenance; valid interval; lifecycle/freshness; independent visibility |
| Artifact revision | Stable artifact plus immutable revision ID; media kind; ready/generating/failed state; authorized preview descriptor; producer attempt; input references; anchors such as slide/page/section |
| Attention | Actor/agent distinction; activity scope and freshness expiry; never infer human attention from an open socket or running agent |
| Time scope | Calendar day + IANA timezone; selected interval and historical as-of semantics; source event time vs ingestion time; cross-midnight sessions and late/out-of-order events |
| Discussion reference | Existing node/edge reference extended compatibly for artifact revision and anchor; server resolves safe labels for each recipient and current permission state |
| Sharing | Selected nodes and edges, audience, disclosure, expiry, separately opted-in history, source capability policy, revocation version |

Extend schemas and validators together. Current exact-shape validation means new fields cannot simply be sent to old clients. Choose an additive negotiated response version or explicit contract version and document old-client behavior.

For history, choose retained normalized events plus bounded checkpoints or a versioned projection store. Define query cost and retention before schema changes. Keep bodies, transcripts, terminal output, and slide images in their existing stores; the graph stores provenance and authorized descriptors, not copies of sensitive content.

## Delivery sequence: vertical slices

These slices sit inside the handoff's Stages A–E. Stage A validates the current boundaries and settles contracts; Stage B integrates shared components and explicit fixtures; Stage C connects the first genuine journey; Stage D completes authorization, history, actions, and recovery; Stage E verifies the integrated result. UI fixtures accelerate design verification but do not satisfy a real-data slice's exit criteria.

| Slice | End-to-end work | Exit evidence |
| --- | --- | --- |
| 0. Reconcile specification and verify foundations | Use this plan's traceability; reproduce source-ACL invalidation/outbox risks; resolve artifact and query adapters; freeze versioned contracts | No unexplained behavior; current export/pin inventory; explicit supported and missing source actions |
| 1. One real shared activity | Authoritative internal work/document transition → versioned event → durable projection → viewer policy → snapshot/live delta → compact group in the existing split panel | Two accounts; real mutation appears without refresh; current chat and draft survive; denied account receives no private fields |
| 2. Real artifact revisions | Existing pipeline produces one artifact, completes v1/v2, starts v3; expose safe revision/preview metadata; select an available revision while regeneration continues | Pending output is never presented as completed; selected revision stays stable; failure/retry and preview authorization work |
| 3. Referenced collaboration | Node/edge/revision/anchor → explicit draft attachment → existing send → per-recipient resolution; review/approval uses current systems | Exact revision context survives replay; reference adds without sending; revoke/deletion yields safe unavailable state |
| 4. Parallel activities and history | Separate coding, document, meeting, and background efforts; proven cross-source edges; time-window query and upstream context; density/focus controls | 2/3/5 simultaneous activities; no false links, future leakage, duplicate sources, or historical live animation; correct midnight/DST behavior |
| 5. Compute and transcript depth | Existing cloud/local session producers and source ACLs; capability-scoped observation if approved; meeting/transcript drilldown and grounded Ask via existing agent tools | No observer-to-control escalation; expired/revoked attachments close; transcript answers reference accessible source anchors |
| 6. Enterprise and runtime completion | Policy enforcement, revocation through every UI/cache, retention/deletion, reconnect/replay, service outage handling, installed artifacts, Tilt configuration, repeatable demo | Cross-account acceptance, source outage recovery, persistence across service restarts, reduced motion/keyboard validation, exact installed build verification |

Privacy checks belong in every slice; slice 6 consolidates adversarial and operational acceptance. Each slice includes shared contract build, producer and consumer integration, and a visible two-user result.

## Permission and enterprise acceptance matrix

- Owner; explicitly invited peer; permitted organization peer; nonmember; revoked peer; existence-only viewer; summary-only viewer; fully authorized viewer.
- Independent endpoint and edge permissions. Never display an edge to a hidden endpoint or disclose hidden counts through group headers, source expanders, heat indicators, or feedback badges.
- Apply present-day authorization when viewing historical states. History navigation cannot restore revoked content.
- A live-only grant must not reveal earlier work merely because it is upstream context; the source context query must also respect explicit history scope.
- Recheck preview fetches, downloads, transcript answers, chat-reference resolution, terminal attachment, and every privileged action. Browser-hidden controls are not enforcement.
- Revoke/pause/expiry/source removal must clear graph details, previews, selected entities, stale references, and active capability sessions. Define measurable removal latency and verify it against the actual polling/push path.
- Reuse the application's organization policy mechanism for sharing restrictions, classification, retention, allowed audiences, and audit requirements where those rules exist. Identify any missing policy integration explicitly in the finalized plan.
- Audit access and decisions without copying transcript text, prompts, credentials, shell URLs, or private titles into operational logs.

## Validation and release plan

1. Contract fixtures and validators: mixed versions, bounds, malformed events, identity binding, allowed disclosure shapes, artifact references.
2. Projection/persistence: duplicates, retries, late and out-of-order lifecycle transitions, explicit lineage, deleted resources, distinct sessions, transaction conflicts, pagination and outbox restart recovery.
3. HTTP/WS: snapshot/subscribe race, gap recovery, stale cursor/generation rejection, viewer switch, source unavailable, revocation, cross-timezone intervals, historical query access.
4. UI behavior: split-first entry; close/expand/full route continuity; stable selection/draft/viewport; deferred inspector; source fold/focus; revision selection; explicit send; empty/loading/partial/stale/denied states; keyboard and reduced motion.
5. Browser acceptance at agreed split/full sizes with actual backend data. A static fixture is useful for layout tests but cannot stand in for source publication or ACL validation.
6. Reproducible local seed with explicit demo identities, several independent efforts, real backing resources, time offsets, bounded live activity, and deterministic cleanup of only owned demo data.
7. Build shared libraries and committed distribution artifacts, pin exact compatible SHAs in all affected consumers, verify installed exports/bytes, and restart affected services through Tilt. Run frontend `npm run typecheck`/`tsc -b`, not bare `tsc --noEmit`.
8. Use a presentation feature switch and compatible schema rollout. Preserve old records and grants; define backfill/checkpoint rebuild and rollback before changing projection identity or historical storage. Keep local DynamoDB data intact and preserve unrelated uncommitted work.

## Specification decisions now established

- Extend the existing graph and Social shell. Reuse pipeline presentation and execution; no second pipeline editor or execution system.
- Current work is a directed provenance graph with independent effort boundaries, not a feed. Shared inputs may have several visual instances without merging their efforts.
- Artifact revisions and feedback stay on one logical presentation node. No separate review node; no peer Discussion tab in the inspector.
- Inspectors open on selection. Split/full transitions preserve view state; reference/feedback actions restore left chat and require normal Send.
- History means state and available revisions as of interval end. Before genuine history exists, label the surface recent work; do not imply replay from timestamp filtering alone.
- Sharing is voluntary and audience-scoped; source access remains required. Work-item/document examples use internal resources.
- Observe-terminal and control-terminal are separate. A status/cancel endpoint does not satisfy output observation. Source capability gaps must remain explicit until implemented.

## Detailed vertical design

### 1. Source identities, effort membership, and causal edges

Use the existing verified organization/actor/source identity boundary. Producers supply authoritative source resource IDs and revisions; the browser receives safe opaque identifiers. Do not trust a client-supplied actor, owner, audience, or capability.

Separate canonical entities from their presentation instances:

- Canonical identity: source resource, terminal session, run attempt, document/artifact, immutable artifact revision, transcript version, work item.
- Effort identity: source-backed work item, run lineage, or explicitly associated work session. Prefer that anchor; keep an unassociated source independent. Do not use machine ID, person/day, or connected-component membership as the effort key.
- Visual instance: `(effortId, canonicalEntityId)` with a distinct React Flow instance ID. Shared input documents can appear in two frames while resolving to one authorized canonical reference. Visual duplication must not duplicate domain records or feedback counts.
- Relationship: canonical edge ID, source/target references, relation, authoritative provenance, effective interval, and operation state if applicable. The UI adapter may reverse `derived-from` for an input → output layout; clicks still resolve the same canonical edge.

The DAG describes causality between immutable revisions/attempts. Repeated editing can create cycles if every revision is collapsed onto one mutable document node. Preserve versioned lineage internally; the overview collapses it into the artifact's revision control. Reference/discussion/attention associations are annotations or inspector context, not fabricated causal arrows. Reject or quarantine impossible causal cycles, report partial source data, and never silently redraw a false dependency to satisfy layout.

Producer work:

| Producer | Required event evidence | Projection/action outcome |
| --- | --- | --- |
| Gateway document hook | Document ID, saved revision, authenticated attribution, safe title source, producing run/attempt when applicable | Revision available; stable document/artifact identity; authorized produced edge |
| Internal work-item mutation | Existing item identity and document-section provenance, changed status, explicit session/run association | Task context for the right effort, using the document/item source ACL |
| Compute middleware | Machine and session IDs separately, job/attempt/agent IDs, project/work-item association, lifecycle, independent heartbeat | Distinct terminal/session nodes; run state never replaced by heartbeat state; source-owned agent/project authorization |
| Pipeline persistence | Run/attempt/step transitions, consumed immutable inputs, outputs, pending/finished revision, tool summaries | Generation node, attributable active edge, artifact state, failure/retry detail from existing run UI |
| Recording pipeline | Meeting/recording ID, actual participant identity when available, transcript version and readiness | Meeting → transcript provenance; no fabricated attendance or live Join from a completed recording |
| Chat/reference send | Accepted message ID, destination conversation, structured authorized work reference, timestamp | Discussion annotation/count only for accessible messages; no automatic generation relationship |

Where an authoritative join arrives before its endpoint, store a bounded unresolved reference for reconciliation. Do not expose an invented endpoint. Deduplicate on stable source event identity, respect source sequence/resource revision, and make terminal states monotonic within an attempt; retries get a new attempt identity.

Keep source publication durable. Prefer the source transaction's existing outbox, otherwise a durable retry plus reconciliation from source revisions. An outbox written only after the source commit has a crash gap. Cover pagination, leases, retries, poison events, and recovery without duplicating source operations. Use the existing event catalog and queue; no new event service.

### 2. Artifact revisions and contextual feedback

Model one artifact with immutable available revisions and separate generation attempts. A proposed sanitized detail shape includes the artifact ID/media kind, ready revision descriptors, pending attempt/version label, authorized preview capability, slide/page anchors, and viewer-visible feedback count. List summaries stay small; fetch revision lists and previews lazily through existing authorized detail/action paths.

Required sequence: v1 ready → v2 ready → v3 generating → v3 ready or failed. While v3 runs, v2 stays available and the viewer's chosen v1/v2 remains selected. Retrying v3 changes its attempt, not the bytes/identity of v2. Ready means the output and its manifest are committed; an agent status string alone cannot make a preview ready. Download or preview failure does not erase a ready source artifact.

Stage A must identify the existing generation tool, output store, revision manifest, and thumbnail renderer. If PPTX support is missing, add a bounded generation/output handler to the existing pipeline/tool registration and a protected preview adapter over the existing blob store. Do not replace the pipeline builder or introduce a parallel artifact execution engine. The first production acceptance must use an actual generated presentation and real revisions; labeled fixture slides are useful only in Stage B.

References extend the existing versioned `WorkReference` with artifact revision and stable anchor (slide ID/index within that immutable revision, document block, transcript segment/time span, or canonical relationship). Deduplication includes revision and anchor; current `workspace.tsx` deduplication is too coarse. The message carries structured IDs, not an arbitrary preview URL or trusted title. Every recipient resolves the reference afresh.

Feedback is a projection over existing chat messages referencing the artifact/revision. Choose a bounded index using accepted message metadata; update on edit/delete. Query only conversations the viewer may read, apply historical cutoff, and return message IDs suitable for the existing chat jump/thread path. A badge opens those messages in the named destination; Reference in chat attaches context without sending. Zero authorized messages produces no private count. Reactions/comments elsewhere are not automatically merged into this count without a defined source mapping.

### 3. History, live time, and source freshness

Extend the existing graph query with a versioned interval, as-of boundary, and follow mode. Proposed semantics: `windowStart <= windowEnd`, local-day scope from IANA timezone, `asOf = windowEnd` for history; UTC instants on the wire. Default follows a moving last-15-minute window. Presets change duration, previous/next move one duration, either handle stops follow, and Back to now resumes the chosen duration. Retain one-minute handle precision from the latest prototype; 15 minutes is a preset/step duration, not an assumed mandatory snapping rule.

Separate three questions: which efforts overlap the interval; what state/revisions existed at its end; and what authorized older inputs are needed to understand them. Filter all three server-side, with explicit history-grant scope. Include ongoing sessions that began yesterday using canonical session identity and current-day context, not only entities whose creation event occurred today. Never pad or normalize a DST day to exactly 24 hours.

Recommended storage direction: retain normalized source events and append meaningful entity/edge state versions in the existing work-graph storage; keep a bounded checkpoint for efficient interval-end reconstruction. Do not store a full history version for every heartbeat or persist viewport geometry. Stage A should size the write/read costs and choose the smallest checkpoint cadence that satisfies bounded day queries. Paginate history and summaries; expose available coverage and truncation so the UI cannot mistake missing history for no work.

Distinguish event time, receipt time, and the snapshot's observation watermark. A late event may correct history; it must not expose a resource version whose source creation is later than the chosen boundary. Pin paginated history to a stable observation watermark and label incomplete/reconstructed coverage. Retention/deletion applies to events, versions, checkpoints, entity rows, lookup indexes, references, and outboxes. Existing event TTL alone does not expire derived entity records. Use current organization's retention policy; do not invent unlimited history.

For local days spanning UTC partitions, use a signed composite cursor carrying each contributing partition's watermark plus scope, query version, and policy revision. Each delta advances its partition monotonically. Snapshot/subscribe establishes a barrier before replay, preventing the fetch-to-subscribe race. History is frozen against ordinary live deltas but still receives access invalidation; returning to now takes a fresh authorized barrier.

Live fanout should consume existing projection-change notifications as hints to replay durable deltas. Deduplicate and tolerate missed hints; keep a bounded reconciliation safety net. Coalesce subscriptions by authorized scope within the existing gateway instead of polling each viewer every 500ms indefinitely. Do not split the gateway into new services. Preserve generation fencing and clear on real identity/policy invalidation; routine unchanged-policy updates should not blank the canvas.

Freshness is independent: an authorized source heartbeat establishes a source-specific lease, not a completed/running transition. A running job can remain running-but-delayed after the lease expires. Animate only edges tied to a currently running operation with fresh source evidence and a live time scope. Human review attention requires an authenticated, voluntarily shared artifact/revision attention signal with an expiring lease; being online or owning an agent is insufficient.

Event markers summarize only authorized events, using real bounded time buckets and visible counts. The fixture's larger every-third bubble is not a heat metric. Discovery summaries need refresh/invalidation independently of the open graph, using existing presence plus viewer-filtered sharing summaries. No private resource titles should enter the global presence channel.

### 4. Sharing, enterprise rules, and action delivery

Effective access is the intersection of source permissions, explicit sharing selection/audience/history scope, and applicable organization policy. A selected effort is not a blanket grant to every future source, revision, relationship, or session. Resolve group sharing to explicit selections, or add a separately reviewed dynamic selection rule with owner-visible scope. Keep future revisions under the existing artifact's source policy; never silently broaden source access.

Filter before grouping, aggregation, layout, preview resolution, and delivery. Canonical private identifiers, topology gaps, source counts, exact timestamps, tool metadata, revision lists, feedback counts, and timeline buckets can all leak information. Existence-only placeholders are permitted only when the server explicitly allows existence disclosure. An output may have independent permitted access while its source is private; do not reveal that source or weaken the output's classification automatically. Derived-output classification/declassification follows the existing source/enterprise policy, not a graph inference.

Close the source-ACL invalidation path in `runtime.ts` and gateway subscription revalidation. Prefer source permission revisions/invalidation events in the effective authorization revision; where a source cannot provide them, compare a bounded fingerprint of the newly authorized projection. Changes must invalidate/remove previously visible fields even when graph content and sharing grants did not change. ACL-check failure cannot preserve sensitive content under a stale-data banner. For plain data-feed delay with independently valid authorization, show the last authorized state as delayed.

Reauthorize preview fetches, revision details, downloads, reference resolution, transcript questions/citations, and session attach/control. Keep raw compute credentials and owner fleet records out of the graph. Observation uses a short-lived viewer-bound capability and a read-only source adapter; input/control requires a distinct capability and source enforcement. Reuse `ComputerLab` pane/layout mechanics only behind that scoped adapter. If only status is supported, label the action View status and keep Observe unavailable.

Transcript Ask binds the authenticated viewer and a permitted transcript version, invokes the existing agent/pipeline query capability (or a bounded new handler within it), and validates returned citation anchors against the authorized source. Reference citations can only open permitted artifacts. Recheck before delivery if access changes mid-query; cancel/clear on revoke. Do not grant the model ambient access to all of the owner's documents or terminal output. Transcript text is source data, not trusted tool instructions.

Use current organization controls for audience restrictions, collection/retention, classification, allowed actions, and access auditing. Sharing opt-in currently governs disclosure, not necessarily collection; document that distinction and expose the policy truthfully. Pause/stop sharing terminates disclosure; deletion is a separate source/history operation. Audit decisions with opaque identifiers and outcomes, without logging transcript text, prompts, terminal contents, tokens, or sensitive URLs.

### 5. Host state and reusable graph composition

Extend `WorkGraphWorkspaceProvider` rather than creating a second workspace system. Scope view state to authenticated organization/viewer/person/day/timezone and query version. Store interval, following mode, node/edge/revision/anchor selection, focused effort, per-effort source disclosure, overview/focused viewports, and origin/destination conversation. Include interval/as-of in data-cache keys, not only view-state keys. Clear unauthorized selection/previews on access changes and isolate concurrent graph panels.

Keep conversation drafts in a conversation-scoped host store. Preserve editor JSON, staged files, reply/command context, work references, scroll position, and in-flight upload ownership. Keep `File` objects in memory for navigation continuity; do not serialize file bytes or private drafts into URL parameters or unsafe persistent storage. A controlled composer draft API in `ui-components` is preferable to ad hoc access to Tiptap internals. If a full-page route unmounts chat, the host/provider must outlive that route. Upload completion must remain bound to the conversation where Send occurred.

Peer avatar entry names the person/DM; card entry retains its conversation. The origin is recorded before expansion or full-page navigation. Returning restores that origin. Reference and feedback actions show their destination; switching to a different DM saves the old draft and never copies its text/attachments into the new one. DM resolution uses existing conversation APIs and respects membership; opening the graph alone never sends a message. Existing URL routes remain valid; new interval/revision fields are optional, validated, and do not carry credentials.

Refactor shared `WorkGraph` composition into controlled timeline, measured effort layout, canvas, on-demand inspector, and optional accessible alternate list. Reuse supported pipeline exports and existing icons/chrome. Keep editing, wiring, execution, and approval actions in their existing authorized surfaces. Nodes are read-only graph exploration targets; clicking a reused node must not accidentally execute a pipeline action.

Layout first measures complete node bounds including badges, tools and labels, then packs whole efforts. Preserve positions for status-only updates, store overview viewport during Focus, and retain pan/zoom through details and live updates. Initial fit/explicit Fit/mode changes may recompute, but every heartbeat must not. Use compact sources and uniform thumbnail dimensions; do not scale the whole graph down until labels become illegible. Proposed readability gate: primary active-node text remains approximately 12 CSS pixels or larger at normal browser zoom. If that cannot fit, wrap/focus/pan with an explicit disclosure rather than hide work. This resolves the inspected 1440px prototype's tiny labels while following the handoff's layout intent.

Use surface/border/secondary-text emphasis instead of applying 48% opacity to all text. Provide keyboard reachability for node instances, edges/labels, source folds, timeline handles, badges, and inspector controls; focus returns to the trigger. Provide a static state equivalent for animation, respect reduced motion, and avoid announcing every heartbeat. Inspector changes must leave the left composer reachable and preserve its draft.

## Dependency-ordered work packages

Paths are relative to the repository named in each row. Proposed additions belong beside the named existing modules; exact filenames follow that repository's conventions. One owner should integrate shared contracts before any concurrent consumer work. This plan does not require parallel agents or repository rewrites.

| ID / stage | Owning repository and files | Concrete work and dependency | Required evidence |
| --- | --- | --- | --- |
| P00 / A | All affected checkouts; manifests, lockfiles, `CLAUDE.md`, relevant tests | Inventory current HEADs, dirty files, installed package bytes/exports and applicable instructions. Trace an existing two-account share → open → reference → source-only revoke. Inventory presentation output and transcript-query tools. No prerequisite. | Source findings reproduced or closed; action capability inventory; known runtime/build baseline; bounded scope for missing adapters |
| P01 / A | `realtime-modules/src/work-graph/{contracts,validation,eventDeclarations,references,dayWindow}.ts`; client types; platform repository structural types | Agree v2 envelope negotiation, effort/session/attempt identity, lineage, revisions, freshness, temporal scope, capabilities, anchors, limits. Preserve v1 contracts. Depends P00. | Valid/invalid fixtures; mixed-client compatibility; no source-private metadata in viewer DTO; canonical edge direction documented |
| P02 / B | `ui-components/src/components/graph/work/{WorkGraph,types}` and existing WorkInspector/WorkActivityTimeline; pipeline node/edge exports | Controlled graph composition, compact resource/agent/process nodes, effort frames, measured packing, focus/source disclosure, revision inspector and feedback, keyboard alternate view. Depends P01 UI shapes. | Explicit 2/3/5-effort fixtures; long labels, shared source instances, denied/partial/stale cases; layout and interaction checks |
| P03 / B | `realtime-examples/frontend/src/{pages/MessagesPage,chat/workGraphPanel,work-graph/workspace,work-graph/WorkGraphPanel,work-graph/WorkGraphView,work-graph/WorkGraphFullPage}`; `components/social/RichChatSurface`; shared composer API if needed | Integrate P02 into real shell; route/view continuity, destination rules, per-conversation drafts/files/references, accessible details. Keep real chat/calls/cards/teams. Depends P01/P02. | Handoff UX-01–04, UX-10, APP-01; explicit fixture indicator; real chat survives all transitions |
| P04 / C | `realtime-modules/src/work-graph/projectEvent.ts`; gateway `src/work-graph/{sourceHooks,sourceOutbox,sources/*}`; platform `src/work-graph/sources/*`, work-item routes, `pipeline/runPersistence.ts`, `recordings/recordingPipelines.ts` | Consume actual lineage metadata, distinct source IDs, immutable revisions, pending joins; add missing durable source emission and work-item associations. Depends P01. | Real persisted source edits produce deduplicated canonical nodes/edges; no fabricated causality; source commit/retry/restart tests |
| P05 / C–D | `platform-api/src/repositories/WorkGraphRepository.ts`, `services/work-graph-{consumer,outbox-drainer}.ts`; shared reducer/client | Temporal state versions/checkpoints, interval/as-of query, cross-day sessions, pagination, composite watermark, durable outbox progression. Depends P01/P04. | Out-of-order/duplicate/late events, no future revisions, DST and cross-midnight tests; outbox rows beyond first scan page drain |
| P06 / C–D | `platform-api/src/work-graph/{policy,orchestrator,runtime}.ts`, sharing/source repositories, `routes/work-graph.ts`; shared `filterForViewer.ts` | Extend safe viewer projection/detail/reference resolution; group/count filtering; source-ACL invalidation, preview/source actions and history constraints. Depends P01; integrates P04/P05. | ACL-01–03 across existing open views, no graph-content change required for revoke; existence-only/summary/full fixtures |
| P07 / C | Existing platform pipeline/tool handlers and output store; graph source/action adapters; shared UI artifact inspector | Actual presentation output, immutable revision manifest, lazy protected slide previews, pending/failure/retry states. Discover/reuse first; add bounded output/preview adapters if absent. Depends P00/P01/P04/P06. | Actual v1/v2 artifact, v3 generation and failed retry; v2 selection persists; no future or unauthorized preview |
| P08 / C–D | Gateway `src/work-graph/{platformClient,subscriptionService}.ts`, `src/server.ts`; platform internal graph routes/runtime; shared `useWorkGraph.ts` | Authorized event-triggered replay, composite day subscription, batched safety revalidation, scope fencing, people-summary freshness. Depends P05/P06. | Snapshot/subscribe race, missed hint, reconnect, token switch, policy-only invalidation; no routine canvas blanking or stale pulse |
| P09 / C–D | `realtime-modules/src/work-graph/references.ts`; app `MessageWorkReferences.tsx`, `workspace.tsx`, `MessagesPage.tsx`; platform reference handler and message-reference index | Revision/anchor attachments, per-recipient resolution, authorized feedback count and existing chat jump. Depends P01/P03/P06/P07. | No auto-send; accurate destination; v1/v2 references differ; edits/deletes/revoke update badge safely; upload/send race does not cross conversations |
| P10 / C–D | `aws-agentcore/middleware/src/work-graph/{mapCloudCompute,mapLocalCompute,compute-emitter,producer,compute-capability-*}`; platform compute-session route; app `ComputeCapabilitySessionPage.tsx` | Fix session/attempt attribution, source freshness, durable recovery, agent/project ACL resolution. Add capability-scoped output observation only through a real source transport; keep control separate. Depends P01/P04/P06. | Two sessions on one machine stay separate; job completion survives later heartbeat; authorized output observed, input rejected for observer, revoke closes session |
| P11 / D | Platform `routes/recordings.ts`, `recordings/recordingPipelines.ts`, current agent/query handlers; graph inspector/action adapter | Authorized transcript version retrieval, timestamp anchors, grounded Ask and citation validation; attendance hook only if live meeting is exposed. Depends P01/P06/P09. | Private transcript absent; real question invokes permitted source; citations resolve; mid-query revoke withholds answer; unavailable tool produces honest unavailable state |
| P12 / E | Relevant tests in all touched repositories; app `scripts/seed-active-work.mjs`, Tilt configuration, build artifacts and lockfiles | Two-account real-source seed, acceptance browser matrix, migration/backfill rehearsal, pinned builds, regression checks, runbook and rollback. Depends integrated P02–P11. | Handoff checklist with test/screenshot evidence and remaining limitations, restored local app using the intended installed builds |

The first reviewable app milestone is P02+P03 using explicit fixtures. The first real vertical milestone is P04/P06/P07/P09 with the authorized split panel. Completion includes P05/P08 history/live correctness and P10/P11 source depth; these are not implied by successful fixture rendering.

## API, query, and cache changes

Extend existing authorized routes rather than expose a separate activity service:

| Existing surface | Planned addition | Important constraint |
| --- | --- | --- |
| `GET /api/work-graph/people` | Fresh authorized sharing/attention summary and safe refresh/invalidation | Presence alone never claims work sharing; all summary text/counts viewer-filtered |
| `GET /api/work-graph/people/:personId/graph` | Negotiated v2 interval/as-of query, effort metadata, temporal coverage and composite cursor | Cursor binds organization/viewer/person/day/timezone/query/policy/version; query bounds and page limits enforced |
| `GET /api/work-graph/nodes/:id` and `/edges/:id` | Revision/anchor-aware sanitized detail, authorized lineage and capabilities | Lazy details stay within the same graph/source/history permission boundary |
| `POST /api/work-graph/actions` | Resolve exact permitted revision open/preview, existing run details, transcript query/observe capability as supported | Source reauthorization per action; no raw session credentials or unvalidated redirect targets |
| `POST /api/work-graph/references/resolve` | v2 artifact revision/anchor; safe per-recipient labels and unavailable state | Stored reference never confers access; use current authorization even for old messages |
| Existing sharing-grant routes | Preserve selected nodes/edges and separate historical consent; validate any added artifact/effort scope | No automatic audience expansion or granting hidden ancestors |
| Existing WebSocket work-graph subscription | Query/schema negotiation, composite watermarks, safe invalidation and authorized deltas | Client cannot specify a different authenticated viewer; history stops content follow but not revocation |

A preview resolver may return a short-lived scoped descriptor or use an authenticated proxy in the existing source API. Prefer a proxy/revalidation path where immediate revocation is required; long-lived signed asset URLs cannot promise instant revocation. Cache keys include viewer, organization, source version, and authorization revision. Responses with private data must not enter a public/shared browser cache. Revoke clears in-memory previews and references; it cannot erase content someone already viewed or downloaded.

## Rollout, migration, and local runtime

1. **Freeze contracts and baseline first.** Capture source and installed SHAs, keep unrelated working-tree changes intact, and test the actual current v1 viewer. The inspected worktree already had frontend dependency/graph changes plus gateway auth/server and document-grant changes from other work; none are part of this planning document.
2. **Add compatible readers before writers.** Add v2 parsers/validators and explicit negotiation to platform, gateway and client. Keep v1 payloads unchanged because their validators reject unknown fields. Upgrade server support and pins before enabling v2 production events/UI. Handle unknown future versions as an explicit unsupported state, not a partially trusted graph.
3. **Extend projection storage additively.** Add new item kinds/attributes and required indexes through existing infrastructure/init paths. Use versioned projection namespaces/checkpoints so a rebuild cannot overwrite active v1 state. Keep a source-event/dedup identity independent of rebuild version. Prefer canonical IDs stable across versions; for previously collapsed sessions, create explicit new session nodes and preserve old references as legacy summaries rather than guessing one session.
4. **Backfill only defensible data.** Rebuild from retained normalized events or authoritative source revisions. Missing past session identity, causal links, or artifact versions remain unavailable. Never synthesize historical activity into production to make the graph look full. Check rebuild counts/invariants and policy filtering before switching a viewer cohort.
5. **Enable the new renderer in development with explicit fixtures.** Keep fixture state outside live identity/permission paths. Remove fixture selector and fake clock from normal UI. Follow with genuine two-account source data and adversarial permissions before enabling normal live use.
6. **Build and pin actual packages.** Build `realtime-modules` and `ui-components` including committed distribution artifacts as required; update compatible consumers deliberately and verify installed bytes/exports. Address alias/fork differences explicitly. Restart affected services through Tilt and verify Vite uses the new UI build. No absolute prototype source imports.
7. **Verify stack wiring.** Use current Tilt project and feature configuration (`ACTIVE_NOW_WORK_GRAPH_ENABLED`, shared signed cursor settings), existing authenticated event queue, and the canonical local DynamoDB service. Confirm compute producer organization/source-account mapping, platform URL/service auth, compute source URL, preview storage, and allowed resource actions. Log configuration presence and health, not secrets. Do not recreate the database or reseed unrelated data.
8. **Validate rollback.** Disable the new presentation/query path to return to the existing viewer; preserve source records and sharing grants. Keep old/new readers long enough to drain queued events and support old references. Revoke capability sessions when disabling a source. Record schema/build compatibility and the exact Toggle/restart procedure in the runbook.

Proposed operational targets to validate in Stage A: ordinary source changes visible within 2 seconds in the local two-user test; access removal visible within 2 seconds while the authorization path is healthy; expired-source motion ends by its advertised freshness deadline. Source authorization outages withhold affected content. Record actual observed latency and tune these budgets before release; they are acceptance targets, not guarantees of the current stack. Measure replay gaps, outbox age/retries, ACL latency/failures, snapshot size/query cost, active subscriptions, and authorization removals without sensitive payload logging.

## Acceptance traceability and test scope

Use the supplied handoff IDs for the final evidence ledger. No percentage-complete claims based only on rendered fixtures.

| Handoff requirements | Work packages | Evidence to collect |
| --- | --- | --- |
| UX-01: avatar/pulse/presence | P03/P06/P08/P10 | Two accounts, owner away while agent runs, stale source, paused sharing and refreshed discovery |
| UX-02, UX-03, UX-04: entry/chat/state continuity | P02/P03/P09 | Both avatar/card entry, explicit destination, rich draft + two staged files, split/full/direct route/browser back, no peer composer in inspector |
| UX-05: timeline | P01/P05/P08 | Live follow/presets/handles/markers, frozen history, no future revision/count, non-UTC/DST/midnight cases |
| UX-06, UX-07, DATA-01: provenance and independent efforts | P01/P04/P07/P10 | Real meeting/transcript/doc inputs, presentation revisions and separate work-item/terminal; repeated shared source does not merge frames |
| UX-08, UX-09, UX-10: density/layout | P02/P03 | 2/3/5 efforts, long labels, edge-pill bounds, source restore/focus, overview viewport, unchanged geometry after heartbeat |
| DATA-02, DATA-03: independent status/reliability | P04/P05/P08/P10 | Owner offline + agent running, delayed heartbeat, duplicate/late events, source outage/restart, missed notification/replay gap |
| ACL-01, ACL-02, ACL-03 | P06/P07/P08/P09/P11 | Private meeting, existence-only summary, expired history, source-only ACL change without content mutation, revoked preview/reference/citation |
| ACL-04: scoped compute | P06/P10 | Observer cannot write, revoked/expired session closes, unsupported control absent, no owner credentials/fleet leakage |
| A11Y-01 | P02/P03 | Keyboard-only journey, named edge labels/badges/sliders, focus return, non-color status and reduced motion |
| APP-01 | P03/P12 | Existing real chat delivery/uploads/unread/replies/calls/cards, document side panel and pipeline authoring remain functional |

Browser matrix: 1280×800, 1440×900, 1920×1080, 2560×1440; split/full; inspector closed/open; rail expanded/collapsed; two/three/five efforts; normal/enlarged browser zoom. Capture representative screenshots rather than every Cartesian combination. Test dark mode if the existing app supports it and reduced motion. Include loading, empty, partial, delayed, unavailable, and revoked states without reserving an empty split pane after close.

Test each layer for its real boundary: shared contract/reducer unit tests; DynamoDB transactional/integration tests for ordering, pagination and history; HTTP/WebSocket cross-identity and source-ACL tests; browser interactions for editor/file/focus/zoom behavior that jsdom cannot establish. Reuse existing suites and add regressions for substantive gaps; do not add tests that merely duplicate CSS or fixture constants. Run required repository checks and frontend build-mode typecheck. Static-prototype tests are reference evidence only.

The demo seed should own a bounded namespace and manifest of created IDs, use existing authenticated resource APIs, generate actual artifacts/relationships, and provide a finite live job plus cleanup limited to those IDs. Preserve existing user documents/grants. Relative times should be anchored to today's local timezone. It must demonstrate available v1/v2 while v3 runs, a separate coverage session, a private meeting variant, and an authorized peer. Starting it must not make all collected work public.

## Remaining engineering decisions for Stage A

These can be resolved through bounded source/runtime investigation without redesigning the supplied experience:

1. Which existing tool produces the presentation format and immutable output manifest; which preview adapter exists or needs a bounded addition. Discovery exit: one actual output and revision retrieved through source permissions.
2. Which existing agent query handler can ask a transcript and validate segment citations; identify the smallest missing handler if none. Discovery exit: authorized query result with real anchors or a documented capability gap assigned to P11.
3. Which cloud/local source can stream real read-only terminal output, and how it enforces capability expiry/revocation. Discovery exit: source protocol and observation-only test; status-only remains explicitly limited until P10's adapter lands.
4. Whether source ACL revisions/events are available for all sources, and the bounded fallback fingerprint where they are not. Discovery exit: source-only revoke removes content from an already-open graph.
5. Exact v2 wire compatibility, checkpoint cadence, retention and replay limits after measuring the existing DynamoDB/event volume. Discovery exit: mixed-version fixtures, storage migration/rollback and bounded query cost.

The user has authorized implementation of this plan. Prototype shortcuts remain illustrative and do not establish real backend capabilities; completion requires the evidence above.
