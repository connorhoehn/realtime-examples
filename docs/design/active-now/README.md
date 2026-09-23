# Active Now: implementation handoff

## Checkpoint 2026-09-21 (supersedes the 2026-09-20 section below)

**Status: the two approved prototypes render in the real app from real backend data, for both the
run-complete and run-failing scenarios.** Estimated ~95% of the revised feature. Evidence:
`evidence/live-app-run-complete-final-2026-09-21.jpg`, `live-app-run-failed-2026-09-21.jpg`,
`live-pane-*-2026-09-21.png`, `live-full-2026-09-21.png`, and from the evening round
`live-open-presentation-2026-09-21.png`, `live-reference-chip-2026-09-21.png`,
`live-ask-hidden-2026-09-21.png`, `live-ask-private-card-2026-09-21.png`. Spec additions from this round:
`reference/PANES.md` (four vertical panes, per-kind detail panes, full view) and `reference/NODES.md`
(card anatomy), plus the third prototype `reference/active-now-three-pane-details-preview.html` and
the failed-run prototype.

Open it: `http://localhost:15174/social/chat/c/general?as=frank`, click **Connor** under Active Now
(or any `?as=<dev name>` once the all-viewers seed lands). Direct panel link:
`http://localhost:15174/social/chat/dm/dev-connor?as=frank&panel=work-graph%3Adev-connor&panel.day=<today>&panel.timezone=America%2FNew_York`.

The canvas draws only the **newest two** parallel efforts by default — everything at once fits at a zoom
the renderer itself calls too small to read. The header's "Show N of M activities" picker rides the panel
URL as `panel.max=<n>` (`0` = all, absent = the default of two; `max=<n>` unprefixed on the standalone
route), host wiring in `frontend/src/work-graph/WorkGraphPanel.tsx` (pin now ui-components 2.359.0). The seed's sharing grant
lasts 8 h: a panel reading "Shared work is unavailable" (graph 404) means re-run the seed.

Seeds (idempotent, both variants; `--variant failed` for Target B):
`node scripts/seed-active-now-scenario.mjs` (registers the compute boxes too; `scripts/seed-active-now-compute.mjs` remains standalone).

### Pins at this checkpoint
| Repo | Version | SHA |
| --- | --- | --- |
| `ui-components` | 2.339.0 | `713bc07743b1ac866fac19557cfc7ca969eb7ed8` (frontend pin; 2.338.0 added composer `privacy`, 2.339.0 `ComposerReferences`) |
| `realtime-modules` | 0.76.0 | `074ccb02646146f4ac64a61f1f89ef2d1055fd4d` (frontend, gateway root + `src/package.json`, platform-api) |
| `platform-api` | — | `cf89512` |
| `aws-agentcore` | — | `979700ba` (middleware compute authority, shared-viewer disclosure) |
| `realtime-examples` | — | `749972a9` and later |

### What shipped on 2026-09-21
- **Renderer (ui-components 2.333.0 → 2.337.0):** activity header, time strip with real clock extent and
  adaptive ticks, effort frames with subtitle/Sources/Focus, row-column grid with orthogonal handle-anchored
  edges, side-by-side packing, per-kind detail pane column (`WorkNodePane`, `WorkActivityHeader`,
  `WorkPaneBanner`, `WorkTranscriptPanel`), prototype card anatomy (accent bars, header band, participants,
  tools row below the agent card, real thumbnail, revision chips, feedback badge, handle dots), failed
  state, click-to-select fix (React Flow pointer events on frames), fold rules (unfolded at ≤2 efforts).
- **Contracts (realtime-modules 0.70.0 → 0.76.0):** v2 snapshot/query/stream, `ClientWorkGraphState.activity`,
  `useWorkGraph({ schemaVersion: 2, window })`, composite v2 cursor claims, `WorkSourceRef.anchor`,
  `PipelinePayload.inputs`, per-node pane detail (`summary`, `lines`, `badge`, `excerpt`, `footer`,
  `participants`, `inputs`, `sources`, `workItem`, `transcript`, artifact `previewHandle`/`pageCount`/anchors,
  pending attempt `message`).
- **platform-api:** v2 HTTP snapshot and internal authorize/replay, provenance-anchored efforts, cross-source
  edges from declared lineage, operation leases keyed on process freshness, transcript Ask route
  (`POST /api/work-graph/transcripts/:nodeId/ask`, extractive, cited), authorized preview route
  (`GET /api/work-graph/previews/:handle`, per-revision SVG, sandboxed), source-account joins for dev users,
  compute authority integration via `WORK_GRAPH_COMPUTE_SOURCE_URL`.
- **Gateway (this repo `src/`):** schemaVersion 2 subscribe/stream, `operations-expired` lease withdrawal,
  pipeline run lifecycle events, document/conversation lineage, v2 reference validation in capability sessions.
- **Host (`frontend/`):** `activity.ts` adapter (v2 + provenance-only v1 fallback), four-pane grid
  (rail | chat | graph | pane) with `detailsPlacement: 'none'`, Active Now click → DM + panel in one
  navigation, full-page return destination, standalone route round trips, slash-command send continuity,
  reference chips with revision/anchor, authorized preview fetch → object URL, transcript Ask wiring,
  offline sharers listed in Active Now, `dev-connor` identity.
- **Evening round (host `c9bbbb91`, `4bd4f949`, `dffada24`, `749972a9`):** "Open presentation" works (the
  action exchange sends only `{kind,id}` and re-applies revision/anchor on the authorized path; a refused
  open toasts), "Open larger preview" opens the authorized bytes in the shell lightbox, reference chips
  render in a `ComposerReferences` row above the editor with `<title> · <revision> · Slide <n>` labels,
  and "Ask in the recording" opens the Recordings page with a hidden, pre-drafted question bound to the
  originating conversation; the cited answer lands as the existing private card (0 chat frames sent).
- **Local stack:** Tilt `agentcore-middleware` local_resource on :14030 + platform env; seeds for both variants,
  the DM thread (Connor only), a real `/doc` run behind "3 changes suggested".

### Known gaps after this checkpoint
1. ~~Previews are one image per revision~~ — closed 2026-09-21 22:45: the platform serves per-slide handles
   (`<nodeId>.<rev>.<slideId>`), the host maps each revision's anchors to its own slides, and
   `node scripts/seed-active-now-scenario.mjs --decks` renders the demo "Sprint review" v1/v2 as real decks
   (`docs/design/agent-loops/README.md`).
2. "3 changes suggested" is a real run with real review verdicts, but the Yjs document carries no
   tracked-change marks (needs the document agent pipeline to actually run).
3. Feedback counts and `attention` need real document comments / lifecycle rows; the seed creates none.
4. No dedicated agent-name field in `ViewerWorkActivityDetail` (host derives it from the "… agent" line).
5. Ask is extractive (segment quotes with citations), not generative.
6. Activity layer refreshes as a whole `view` per replay batch (not delta-encoded).
7. ~~Local DynamoDB pod OOM-killed periodically~~ — heap capped + 1Gi limit `59ed733e` (2026-09-21); watch the restart count.
8. The four-pane split leaves the chat column ~165px at 1506px instead of the ~375px in
   `reference/PANES.md`; the reference chip truncates there (fix in `WorkGraphPanel.tsx` grid, in progress
   with the agent-loop host round).
9. Audit loop for the remaining hardening: `/loop 30m /active-now-audit` (`.claude/commands/active-now-audit.md`).

---

Checkpoint: 2026-09-20. This is the current handoff for the revised Active Now feature. It supersedes progress estimates in the older `docs/ACTIVE-NOW-*` handoffs, which describe an earlier scope. Those files remain useful historical research; do not repeat their completed merges.

**Status: approximately 25% of the full revised feature, as an engineering estimate, not an acceptance-test score.** The shared renderer is substantially implemented. The real Social host still uses the legacy graph because it does not supply the new `activity` prop. Most new vertical data, artifact, history and collaboration work remains. Do not describe the component preview as the completed app.

The user requested a committed handoff to resume later. Implementation work stops at this checkpoint. The broader goal remains unfinished; this document does not narrow its scope or declare it achieved.

## Read first

1. [Original design specification, copied unchanged](reference/active-now-codex-design-handoff.md).
2. [Approved Social-shell prototype, copied unchanged](reference/active-now-social-shell-preview.html). Open this HTML file in a browser; it is self-contained.
3. [Companion full-view prototype, copied unchanged](reference/active-now-parallel-activities-preview.html).
4. [Full vertical implementation plan](../active-now-vertical-plan.md), including P00–P12, API/cache decisions, rollout and acceptance traceability.
5. [Current evidence and progress ledger](../active-now-implementation-progress.md).
6. This handoff's implementation inventory, remaining issues and resume sequence below.

The original specification takes precedence over prototype shortcuts. The implementation plan explains the required production work. Source/tests establish what exists; neither a plan nor a static prototype proves runtime integration.

Original source directory:
`/Users/dev/Documents/Codex/2026-09-19/goal-image-1-so-there-is/`

The editable prototype is under its `work/component-preview/` directory: `App.tsx`, `SocialRail.tsx`, `ChatPane.tsx`, `graphComponents.tsx`, `graphData.mjs`, `activityLayout.mjs`, `viewport.mjs`, `timeline.mjs`, `Inspector.tsx`, styles and tests. Those source files use fixture data and some absolute library-source imports. Reuse behavior through published library exports; do not copy that import strategy into production.

Reference SHA-256 hashes:

| File | SHA-256 |
| --- | --- |
| Design spec | `64058571604717ba9a9fefc5d41367625698766a38185baae42c85cc3a649552` |
| Social-shell HTML | `cefc1855f0ba6817f9c48b28bed3701b1279adef61d29791401bccf8081e0bed` |
| Full-view HTML | `bf931a50094ec90ab6a9616f96a1d7133c71eb98ecb9163295c5929659dfc25b` |

## Product intent to preserve

A colleague clicks a person in Active Now and sees that person's voluntarily shared work journey: separate coding sessions and work items, a meeting and transcript, document changes, background agents, and presentation revisions. A person's day is not one pipeline. Independent activities remain disjoint; shared inputs may appear in multiple visual groups without duplicating their canonical identity. Edges need actual source provenance, not inferred same-person/day/project relationships.

- Start inside the existing Social split layout: existing chat left, constrained graph right. Keep the current rail, teams, channels, real chat/calls and existing pipeline tools.
- Full view is deliberate, retains the Social rail and hides peer chat. Inspectors do not create a second peer-chat system.
- Peer-discussion entry chooses an explicit peer DM. Work-card entry preserves the originating conversation. References/feedback restore chat and add exact context without sending automatically.
- Retain drafts, rich formatting, staged attachments, reply targets, references and scroll position per conversation; retain graph view state per viewer, organization, person, day and timezone.
- Compact approximately 200px nodes, titled effort frames, readable labels, focus mode and source folding. Uniform compact thumbnails; avoid a giant open canvas in split view.
- Default to the local day, latest 15 minutes, following now, inspector closed. Support 15/30/60-minute/full-day windows, one-minute handles, heat/event markers and interval navigation. Handle real IANA/DST day bounds.
- History must reconstruct state as of the selected time. Until that exists, label the result as recent/latest-state rather than pretending to replay the past.
- Available artifact revisions remain selectable while a later revision generates. Selecting v2 must not silently switch to pending v3. Feedback and references preserve revision/slide/page/segment anchors.
- Online presence, opt-in sharing, human review attention, process lifecycle and fresh background execution are different signals. Animate only explicitly fresh operation edges; respect reduced motion.
- Sharing intersects source access and enterprise policy. Filter nodes, edges, labels, tools, revisions, previews, counts and references on the server. Source-only ACL revocation must invalidate already-open views.
- Use internal documents/work items for the earlier Confluence/Jira scenario. Reuse existing pipeline execution/approvals, document tools, recording stores and compute services.
- Real presentation outputs, protected previews, terminal observation and grounded transcript Ask are required for the finished feature. Fixtures and status endpoints are not substitutes.

## Repository and release checkpoint

All paths below are under `/Users/dev/Projects/`. These are separate repositories, not one monorepo.

| Repository | Relevant committed work | State at checkpoint |
| --- | --- | --- |
| `realtime-examples` | `87f402f4` scoped drafts, replies, references, identity partitioning and UI pin | Main; this handoff is committed separately after that source checkpoint |
| `ui-components` | `b3310c6a` controlled activity renderer; `3f637ce6` controlled composer drafts; `b46166dfd0165dd617b8aab05a24b58ca7539411` release 2.332.0 | Main, release pushed; installed in frontend |
| `realtime-modules` | `5b6938e` opt-in v2 contracts/validation/reference codec, release 0.70.0 | Main, pushed; new version intentionally not adopted by consumers yet |
| `platform-api` | `e7f6505` outbox scan continuation; `fc01b86` source-authorization revision invalidation | Main, pushed; later document changes preserved; observed head `9c0c96f` |
| `aws-agentcore` and other supporting repos | Existing compute/source implementation referenced by the plan | No new implementation in this revised renderer checkpoint; inspect before P10 |

Frontend pins at the checkpoint:

- UI: `github:connorhoehnslalom/ui-components#b46166dfd0165dd617b8aab05a24b58ca7539411`, version 2.332.0.
- Realtime modules: `github:connorhoehn/realtime-modules#99eb8c3b7a8aaa05d75f7215e06bbe554afdfce5`, version 0.69.4. This existing document-library update was preserved during the UI install. It does **not** include the new 0.70.0 v2 reader checkpoint.
- Gateway/platform pins must be inventoried independently before adopting v2. A sibling checkout changing does not update a Git-pinned consumer.

Concurrent document work was active in the same main checkouts. Its UI history/review/export releases and app changes were preserved. Do not revert them or treat every recently changed file as this feature's work.

## Work log: completed implementation

### 1. Specification and baseline investigation

Read the supplied design handoff, latest Social/full prototypes and editable prototype, repo Claude instructions and constitutions. Reconciled the requested design with the actual source and wrote the full vertical plan. The goal was explicitly authorized to implement `docs/design/active-now-vertical-plan.md`.

Mapped the real architecture: source hooks → durable ingestion/projection → platform sharing/source authorization → HTTP snapshot and gateway replay → shared client hook → Social host and shared graph. Identified that existing pipeline/artifact relationship fields were accepted by contracts but not fully consumed by projection; compute identities conflate some sessions with machines; exact historical reconstruction, real PPT revisions/previews and interactive transcript Ask were not established.

### 2. Platform correctness fixes

`e7f6505`: the outbox drainer discarded `LastEvaluatedKey`, so later eligible rows could starve behind filtered pages. Added bounded continuation, including empty filtered pages; wrap-around; cursor retention on scan/claim errors; and one in-flight drain shared by timer/manual calls. New regressions failed before the fix. Six outbox tests passed afterward.

`fc01b86`: grant/membership revision alone did not change when a source document became unauthorized. Added `src/work-graph/authorizationRevision.ts`: an effective digest of authorized IDs, disclosures, capabilities and source health, combined with base policy revision. Snapshots/cursors bind to that digest after source authorization. Normal content/status/heartbeat timestamps are excluded. Route tests cover source-only deny/outage/recovery and old-cursor rejection; 25 policy/route/digest tests passed.

Limits: real two-account source-only revoke in the live browser remains unverified. The digest also changes with visible topology changes, so P08 must avoid unnecessary disruptive resnapshot behavior while retaining authorization safety.

### 3. Shared activity renderer

Source commit `7fae2d2c` in isolated worktree was cherry-picked as `b3310c6a` on UI main. Do not cherry-pick it again. Release 2.331.2 already included it; 2.332.0 retains it.

New/relevant files in `ui-components`:

- `src/components/graph/work/WorkActivityGraph.tsx`: controlled composition, time window, effort focus, canvas, on-demand accessible list and inspector.
- `WorkActivityCanvas.tsx`: React Flow instances, stable fit/focus behavior, measured geometry, active-edge gating.
- `WorkActivityNode.tsx`: compact BaseNode composition, status/freshness distinction, tools, attention, thumbnail, ready/pending revision and feedback affordance.
- `WorkArtifactInspector.tsx`: available revision tabs, exact revision/anchor callbacks, pending/unavailable handling and focus restoration.
- `WorkTimeWindow.tsx`: presets, range handles, events, follow-now and honest recent-state label.
- `effortLayout.ts`: explicit membership, per-effort visual instances, topological levels, whole-group packing, horizontal/vertical candidates, source folding, label clearance and focus layout.
- `src/components/forms/RangeSlider.tsx`: accessible dual native range inputs.
- `types.ts`, graph/form barrels and root type/export snapshots: additive interfaces.
- `demo/active-now.html`, `demo/src/active-now.tsx`, `docs/active-now.md`: explicit fixture and usage notes.

`WorkGraph` selects this renderer only when supplied `activity`. Without it, the legacy path is preserved. This is why the live app still looks old.

The controlled `WorkActivityPresentation` contains `efforts`, authorized node `details`, explicit `activeEdgeIds`, optional reversed presentation directions, split/full `mode`, window/day bounds, temporal mode, event buckets, view state and callbacks. Node details support immutable ready revisions, separate pending generation, freshness, tools, attention and feedback. The host must provide truthful authorized data; the UI does not invent history, authorization or execution.

Layout uses approximately 200px nodes. Source context can fold as density increases; focusing restores it. Shared source nodes use multiple visual instances with one canonical ID. Fit is driven by structural/layout intent, not every status update. Real browser checking caught non-interactive nodes caused by React Flow disabling pointer events; this was fixed. It also caught a clipped current deck in split mode; compaction was adjusted.

### 4. Draft and chat continuity

UI source `a642b6f5` in the draft worktree became main `3f637ce6`, released as `b46166df` / 2.332.0. New additive composer API is documented in `ui-components/docs/chat-draft-continuity.md`.

- Optional controlled `RichChatDraft` holds HTML/mention/document atoms, `File[]` and command context.
- `onDraftChange(next, previous)` supplies the exact prior object. Hosts compare it before applying an asynchronous clear, preventing an old send from erasing a newer draft after remount.
- `onSend` still supports synchronous void callbacks and now accepts boolean or Promise acceptance. False/rejection keeps the draft; rejection shows a retry message. Pending sends disable duplicate sends/editing in that composer.
- Handles files-only messages and completion after unmount. Does not rebuild Tiptap for routine prop changes.

App commit `87f402f4`:

- `frontend/src/work-graph/cacheIdentity.ts` partitions memory by viewer/org/issuer. JWT decoding is for cache partitioning only, never authorization. Unknown credentials receive bounded opaque in-memory identities; raw tokens are not persisted/logged as keys.
- `workspace.tsx` stores each conversation's references, rich draft/files, sending state and reply target. Delayed clears compare captured draft/reference/reply identity. Nested providers reuse the parent.
- `App.tsx` places an identity-keyed workspace above route changes; embedded/standalone hosts retain fallback providers.
- `MessagesPage.tsx` selects a conversation without deleting another conversation's references; wires controlled drafts, per-channel sending and replies.
- `RichChatSurface.tsx` returns send/upload acceptance to the composer, waits for authenticated file completion, rejects on conversation departure, clears wait timers, and prevents an upload from posting into a different conversation. Leaving during upload retains the draft; it does not promise resumable durable uploads.
- WorkGraphPanel view keys include viewer/org identity, person, day and timezone. Day/timezone forwarding from the earlier timeline work is included.

No messages were sent during final browser checking.

### 5. V2 shared contract checkpoint

`realtime-modules` 0.70.0 / `5b6938e` adds `contractsV2.ts`, `validationV2.ts`, index exports and reference codec extensions. See that repo's `docs/work-graph-v2-rollout.md`.

Includes explicit effort membership; immutable available revisions and anchors; pending generation attempts; independent operation/human-attention freshness leases; feedback cutoff; bounded event buckets; query interval and temporal coverage; composite cursor claim types; and revision/anchor reference v2.

Validation keeps v1 exact readers unchanged. It rejects extra private fields, dangling members, details/operation evidence on locked or existence-only entities, duplicate evidence, pending-as-ready revisions, attention aimed at absent revisions, and future entity/revision/count data in as-of results. Local-day bounds use actual IANA/DST windows. ISO entity timestamps compare instants, not lexical strings.

`decodeAnyWorkReference` reads v1/v2; `encodeWorkReferenceV2` is opt-in. The old v1 decoder still rejects v2. **No new API/WS writer, recipient resolver, source-event v2 schema, replay protocol, signed composite cursor implementation or historical reconstruction is enabled.** Do not start writing v2 references until downstream storage/resolvers accept and authorize them.

## Verification evidence and limits

| Area | Result at this checkpoint |
| --- | --- |
| UI renderer initial full gate | 790 files, 8,509 tests passed, 2 skipped; lint and build passed |
| UI composer isolated gate | 791 files, 8,517 tests passed, 2 skipped; lint and build passed |
| UI integrated 2.332.0 release | 792 files, 8,521 tests passed, 2 skipped; lint and production build passed |
| Shared contract 0.70.0 | 114 Jest suites, 1,392 tests passed; build and 29-subpath export verification passed; typecheck passed |
| Focused shared work-graph tests | 9 suites, 85 tests passed |
| App final checkpoint | 16 files, 74 focused tests passed; `npm run typecheck` (`tsc -b`) passed; production build passed |
| Platform fixes | 6 outbox tests plus 25 route/policy/digest tests passed; production build passed |
| Platform full typecheck | Failed in existing document/pipeline/video/test typing areas; not a wholly green baseline claim |
| Installed UI artifact | All 260 files under installed `dist/` matched producer `dist/` byte-for-byte; frontend pin verified |
| Local runtime | Frontend HTTP 200; platform `/health` HTTP 200 with DynamoDB/Redis healthy; Tilt frontend Ready/UpToDate and runtimeStatus ok |
| Final live app browser smoke | Chromium at 1440×900, `/social/chat/c/general?as=frank`: connected, real composer rendered, zero page exceptions. Active Now was empty at that moment. No new-renderer acceptance claimed |

Component fixture browser matrix: 24 cases across viewport widths 1280/1440/1920/2560, split/full modes and 2/3/5 efforts, at height 900. No page exceptions or measured label/card intersections; current deck visible. Selecting v1 and referencing it returned the exact revision selection to split fixture state. **The split fixture used a fixed approximately 895px graph pane. This does not cover the real app's narrower panes or the full requested viewport-height matrix.**

Committed evidence:

- [Split component fixture](evidence/component-split.png).
- [Full component inspector fixture](evidence/component-full-inspector.png).
- [Component browser matrix results](evidence/component-browser-matrix.json).
- [Local app smoke screenshot](evidence/local-app-checkpoint.png).

The full inspector image is captured evidence, not a separate claim of complete visual acceptance. The prior component demo work still needs the repo-prescribed Playwright e2e gate and the real-app acceptance matrix.

Temporary detailed logs remain under `/tmp/active-now-*` (not durable): `release-tests.log`, `release-build.log`, `release-lint.log`, `contract-repo-tests.log`, `contract-build.log`, `contract-all.log`, `host-final-tests.log`, `host-final-typecheck.log`, `host-final-build.log`, `install.log`. The results above are the durable summary. Build warnings about bundle size and existing test-environment media/act/sourcemap warnings are not recorded as passed product behavior.

## Important unfinished work and known risks

1. **Visible integration:** `WorkGraphView.tsx` only passes nodes/edges/sources. It never passes `activity`. Integrate the shared renderer in the actual Social panel using authorized membership/details; label any temporary fixture explicitly. Do not infer all efforts from connected components or make the whole day one graph.
2. **Entry/destination:** Active Now clicks currently open a graph beside the existing conversation. Explicit peer-DM entry is unfinished. Work-card entry must retain its originating conversation. The draft reference UI still shows a count, not full revision/anchor context.
3. **Routes:** standalone full-page close goes to `/social/chat`, losing original conversation context. `WorkGraphPanel.select()` writes `panel.*` search params even on the standalone route, whose parser reads unprefixed fields. Fix URL/state round trips and return destinations. Existing in-place `workGraphFull=1` expansion hides chat rather than navigating.
4. **State:** focus, source expansion, time range/follow-now and inspector revision state are not fully persisted in the real host. Scroll continuity needs browser evidence. V1 reference keys only distinguish node/edge, not revision/anchor. Identity-scoped memory does not imply reload persistence.
5. **Commands:** the slash-command branch of `MessagesPage.sendAndRefresh` still launches a promise and returns void, clearing the composer before command completion. Its delayed outcome path needs explicit conversation binding. The new async composer contract alone does not fix that host branch. Regular attachment departure is covered separately.
6. **Inspector/layout:** new split inspector currently takes layout space; the handoff calls for an overlay in split mode. Verify actual 500–700px panes. Long skip-level edge paths can cross intervening nodes even when labels are clear. Cycle IDs are detected, but producer quarantine and robust cycle rendering remain unfinished.
7. **Legacy freshness:** the old renderer/timeline can animate running/not-ended edges without lease expiry. New renderer depends on host `activeEdgeIds`; no authoritative lease-fed host exists yet.
8. **Provenance and identities:** implement real producedByRunId/artifactIds/explicit resource joins, durable work-item evidence, distinct terminal session/job attempt/machine IDs and pending joins. Current projection does not realize the full approved story.
9. **History:** current snapshots are latest projected state, not as-of reconstruction. Need versions/checkpoints, late/out-of-order handling, upstream context, real local-day composite cursors and replay. DTO validation is only a boundary guard.
10. **Artifacts:** no verified real presentation generation/revision/slide-preview vertical slice. Need protected immutable outputs, pending/failure/retry metadata, exact revision actions and authorization. Do not pass generated thumbnail placeholders as real outputs.
11. **Permissions:** extend server filtering to effort titles/membership, revision/detail metadata, tools, feedback and heat counts. Verify source-only revoke in open UI and during source/preview actions. Current digest tests do not replace that proof.
12. **Live transport/discovery:** existing gateway polls platform replay/authorization and rail summaries are not fully live. Event hints, batched safety revalidation, composite day replay, reconnect fencing and honest stale states remain.
13. **Collaboration:** recipient-safe v2 reference resolution, authorized feedback index/chat jump, revision/anchor URLs and source-authorized action exchange are not implemented.
14. **Compute/transcripts:** existing compute status/control capabilities are not proof of real terminal output observation. Actual transcript Ask with permitted source execution, validated citations and mid-query revoke remains.
15. **Release/acceptance:** no complete two-account real-source demonstration of the revised feature, full browser matrix, migration/backfill/rollback rehearsal or all enterprise denial cases. Do not enable v2 writers based only on this checkpoint.

## Roadmap and order of execution

The detailed P00–P12 plan remains the complete scope. Current assessment:

| Package | Current state | Next exit evidence |
| --- | --- | --- |
| P00 baseline/capability inventory | Partial | Inventory actual artifact/Ask/compute capabilities and installed pins; live source-only revoke with two accounts |
| P01 versioned contracts | Partial | Negotiate transport versions; finish source lineage/session events and cursor/replay contracts; mixed-reader/writer tests |
| P02 shared UI | Substantial source implementation | Split-overlay inspector, narrow-pane behavior, cycle/edge routing and complete visual/a11y matrix |
| P03 real host | Partial foundations | Supply `activity`, explicit destination, full URL/view/draft/file/ref/scroll continuity |
| P04 provenance/producers | Not implemented for revised design | Real authoritative events create correct separate efforts and causal edges |
| P05 history/persistence | Outbox bug fixed; remainder open | Genuine as-of results, late events, DST/composite replay and bounded reads |
| P06 authorization | Source digest fixed; remainder open | V2 detail/count filtering and live revoke/action adversarial tests |
| P07 artifacts | Open | Actual v1/v2 ready artifact, v3 pending, protected previews and failed retry |
| P08 live transport | Open | Fresh operation leases, authorized replay/discovery, reconnect and stale handling |
| P09 references/feedback | Codec and draft foundations | Exact anchored messages, recipient-specific resolution, safe counts/chat jump |
| P10 compute | Open for revised requirements | Real session identity, durable recovery and separately authorized observation/control |
| P11 transcript | Open | Real authorized Ask, grounded citations and mid-query revocation |
| P12 integrated release | Partial package/runtime evidence | Full real-data/browser/ACL acceptance, migration and rollback |

Recommended first continuation:

1. Read the archived spec and run the archived prototype. Reinspect main statuses and package pins; do not remerge historical worktrees.
2. Fix the remaining host URL/destination and command-send continuity gaps. Add focused regressions before changing the behavior.
3. Wire the new renderer into the real Social shell with an explicit fixture mode first if needed for layout verification. Preserve the real authenticated production path. Do not represent fixture people/activity as live.
4. Agree the v2 producer/transport contracts, then implement one real authorized document/work-item activity from source mutation through projection, live update and compact UI. Prove it with two accounts and source-only revoke.
5. Deliver the real artifact revision slice, then anchored chat collaboration, parallel efforts/history, and compute/transcript depth, following dependencies in the plan.
6. Complete the final acceptance matrix and package/runtime/migration checks before marking the goal complete.

## Working procedures

- Read `~/.claude/CLAUDE.md`, each repo's `CLAUDE.md`, `.agent/CONSTITUTION.md`, applicable `AGENTS.md` and relevant memory before editing. Agent-hub is retired; do not attempt registration or handoff calls to it.
- Preserve concurrent document work. Inspect `git status`, current HEAD, diff and installed bytes before changes. Use isolated source worktrees for bounded parallel work; one integration owner handles barrels, lockfiles, routes and release bundles.
- Reusable UI belongs in `ui-components`; transport/contracts/hooks belong in `realtime-modules`; frontend is host glue; authoritative ACL/history/actions belong in platform/source owners. Use existing pipeline/document/chat primitives. Do not introduce source-path imports or hand-rolled replacement UI.
- Use `rg`/`rg --files`. Batch independent reads; keep edits, installs, dependent builds, approvals and state changes sequential.
- Run focused meaningful regressions first. UI commits require `npm test`, `npm run lint`, `npm run build`; demo/e2e changes additionally require Playwright e2e. Frontend typecheck is **`npm run typecheck` / `tsc -b`**, never bare `tsc --noEmit` against its solution config.
- UI worktree `dist/` is validation output. Do not merge hashed bundles from parallel branches. Merge source, build once on main, commit release `dist/`, then install the exact SHA into consumers.
- After npm install, verify package.json and lockfile retained the intended SHA. Compare all installed dist files with the producer. Restart the actual Vite process via Tilt; deleting `.vite` while Vite runs does not prove it reloaded.
- Do not reset/delete the shared local database or unrelated worktrees. Do not claim history, ACL enforcement, terminal observation, artifact generation or final delivery from mocks alone.
- Keep short progress updates and report evidence/limits. Percentages are estimates of the full revised feature, not test pass counts. Do not reuse the older 50%/65% figures for this expanded scope.
- User explicitly requested agent status during this handoff. The three existing agents were asked for read-only audits; no new implementation workers were spawned. Future delegation should follow current session authorization.

## Local runtime and useful commands

Observed services: frontend 15174; platform API 13001; gateway 18080; DynamoDB Local 18000; Redis 16379; message queue 13910; LVS 3901; Tilt 11350. Reinspect actual listeners before assuming a service is absent.

```sh
cd /Users/dev/Projects/realtime-examples
open docs/design/active-now/reference/active-now-social-shell-preview.html
curl -s http://localhost:13001/health
tilt --port=11350 get uiresources frontend-dev -o json
tilt --port=11350 trigger frontend-dev
cd frontend
npm run typecheck
npm test -- --run src/work-graph src/components/social/__tests__/RichChatSurface.test.tsx src/pages/__tests__/MessagesPage.workReferences.test.tsx src/app/__tests__/socialChatRoute.test.tsx
npm run build
```

Use the actual running Tilt port. `tilt get ...` without `--port=11350` failed against the absent default server. After restart, the local resource reported `runtimeStatus: ok`, Ready/UpToDate true and `updateStatus: not_applicable`; for this serve-only resource that is the observed healthy state, not `updateStatus: ok`.

Live app link: `http://localhost:15174/social/chat/c/general?as=frank`.
Legacy Carol panel link: `http://localhost:15174/social/chat/c/general?as=frank&panel=work-graph%3Adev-carol&panel.day=2026-09-20&panel.timezone=America%2FNew_York`. Fixed date/grants may be stale when resumed.

Explicit shared-component fixture: `http://127.0.0.1:15185/active-now.html`. It was running from the UI `active-now-upgrade` worktree. To recreate:

```sh
cd /Users/dev/Projects/ui-components
npm run demo -- --host 127.0.0.1 --port 15185
```

The managed browser tool reported no browser available; the user's default browser was opened with macOS `open`, and isolated Chromium checks used installed `@playwright/test`. The final app smoke used a separate browser context, not the user's active tab.

Seeds exist at `scripts/seed-active-work.mjs` and `scripts/seed-chat.mjs`. Inspect their flags/idempotency and current data before rerunning. The earlier Carol lease was time-limited; final browser smoke showed no one sharing work. This is not evidence that the new feature is populated or broken. Earlier sample document IDs were `a27bd423-ed25-4824-ad8e-bc657bc58f63` (Sprint review) and `e1dc2cea-0151-49a7-a5aa-8330a7e6d98e` (Planning notes); verify existence/permissions rather than relying on them.

## Worktrees and agent confirmations

Retain these checkpoints; their source is already integrated:

- UI `.claude/worktrees/active-now-upgrade`, branch `codex/active-now-upgrade`, source `7fae2d2c` → main `b3310c6a`. Validation builds leave dirty dist here.
- UI `.claude/worktrees/active-now-drafts`, branch `codex/active-now-drafts`, source `a642b6f5` → main `3f637ce6`. Validation builds leave dirty dist here.
- Older `active-now-worktrees/*` and `realtime-examples-active-now` are historical. Do not cherry-pick their already-merged commits again.

Read-only agent reports at handoff:

- `activity_timeline`: prior UI `42547e0f` is an ancestor of current main. Legacy hourly strip remains; the new controlled renderer requires host-provided effort/time/freshness data. Legacy running-edge motion is not lease-safe.
- `graph_page_layout`: prior app `7e241b10` is already on main. Standalone CSS caps canvas at 280–420px and content at 1440px. Flagged full-route return/selection mismatch, missing `activity` prop and split inspector sizing. These remain open, not completed by the older layout fix.
- `templates_redesign`: prior UI `84c943ca` is on main. Removed duplicate Browse starters, retained New template and relabeled Start from a template. Its 21 focused tests/lint/build passed; its older full run had unrelated graph snapshot failures, superseded by the current green integrated UI release. This is earlier Documents work, not completion of Active Now.

For earlier stack recovery, shared work ingestion, security audits and initial runtime integration, consult `docs/ACTIVE-NOW-IMPLEMENTATION-LOG.md`, `docs/ACTIVE-NOW-WORK-GRAPH-RESEARCH.md` and `docs/ACTIVE-NOW-COMPUTE-RESEARCH.md`. Their test results are historical and their completion estimates do not apply to this revised design.

## Suggested resume instruction

> Read `docs/design/active-now/README.md`, the archived design spec and Social-shell prototype, and `docs/design/active-now-vertical-plan.md`. Continue the full approved Active Now upgrade from the current main checkouts. Preserve concurrent document work. The shared renderer is released but the real host does not pass `activity`; start with the documented host integration/continuity gaps and one real permission-safe vertical activity slice. Reuse existing pipeline, document, chat and compute systems. Keep v1 compatibility; do not enable v2 writers until receivers and authorization are implemented. Maintain the evidence ledger and finish all P00–P12 acceptance work before claiming completion.
