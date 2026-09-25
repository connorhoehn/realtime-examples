# Documents detail view redesign — plan (2026-09-23)

Goal (user, 2026-09-23): "execute this style of redesign for the docs when it goes into the four pane detail
view. maintain your ui component usage". Mockup:
`~/.codex/generated_images/01a0bcc7-6b6b-7843-9c8f-28fa8a5eba68/exec-6c77c428-8528-4b58-8d78-4dc7ca85d294.png`
(an "Org / Work / Run draft" screen at ~1670×940).

Abbreviations: **UI** = ui-components, **RM** = realtime-modules, **PA** = platform-api, **RE** = this repo
(`frontend/` unless noted), **EC** = event-catalog. `file:line` refers to `main` at the time of writing. The
UI checkout is 12 commits behind `origin/main` (2.384.2); UI line numbers below are from `origin/main`.

Rules this plan is held to: every pixel comes from UI composites (add the primitive to UI first, then use
it); every live read goes through an RM hook; state lives in the data layer (PA/DDB + the relay), not in a
tab; any number on screen is real or says why it is missing. No `style={{…}}`.

---

## 0. What the four-pane view is today

`/documents/:documentId` (`app/App.tsx:667`) renders inside `DocumentExplorer`
(`components/doc-editor/explorer/DocumentExplorer.tsx`), which is UI `ExplorerLayout` with four panes:

1. **App sidebar.** `AppShell` `sidebar` (`AppLayout.tsx:818`). On documents it folds to `CollapsedIconStrip`
   (`useAppChrome` `collapseSidebar`, `AppLayout.tsx:154-186`). Primary nav is the top `NavTabs`
   (`AppLayout.tsx:414-431`, `:686`): Previews, Social, Documents, Pipelines and Media.
2. **Explorer rail.** A views shelf plus a `TreeView` of documents, grouped by type folder and nested by
   `parentId` (`DocumentExplorer.tsx:657-700`). Search sits in `railHeader` and New in `railActions`
   (`:866-899`).
3. **Pane.** `DocumentEditorPage` → UI `EditorShell` (`DocumentEditorPage.tsx:2408-2476`), with breadcrumbs,
   title, the lifecycle `statusPill`, participants and a byline, plus tabs Editor / Comments / Versions / History
   (`editorShellBinding.ts:487`, UI `EditorShell.tsx:52`). The pinned `DocumentComposerDock` is the footer on page
   and diagram documents (`:2451-2466`).
4. **Context column.** UI `ContextColumn` (`DocumentExplorer.tsx:853`) holds the `DocumentWorkbench` panel
   (task card, Comments, Activity, Details; `DocumentWorkbench.tsx`) and page-registered panels. It starts
   folded to an icon rail (`workbenchPreference.ts:23`, `workbenchEntries.tsx:22`).

The mockup keeps the same four panes and changes what each one says.

---

## 1. Mapping: mockup element → Documents concept

"Exists" names what is already there. "Data" says whether the number or state is real today, becomes real
through a workstream here, or has no backend and is therefore not shown (§4).

### 1.1 Top bar

| Mockup | Becomes | Exists | Data |
|---|---|---|---|
| "Org · Mock workspace" brand | The app brand, unchanged | `AppLayout.tsx:660-720` | real |
| `⌘K Search` | A search trigger that opens UI `CommandPalette` over documents, pipelines and people | `CommandPalette` exists in UI but no host wires it; no trigger primitive exists | real (the lists already loaded) |
| `demo-macbook · 1` health pill | The existing `ConnectionPill`, left as is | `AppLayout.tsx:734` | real. A compute-device pill is not added, because no RM hook reports devices |
| `Demo User · SME` | The existing account menu | AppLayout | real. The **role label is dropped**: there is no role model |

### 1.2 Global nav (pane 1)

| Mockup | Becomes | Exists | Data |
|---|---|---|---|
| Grouped nav (PLAN / DESIGN / BUILD / RELEASE / ORG) with icons and collapsible heads | UI `NavRail` with `group` headings (`NavRail.tsx:45,59`) in the `AppShell` sidebar on `/documents/*`, listing **this app's real sections** grouped (for example Work: Documents · Pipelines · Active Now; Social: Chat · Calls · Recordings; Media; You: Profile) | `NavRail` groups exist; the sidebar today holds conversations (`CollapsibleSidebar.tsx`) | real routes only. The mockup's Initiatives, Designs, Promotions, Distillation, Session config and so on do **not** exist here and are not invented |

This is the only app-wide change. It is scoped to the documents surface through `sidebarPreference.ts`'s
`SidebarSurface`, so Social and Pipelines keep their sidebar. It is a decision for the user (§4, risk 9).

### 1.3 Scope header (spans panes 2–4)

| Mockup | Becomes | Exists | Data |
|---|---|---|---|
| Breadcrumb `Plan › Initiatives › Observability` | The explorer scope: the type folder › parent document(s) › scope document | Tree data in `DocumentExplorer`; UI `Breadcrumbs` | real |
| Title "Observability Platform" | The **scope** document (the `parentId` the open item belongs to), or the type folder when it has no parent | `DocumentInfo.parentId` | real |
| `In progress` pill | The scope document's work status, as a `StatusPill` | new field (§2.1) | real after WS-B |
| "18 / 52 points delivered" | Σ `points` of the scope's children with status `done`, out of Σ over all children | new fields | real after WS-B. Hidden while no child has points |
| "$1.46 spent" | Σ cost of the runs dispatched from run drafts of the scope's children (`costOfRun`, `agentLoops.ts:231`) | new (§2.3) | real after WS-B. Hidden when there are no linked runs |
| "$95 project allocation" | **Not shown** | none | no backend (§4) |
| OWNER avatars | Scope document owner (the lifecycle `ownerId`, `DocumentLifecycleRepository.ts:38`) as `PresenceAvatars` | yes | real |
| SMES avatars | **Not shown** | none | no role model (§4) |
| Repo link `connorhoehnsalom/orgiq-observability` | **Not shown** | none | no repo link on documents (§4) |
| `⋯` | The explorer's existing row menu for the scope document (rename, share, move) | `DocumentExplorer` row menu | real |
| Tabs Work · Decisions 2 · Agents 2 · Budget | **Work**: the list. **Decisions**: children linked as `decided-by` (§2.1). **Agents**: run drafts and dispatched runs in scope (§2.2). **Budget**: omitted | new | Work, Decisions and Agents are real after WS-B. Budget has no backend |

### 1.4 Work list (pane 2 — replaces the tree when grouped by status)

| Mockup | Becomes | Exists | Data |
|---|---|---|---|
| "Work 11", `+` and collapse `‹` | `ExplorerLayout` `railTitle` with the count, `railActions` (New document), `onToggleRail` | `DocumentExplorer.tsx:866-899` | real |
| "Search work…" | The existing explorer `SearchInput` | `:868` | real |
| "Priority ↓" sort select and filter button | UI `Select` (sort: Priority · Status · Updated · Title) and UI `FilterPopover` (`FilterPopover.tsx:75`: type, owner, priority) | `FilterPopover` exists (2.384.0) | real |
| Groups "Next up 4 / In progress 2 / In review 1 / Done 4", collapsible with counts | UI `GroupedList` groups (`GroupedList.tsx:67`) keyed by work status. The rail gets a **Group by: Folders \| Status** switch, and Folders keeps today's `TreeView` | `GroupedList` exists; no leading or drag slot | real after WS-B. Untracked documents group under **"Not planned"**, never as a default "Next up" |
| Row: checkbox, title, owner avatar, "5 pts · Layla Hassan" | A `GroupedList` row with a new `leading` slot (UI `Checkbox`: toggles `done`) and a subline built from `Avatar`, points and owner name | `GroupedListRow` has `icon/title/pill/subline/trailing` (`:80-101`) | points and owner are real after WS-B. Owner falls back to the lifecycle owner |
| `Bug` chip | UI `Chip` from the document's **type** (`DocumentInfo.type`) | yes | real |
| "Agent running" (blue dot) | `StatusDot` plus the label, when a run dispatched from this document's run draft is live (§2.2 `activeRun`) | UI `StatusDot.tsx:30` | real for run-draft runs. Composer-started deck or page runs show only in the detail task strip until they record the same link (§4, risk 6) |
| "Awaiting review" (hollow dot) | The lifecycle status `in_review` / `changes_requested` (`lib/document-lifecycle.ts:140`) | yes | real |
| Drag handle | A new `GroupedList` reorder: dragging within a group writes `rank`, and dragging across groups writes `status` too | none (GroupedList says "nothing moves") | real after WS-B |
| Selected row | `current` row | `GroupedListRow.current` | real |

### 1.5 Detail column (pane 3 — `EditorShell`)

| Mockup | Becomes | Exists | Data |
|---|---|---|---|
| `› OpenTelemetry everywhere / Story wi-obs-e1-s4` | `EditorShell.breadcrumbs` (parent), a type `Chip` and the document id in mono | `editorShellBinding.ts:433` | real. The id is the document id; there is no separate work-item key |
| Title and subtitle "Service-by-service migration" | `EditorShell.title` plus a **new `subtitle`** from `DocumentInfo.description` | `description` is on the list row | real |
| `⋯` | `headActions` (Share and the existing header actions) | `DocumentEditorPage.tsx:2446-2451` | real |
| `Open ▾ · 5 points · (LH) Layla Hassan · Priority: High ▾` | A new UI **`WorkItemMetaBar`** in a new `EditorShell.metaBar` slot: status `Select`, points, owner (person picker over `usePeopleDirectory`) and priority `Select` with a toned `Chip` | none | real after WS-B. Empty values read "No status", "— pts", "Unassigned" and "No priority", and each one is editable |
| Tabs Brief · Discussion 3 · Activity | `EditorShell.tabs`: **Brief** (new; the default for tracked documents), then **Page / Slides / Diagram** (the existing `editor` tab, labelled by kind), **Discussion** (the existing `comments`, with the open-thread count, `:2432`), **Activity** (the existing `history`) and Versions | `DEFAULT_EDITOR_SHELL_TABS` | real |
| **Outcome** | A new UI `OutcomeSection` (a `DetailSection` with editable text) holding `work.outcome` | `DetailSection.tsx:19` | real after WS-B |
| **Acceptance criteria** checkboxes | A new UI `ChecklistSection` over `work.criteria`, a **typed, server-readable** list, so a pipeline can read it (the server cannot read the Y.Doc; `workItems.ts:19-24`) | none | real after WS-B |
| **Dependencies & decisions** with Completed / Approved chips | A new UI `LinkedItemsSection` over `work.links` (`depends-on` / `decided-by`). The chip is the **linked** document's lifecycle status (Approved) or work status (Completed), read at request time | none | real after WS-B |
| **Planning notes** (avatar, name · role · time, text) | A new UI `CommentList` (compact, read-only) showing the newest unresolved threads from `useDocumentComments`; "View all" goes to Discussion | `hooks/useDocumentComments.ts` | real. The **role** shows only if the profile has a title, otherwise it is left out |
| Docked composer: `✦ Agent ▾ ⌥2`, "This work item" chip | The existing `DocumentComposerDock` (`RichChatComposer modeControl="menu"`), mounted as the footer on the **Brief** tab too, with `references=[{id, label:'This work item'}]` (`DocumentComposerDock.tsx:420`) | yes | real |
| `/workflow ⟡ migration-plan` chip | A new `/workflow <pipeline>` command. Its argument menu lists `usePipelineCatalog` entries of kind `agent` and the `document-edit` pipelines that fit this document's kind. The chosen one is the draft's pipeline | `commands` (`RichChatComposer.tsx:295`); the catalog hook (RM `usePipelineCatalog.ts:188`) | real |
| `**Goal:** …` markdown body | The composer draft, which becomes the run draft's instruction | yes | real |
| `Workflow ▾` in the strip | `toolbarExtras`: the same picker as `/workflow` | yes | real |
| `/ commands` | The library hint for `commands` | yes | real |
| `Prepare run →` | `submitLabel={{agent:'Prepare run'}}` (`RichChatComposer.tsx:455`). Send **upserts the run draft** (§2.2) and opens the Run draft panel. It never starts a run | new route | real after WS-B |

### 1.6 Run draft (pane 4 — a `ContextColumn` panel)

| Mockup | Becomes | Exists | Data |
|---|---|---|---|
| "Run draft · Not started" with collapse `^` | A new UI **`RunDraftPanel`**, registered as a `ContextColumn` panel beside the Workbench. The state label is the draft's `status` (No draft / Draft saved / Dispatching / Running / Completed / Failed) | `ContextColumnPanel` (`ContextColumn.tsx:41`) | real after WS-B |
| "Migration plan · For this work item" | The draft's pipeline name (`PipelineKindMark` plus the catalog name) and the target document | catalog | real |
| Agent `Implementation agent ▾` | UI `Select` over the same catalog subset as `/workflow` | catalog | real |
| Model `Haiku ▾` | UI `Select` over the priced model aliases (`llm-pricing.ts:41-43`: haiku, sonnet, opus). **Disabled with a reason** for pipelines that set their own model | none | real |
| Estimated cost `$0.03 – $0.30` | The minimum–maximum of `costOfRun` over the pipeline's recent completed runs (the rollup `recent`, ≤ 5), **repriced at the chosen model** from those runs' token use (`computeCost`) | rollup (`run-rollup.ts:57,112`), `pipelineCost.ts` | real after WS-B. **"No prior runs"** when the pipeline has none |
| Duration `1 – 6 min` | The minimum–maximum of `completedAt − startedAt` over the same runs | rollup `recent` | real after WS-B |
| "ⓘ Low confidence · No prior runs" | Confidence from the sample size n: none (0), low (1–2), medium (3–5); the note says n ("Based on 3 runs") | none | real |
| Run budget `$ 0.30` ✎ | **A token budget** (`contextBudgetTokens`, enforced: a stop with reason `budget`, `agentLoops.ts:462,503`), with a derived "≈ $x at Haiku prices" line. A dollar cap is **not** offered until PA enforces one (§4, risk 3) | `/generate` and the trigger accept `contextBudgetTokens` | real (tokens) |
| `› Advanced settings` | UI `Disclosure` holding the hints, approval gate (the pipeline's approver = the requester, as `documentAgentEdit.ts:31` does) and sources | yes | real |
| "Sprint access required · Link your profile to verify your grant · Link profile →" | A new UI **`AccessNotice`**. It is driven by `GET /api/documents/:id/write-policy` (`documentLifecycle.ts:53`: `canWrite` ∧ grant `edit`/`manage`). Wording: "Edit access required — you can view this item but not dispatch work on it", with the action **Request access** (the document share and request flow) or none. It is hidden when `canWrite` | write-policy exists | real. "Sprint access" and "Link profile" have no backend and are not copied |
| `Save draft` | Upserts the draft (idempotent `PUT`, §2.2) | new | real after WS-B |
| `Dispatch agent` (disabled) | `POST …/run-drafts/:draftId/dispatch`, enabled only when the draft is saved, `canWrite` holds, the pipeline is published (or will be published by `/generate` `mode:'run'`) and the estimate is loaded or explicitly acknowledged as "No prior runs". The disabled state carries its reason | trigger route (`pipelineTriggers.ts:215` idempotency) | real after WS-B |
| "ⓘ Nothing runs until you authorize it." | A static footnote, and **true**: Prepare run and Save draft never trigger anything | — | real |
| (After dispatch) | The panel becomes the live run: UI `AgentTaskCard` fed by `useAgentLoopRun` (agent loops) or the `pipeline:run:<runId>` frames, with **Stop** through the existing cancel route (`pipelineTriggers.ts:641`, forwarded across replicas by `runControlForwarding.ts`) and **Open run** | RM `useAgentLoopRun.ts:153` | real |

---

## 2. Data model changes (PA owns them; RM mirrors the types)

### 2.1 Work fields on a document — table `document-work` (PK `documentId`)

```ts
interface DocumentWork {
  documentId: string;
  organizationId: string;
  status?: 'next' | 'in_progress' | 'in_review' | 'done';   // absent = "Not planned"
  points?: number;                  // 0..100, integer
  ownerId?: string;                 // absent → the lifecycle ownerId on read
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  rank?: string;                    // fractional index within its status group (drag order)
  outcome?: string;                 // ≤ 2000 chars, plain text
  criteria: Record<string, { text: string; done: boolean; rank: string; doneBy?: string; doneAt?: string }>;
  links: Record<string, { documentId: string; relation: 'depends-on' | 'decided-by' }>;
  fieldRevisions: Partial<Record<'status'|'points'|'ownerId'|'priority'|'rank'|'outcome', number>>;
  revision: number;                 // CAS version, +1 per applied write
  updatedAt: string; updatedBy: string;
}
```

- **Why its own table and not the lifecycle row.** Lifecycle transitions are compare-and-swap operations on
  `status` with their own history (`DocumentLifecycleRepository.ts:128-199`). Mixing work edits into that row
  would bump the lifecycle `version` or contend with its CAS. A separate row keeps both simple. Ownership is
  *read* from lifecycle and only stored here once someone reassigns it.
- **Why not the gateway metadata store.** The gateway `DocumentMetadataService` (RM
  `src/server/DocumentMetadataService.ts`) is a list cache with an open `[extra]` bag and no CAS. A pipeline
  must be able to read the acceptance criteria, and PA has no server Y.Doc, so the typed data belongs in PA.
- **Routes** (new `PA src/routes/documentWork.ts`, mounted under `/api/documents/:documentId/work`, behind the
  document grant middleware):
  - `GET` returns the row, **backfilled on read** when absent: `ownerId` from lifecycle, `status` from lifecycle
    (`in_review`/`changes_requested` → `in_review`, `approved` → `done`, anything else → absent),
    `revision: 0`, `tracked: false`. Nothing is written on read.
  - `PATCH {expectedRevision, set?: {...scalars}, criteria?: Op[], links?: Op[]}` does a read-modify-write with
    `ConditionExpression revision = :seen` (or `attribute_not_exists` at revision 0), retried up to 3 times. It
    returns **409 only when a field this PATCH changes has a `fieldRevisions` entry newer than `expectedRevision`**,
    so two people editing different fields never conflict. Criteria and link operations
    (`add{id,text}`, `check{id,done}`, `edit`, `remove`, `move`) are keyed by client-made ids, so a retried op
    is a no-op. A PATCH needs grant `edit`/`manage` (the same check as write-policy).
  - `GET /api/document-work?scope=<parentId|type:<type>>` returns the list rows for the Work column: one Query
    on GSI `scope-index` (`scopeId`, `rank`) plus a BatchGet of lifecycle rows for the backfill, with
    `activeRun` (§2.2) and the header rollup `{pointsDone, pointsTotal, spentUsd?, decisions, agents}`.
    `scopeId` is written from the gateway parent at first PATCH. A move in the explorer calls
    `PATCH …/work {set:{scopeId}}`. That call rides the existing optimistic move (`DocumentExplorer.tsx`
    header comment) and is not a new UI.
  - Link chips are resolved at read time: BatchGet the linked documents' work and lifecycle rows. The status is
    never copied into the link.
- **Events.** After each applied write, `publishSignal('doc-work:<documentId>', 'doc:work_updated',
  {documentId, revision, fields})` and `publishSignal('doc-work-scope:<scopeId>', 'doc:work_updated', {documentId,
  revision, status, rank})`, the same path as `doc:comment_*` (`documentComments.ts:146`: event-catalog envelope,
  target nodes from `websocket:channel:<id>:nodes`, cross-node). Payloads carry ids and enums only, never
  text, because gateway channels have no per-document authorization. Clients re-read over REST, which checks
  the grant. A durable `document.work.updated` also goes to the outbox → MQ, so the work graph can later
  project a `task` node (`WorkNodeKind` already has `task`, `WorkGraphRepository.ts:27`). **The projection
  itself is deferred** (the deck agent owns `work-graph/**`).
- **Two PA replicas.** No leader and no cache: every write is a conditional put, and reads are strongly
  consistent. Signals go through Redis, so either replica's write reaches every gateway node. A lost signal
  costs one stale row until the next event or a focus refetch (the hook refetches on reconnect epoch, as
  `usePipelineCatalog` does).

### 2.2 Run drafts — table `document-run-drafts` (PK `documentId`, SK `draftId`; GSI `runId-index`)

```ts
interface RunDraft {
  documentId: string; draftId: string;          // draftId = the client requestId (≤ 64, [A-Za-z0-9_-])
  organizationId: string; createdBy: string;
  pipelineId: string;                           // chosen workflow, or the one /generate created
  instruction: string;                          // ≤ 4000
  model?: 'haiku' | 'sonnet' | 'opus';
  contextBudgetTokens?: number;
  hints?: string[]; sources?: Array<{ kind: 'document'|'transcript'|'recording'; id: string }>;
  status: 'draft' | 'dispatching' | 'dispatched' | 'cancelled';
  runId?: string; dispatchedAt?: string; dispatchedBy?: string;
  revision: number; updatedAt: string;
}
```

- `PUT /api/documents/:id/run-drafts/:draftId` is an **idempotent upsert** keyed by `draftId`: the same body
  replays, and a changed body needs `expectedRevision` (409 otherwise). It is refused once `status !==
  'draft'`. Prepare run and Save draft both use it. With `pipelineId: null` and `generate: true` it first calls
  the existing planner (`generateDraftDefinition`, the `/generate` path at `pipelineDefinitions.ts:260`) with
  `mode:'draft'` and `requestId = draftId`, so the generated pipeline is idempotent under the same key (the
  NFR #97 claim).
- `POST …/run-drafts/:draftId/dispatch`:
  1. CAS `status = 'draft'` → `'dispatching'`.
  2. Trigger through the same code as `POST /api/pipelines/:pipelineId/runs` with `Idempotency-Key:
     run-draft:<draftId>` (scope `pipeline-trigger`, `pipelineTriggers.ts:215`) and `triggerPayload
     {documentId, instruction, requestedBy, requestId: draftId, model?, contextBudgetTokens?}`.
  3. CAS `'dispatching'` → `'dispatched'` with the `runId`.

  **Two replicas or a crash between steps 2 and 3:** any replica's retry finds `dispatching`, re-runs step 2
  (the idempotency claim replays the first `runId` or answers 409 in progress) and finishes step 3. A draft
  stuck in `dispatching` for more than 60 s reads as "Dispatch not confirmed — Retry" on GET (backfill on read,
  no sweeper). **Verify the NFR #97 claim's lease on a dead holder before relying on this. If a dead holder
  keeps the claim forever, the retry must wait for its TTL.**
- `activeRun` for list rows: the latest `dispatched` draft per document joined to its pipeline's rollup
  `recent` entry for `runId` (`run-rollup.ts:57`, one BatchGet on `pipeline-run-rollups`). Live updates reach
  the client from `pipeline:all` run frames, which `usePipelineCatalog` already consumes. No new fan-out.
- Signals: `doc-work:<documentId>` gets `doc:run_draft_updated {documentId, draftId, status, revision,
  runId?}`.
- The "Agents 2" count is the number of dispatched and draft run drafts in scope. It comes from the same list
  read.

### 2.3 Estimates — `GET /api/pipelines/:pipelineId/estimate?model=`

A read-only endpoint in a new `PA src/routes/pipelineEstimate.ts`. It reads the rollup row, takes its
`completed` `recent` runs (≤ 5), BatchGets those run rows, and computes, per run, `costOfRun`
(`agentLoops.ts:231`), repriced with `computeCost(model, tokensIn, tokensOut)` when `model` is given, and
`completedAt − startedAt`. It answers:

```ts
{ pipelineId, basis: { runs: number, model?: string, repriced: boolean },
  costUsd: { low, high } | null, durationMs: { low, high } | null,
  confidence: 'none' | 'low' | 'medium' }
```

`null` when there are no runs. The UI then says **"No prior runs"** and shows no number. There are no writes,
so two replicas are trivially safe. It costs ≤ 6 reads and is cached per client by the RM hook until a
`pipeline.run.completed` frame for that pipeline arrives.

It does **not** touch `run-rollup.ts`, `runPersistence.ts` or the rollup subscriber. The rollup's `recent`
already has the run ids and times, and costs stay on the run rows. The header's "$ spent" uses the same
per-run function over `activeRun`/dispatched `runId`s.

### 2.4 Event declarations (EC)

Declare `doc:work_updated` and `doc:run_draft_updated` on the `doc-work:*` and `doc-work-scope:*` channels,
and `document.work.updated` as a durable event, in event-catalog. Until PA's EC pin moves, `publishSignal`
warns on undeclared events and continues (`lib/event-catalog.ts:738-756`), so this does not block. **The
gateway must allow client subscription to `doc-work:*` and `doc-work-scope:*`.** Check how `doc-comments:*`
is allowed and mirror it (a small gateway change in RE `src/`, listed in WS-C).

---

## 3. Workstreams

Seven workstreams. WS-A and WS-B start at once. WS-C starts once §2's field names are fixed (they are, in this
document). Each file has exactly one owner.

### WS-A — Library foundation (UI) · no dependencies

**Goal:** every primitive the three columns need exists in UI with tests, a story and a published SHA.

**First step:** `git pull` (the checkout is 12 behind `origin/main`).

**Add or extend, reusing what fits:**

- `src/components/shared/GroupedList.tsx` (additive only):
  - `GroupedListRow.leading?: ReactNode`, rendered as a sibling of the row `<button>` inside the `<li>`, so a
    checkbox is not nested in a button.
  - `GroupedListRow.meta?: ReactNode`, a subline slot for the avatar and "5 pts · name".
  - `GroupedListProps.onReorder?(rowId, toGroupId, index)`, which draws a drag handle and supports keyboard
    reorder (Alt+↑/↓, and Alt+←/→ to move across groups).
  - Default behavior is unchanged when these are absent.
  - Do **not** fork a second list.
- `src/components/work/WorkListView.tsx` (new): the column chrome from `PipelinesListView` (title and count,
  `+`, collapse, `SearchInput`, sort `Select`, `FilterPopover` with an active count) around `GroupedList`.
  Group by status, with empty-group labels.
  - If the header chrome can be lifted out of `PipelinesListView` without changing its output, extract a
    shared `ListColumnHeader`. Otherwise compose the same primitives.
  - Do not edit `PipelinesListView` while the presence agent is active.
- `src/components/layout/ExplorerLayout.tsx`: a `header?: ReactNode` slot spanning rail, pane and aside, and
  `railWidth: 'lg'` (~368 px).
- `src/components/work/ScopeHeader.tsx` (new): `Breadcrumbs`, title, `StatusPill`, a `MetaLine` of stats
  (each stat optional, with no placeholder text), labelled `PresenceAvatars` groups (`[{label:'Owner', people}]`),
  an optional link, a `⋯` `DropdownMenu`, and `Tabs` with counts.
- `src/components/doc-editor/EditorShell.tsx`: `subtitle?` and `metaBar?` slots (below the title and above
  the tabs).
- `src/components/work/WorkItemMetaBar.tsx` (new):
  - The fields: status (`Select` + `StatusDot`), points (a small numeric stepper; add `NumberInput` to
    `forms/` if none exists), owner (`Avatar` + a name picker taking `onSearchPeople`), and priority (`Select` +
    toned `Chip`).
  - Each field can be `readOnly` with a reason and has a `pending` state. The empty states are "No status",
    "— pts", "Unassigned" and "No priority".
- Section primitives (new, `src/components/work/`), each built on `DetailSection`:
  - `OutcomeSection`: editable text.
  - `ChecklistSection`: `Checkbox` rows, add, edit, remove, move, and per-item pending.
  - `LinkedItemsSection`: kind mark, link title and `StatusPill`, plus an "Add link" picker that takes
    `onSearchDocuments`.
  - `CommentList`: compact, read-only; avatar, name, optional role, relative time and text; "View all".
- `src/components/work/RunDraftPanel.tsx` (new):
  - **Structure:** a header with a state label and collapse; a target card; label/value rows (`Select`s); an
    **`EstimateRow`** that takes `{kind:'range', low, high, format} | {kind:'none', reason}` and a
    confidence note; a token-budget input with a derived-dollars line; a `Disclosure` for Advanced; the
    **`AccessNotice`** (tone, title, body, optional action); and footer buttons with disabled reasons plus a
    footnote.
  - **After dispatch:** the panel shows a live slot that takes an `AgentTaskCard`.
  - **Rule:** `RunDraftPanel` has **no free-text money prop**. Estimates must come in typed, so a hard-coded
    "$0.03" cannot be passed as a string.
- `RichChatComposer`: check that a `command` with an argument renders as the `/workflow ⟡ name` chip in the
  menu-mode card. If it does not, add that rendering (a 2.378+ card change; no API change).
- `src/components/shared/SearchTrigger.tsx` (new, only if missing): the `⌘K Search` button that opens
  `CommandPalette`.

**Acceptance:**
- Unit tests and stories for each new or changed component, including keyboard reorder and a checkbox that
  does not open the row.
- The existing `GroupedList` and `PipelinesListView` tests pass unchanged.
- `npm run build` with `dist/` committed. The version is bumped and noted in the CHANGELOG.
- Light and dark stories at 1640 px width.

**Owned files:** the UI files above (`src/components/work/**` new; additive edits to `GroupedList.tsx`,
`ExplorerLayout.tsx`, `EditorShell.tsx`, `forms/NumberInput.tsx`, `shared/SearchTrigger.tsx`, and the
`index.ts` exports).

**Conflicts:**
- The presence-on-pipelines agent may be in `GroupedList`, `PresenceAvatars` or `pipelines/list/**`. Keep
  the `GroupedList` edit additive, rebase before the release, and touch nothing in `pipelines/**`.
- The docked-composer work (2.376–2.378) is done; check `RichChatComposer` for uncommitted work before
  editing it.

### WS-B — Platform data model (PA + EC) · no dependencies

**Goal:** §2.1–§2.4 exist, tested for two replicas, and verified live.

**Files:**
- New `src/repositories/DocumentWorkRepository.ts`, `src/repositories/RunDraftRepository.ts` (create-if-missing
  tables, as `PipelineRunRollupRepository` does).
- New `src/routes/documentWork.ts`, `src/routes/runDrafts.ts`, `src/routes/pipelineEstimate.ts` and
  `src/documents/workBackfill.ts` (pure).
- Mounts in `src/routes/index.ts`.
- Tests beside each.
- EC: event declarations (§2.4), in their own commit.

**Acceptance:**
- **Jest:**
  - Two repositories over one fake table: concurrent PATCHes on different fields both land, while the same
    field gives 409.
  - Criteria op replay is a no-op.
  - Dispatch from replica A crashes after the trigger; the retry on B yields one run and one `runId`.
  - Backfill on read writes nothing.
  - Estimates:
    - No runs gives `null` and `none`.
    - Three runs give a range with `low` confidence.
    - Repricing uses `computeCost`.
- **Live curl (Tilt, as dev-connor):**
  - PATCH status and criteria.
  - PUT draft ×2 returns the same revision.
  - Dispatch ×2 returns one `runId`.
  - A signal frame is seen on a raw gateway socket.

**Must not touch:** `src/pipeline/runPersistence.ts`, `src/work-graph/**` (deck agent, uncommitted edits
right now), `run-rollup*.ts`, `routes/agentLoops.ts` (import `costOfRun` only).

**Conflicts:** none, if the rules above hold. Avoid saving `platform-api/src` while another agent has a live
run in flight: `live_update` restarts the pod (see the memory note on the Tilt forward wedge).

### WS-C — Shared types and hooks (RM, plus a gateway channel allow in RE `src/`) · starts with WS-B

**Goal:** the host reads everything through hooks.

**Files:** RM `src/client/documents/{work.ts, useDocumentWork.ts, useWorkList.ts, useRunDraft.ts,
useRunEstimate.ts, index.ts}`, with exports from `src/client/index.ts`.
- **Pure REST helpers** (usable from scripts): `fetchDocumentWork`, `patchDocumentWork`, `fetchWorkList`,
  `putRunDraft`, `dispatchRunDraft` and `fetchRunEstimate`.
- **Hooks:**
  - `useDocumentWork(documentId)`:
    - Returns `{work, tracked, update(ops), pending, conflict}`.
    - Updates are optimistic, with rollback when a 409 comes back.
    - It re-reads on `doc:work_updated` and on reconnect epoch.
  - `useWorkList(scope)` returns rows, the header rollup and live `activeRun` status (from `pipeline:all`,
    sharing the catalog hook's subscription refcount).
  - `useRunDraft(documentId)` returns `{draft, save, dispatch, stop}`, with the `requestId`/`draftId` minted
    once per draft and kept across a resend.
  - `useRunEstimate(pipelineId, model)`.
- The transport seam is the same `{send, onMessage}` that `usePipelineCatalog` uses.
- Gateway (RE `src/`): allow `doc-work:*` and `doc-work-scope:*` subscriptions, the way `doc-comments:*` is
  allowed.

**Acceptance:** jest for each hook (optimistic apply and rollback, 409, reconnect refetch, frame-driven
re-read, estimate `none`). Tag a release with `dist/` committed. Record the SHA.

**Dependencies:** WS-B's route shapes (fixed in §2). Live verification waits for WS-B to deploy.

**Conflicts:** none in RM. In the gateway, the presence agent is active; the channel allow-list is one small
edit, so rebase first.

### WS-D — Host: nav, scope header and Work column (RE) · depends on WS-A release and WS-C release

**Goal:** panes 1 and 2 and the scope header match the mockup, with real data.

**Files:**
- `components/AppLayout.tsx` (the documents-surface `NavRail` in the sidebar, the `SearchTrigger` and
  `CommandPalette` in the header). Only those regions.
- `components/sidebarPreference.ts`.
- `components/doc-editor/explorer/DocumentExplorer.tsx`:
  - Group by Folders | Status.
  - `ExplorerLayout.header` = `ScopeHeader`.
  - The rail becomes `WorkListView` when grouped by status.
  - Mount the `RunDraftPanel` panel exported by WS-F (a one-line insert into `panels`).
- New `components/doc-editor/explorer/{WorkListColumn.tsx, ScopeHeaderBinding.tsx, workListModel.ts}`.

**Acceptance:**
- Grouping and counts match `GET /api/document-work` for a seeded scope.
- A checkbox tick moves the row to Done in a second tab within about 1 s.
- Drag within a group persists after reload.
- Untracked documents sit under "Not planned".
- Nothing on the header renders without data.
- The Folders mode is unchanged: the existing explorer tests pass.
- `npm run typecheck` is clean. Never use `tsc --noEmit`.

**Pin:** follow the four-step UI pin rule in `CLAUDE.md` (commit `dist/`, re-pin and re-grep, `shasum`
the bytes, restart the dev server).

**Conflicts:** the presence agent may edit `AppLayout.tsx` or `PipelinesPage.tsx`. WS-D edits only the
sidebar and header regions of `AppLayout`, so check `git status` before starting.

### WS-E — Host: detail column and composer (RE) · depends on WS-A and WS-C

**Goal:** pane 3. The Brief tab, the meta bar, the sections and the composer's `/workflow` and Prepare run.

**Files:**
- `components/doc-editor/editorShellBinding.ts` (tabs: `brief`, kind-labelled `editor`, `comments` →
  Discussion, `history` → Activity; add `'brief'` to the tab parser).
- `components/doc-editor/DocumentEditorPage.tsx`: `renderShell` only (`:2408-2476`), which passes
  `subtitle`, `metaBar` and the Brief tab content, and mounts the footer composer on Brief as well as on
  canvas.
- New `components/doc-editor/brief/{BriefTab.tsx, useBriefSections.ts}`.
- `components/doc-editor/DocumentComposerDock.tsx`: `/workflow` command, `Workflow ▾` extra, reference
  "This work item", `submitLabel` "Prepare run" on Brief, and send → `useRunDraft.save` → open the Run draft
  panel through `DocumentAsideContext.open`.
- New `chat/commands/workflowCommand.ts`.
- Tests.

**Acceptance:**
- The meta bar edits persist and show in a second tab.
- Criteria toggles survive reload.
- Link chips show the linked document's real status.
- Planning notes equal the newest unresolved threads.
- Prepare run makes exactly **one** `PUT` and **zero** trigger calls (a network assertion).
- `/workflow` lists only catalog entries.
- The deck editor (`PresentationComposerDock`) is untouched.

**Conflicts:** `DocumentEditorPage.tsx` is large and shared; confine the edit to `renderShell`. The
documents-editor handoff work is closed (REVIEW.md "WS4 as built"), but check `git log -3` on these files first.

### WS-F — Host: Run draft pane (RE) · depends on WS-A, WS-B (live) and WS-C

**Goal:** pane 4, from "No draft" through a live run, with Stop.

**Files:**
- New `components/doc-editor/explorer/RunDraftPane.tsx` (exports `runDraftPanel(documentId)` returning a
  `ContextColumnPanel`).
- `explorer/workbenchEntries.tsx` (a "Run draft" entry badged while the draft is unsent or the run is live).
- `explorer/workbenchPreference.ts` (open by default beside a tracked item at ≥ 1440 px wide? **only if the
  user agrees**; the current rule is folded, `workbenchPreference.ts:8-15`).
- `explorer/DocumentWorkbench.tsx` (the task card defers to the run pane when a draft run is live, so there is
  one task card, not two).

**Acceptance:**
- The estimate reads "No prior runs" for a fresh pipeline and shows a range after three seeded runs.
- The access notice appears for a viewer-only grant (`?as=frank` on connor's document) and Dispatch is
  disabled with its reason.
- Dispatch ×2 (double-click) makes one run.
- Stop cancels through the forwarded route while the run is held on the other replica.
- A reload mid-run restores the live state from the draft row.

### WS-G — Visual verification and seed (RE) · depends on D, E and F

**Goal:** proof against the mockup.

**Files:**
- New `scripts/seed-work-scope.mjs`: a scope document with 11 child documents across statuses, points,
  owners, criteria, links, two dispatched drafts and three completed runs of one pipeline, through the
  public routes only (idempotent by fixed ids).
- `scripts/dev/visual-audit.mjs`: add a `documents-detail` surface. **Wait until the in-flight uncommitted edit
  to this file and `.claude/commands/visual-audit.md` is committed by its owner.**

**Acceptance:**
- Playwright at 1640×960, light and dark, beside the mockup.
- Measured checks:
  - No horizontal scroll.
  - Column widths are about 210, 370, 670 and 390 px.
  - The composer is pinned at the column bottom.
  - Zero console errors.
- LOOK at the contact sheet, and write findings into §5 of this file.

---

## 4. Risks, and what must not be faked

1. **"$95 project allocation", SMEs, the repo link, "Sprint access", "Link profile" and the "SME" role.** No
   backend. They are **left out** rather than shown with placeholder values. If the user wants any of them,
   each needs its own model: an allocation on the scope row, roles on sharing grants, a repo link field. List
   them to the user as follow-ups.
2. **Cost and duration estimates.** Only from the pipeline's own completed runs, repriced by the pricing
   table. The pricing table is flagged in PA itself as unverified list prices (`llm-pricing.ts:35-38`), so the
   UI says "estimate". Never extrapolate from other pipelines, and never show a range with n = 0.
3. **Run budget in dollars.** Nothing enforces a dollar cap. Offer the enforced **token** budget with a
   derived dollar line. A dollar cap is a follow-up PA feature (stop when `estimatedCostUsd ≥ cap`, which
   lives in `runPersistence.ts`, deck agent's file today).
4. **"Agent running" in the list** only covers runs dispatched from run drafts. Composer deck revisions
   (`deck-revise-run`) and `/doc` agent edits do not record a document↔run link in `document-run-drafts`.
   Either write that link from those routes later, or leave the row honest. Never infer "running" from
   presence or a timer.
5. **Status versus lifecycle.** The work status and the lifecycle status are separate after the first write.
   The lifecycle mapping is used for the backfill only. The header shows the work status, and the editor keeps
   the lifecycle pill. If the user wants one status, "In review" must drive the lifecycle transition, which is
   a follow-up (it touches the document-review flow).
6. **Channel authorization.** `doc-work:*` frames carry ids and enums only. Anything textual comes from REST
   behind the document grant.
7. **The access notice** is derived from the write-policy and the grant. The trigger route's own 403 is still
   the ground truth, and a 403 on dispatch is shown verbatim.
8. **Idempotency lease (NFR #97).** If a dead holder keeps the dispatch claim until its TTL, a retry after a
   crash waits that long. Measure it in WS-B and put the number in the Retry copy.
9. **Global nav change.** A grouped `NavRail` on the documents surface diverges from the top `NavTabs` used
   elsewhere. It is scoped by `SidebarSurface`. Ask before extending it app-wide.
10. **Work-graph projection** of work items (task nodes and edges) is deferred to after the deck agent
    releases `work-graph/**`. The durable `document.work.updated` event is emitted now, so the projection can
    replay it.
11. **Scale.** `GET /api/document-work?scope=` is one Query plus BatchGets (≤ 100 per chunk). For a scope with
    more than about 200 children, paginate by `rank` and cap the header rollup to a counter row. That is a
    follow-up.

## 5. Findings (WS-G fills this in)

See "WS-G as built" at the end of this file and the mismatch list in [`README.md`](README.md).

## Addendum 2026-09-23 — the Folders view (second mockup)

A second mockup defines the Folders side of the Folders/Status switch and the editor chrome both views share:
`docs/design/documents-folders/REQUIREMENTS.md` (R1–R7). Ownership changes for the host streams:
- **WS-D** also owns R2 (explorer: Documents count header, "⋯" menu, Recent, Shared with me, real nested folders
  with counts and relative times, drag-to-folder) on top of the folder data model (R1, built by a separate stream
  into the document-meta store + `useDocumentFolders()` in realtime-modules), and R7's "In call" top-bar state.
- **WS-E** also owns R3 (editor header: status pill, inline folder path, save state, Share/info/⋯, tabs), R4
  (toolbar one row), R5 (tables, checklists, "Sources:" references in the page renderer) and R6 (composer:
  context chip, inline `/workflow <pipeline>` chip, "Workflow ▾", "Send →" starting the pipeline for this document).
- **WS-G** adds a "documents-folders" visual-audit surface and runs both mockups.

## WS-C as built (2026-09-23)

**realtime-modules 0.90.0** — `fde69fd5e2f001683e291fd5d49ed26f250162ce` (tag `realtime-modules-v0.90.0`, `dist/`
committed). New subpath `./client/documents`, also re-exported from `./client`. No host is re-pinned yet.

- **Types** use §2's names exactly: `DocumentWork`, `WorkCriterion`, `WorkLink`, `RunDraft`, `RunEstimate`, plus
  `WorkListRow` (work row + `lifecycleStatus` + `activeRun`), `WorkRollup` `{pointsDone, pointsTotal, spentUsd?,
  decisions, agents}`, `WorkCriterionOp` (`add|check|edit|remove|move`) and `WorkLinkOp` (`add|edit|remove`).
  `WorkScalarSet` also takes `scopeId`, and `null` clears a field.
- **REST helpers:** `fetchDocumentWork`, `patchDocumentWork`, `fetchWorkList`, `fetchRunDrafts`, `fetchRunDraft`,
  `putRunDraft`, `dispatchRunDraft`, `cancelDraftRun` (`POST /api/pipelines/:runId/cancel`) and `fetchRunEstimate`.
- **Hooks.** Each takes `{apiBaseUrl, idToken, transport?, sessionEpoch?, enabled?, documentGrant?}`:
  - `useDocumentWork(documentId)` returns `{work, tracked, update, pending, conflict, clearConflict, loading,
    error, refresh}`. Edits queue on the last confirmed revision. A failure rolls back, and a 409 also re-reads.
  - `useWorkList(scope)` returns `{rows, rollup, groups({includeEmpty}), …}`. Group labels are Next up, In
    progress, In review, Done and Not planned.
  - `useRunDraft(documentId)` returns `{draft, phase, draftId, save, dispatch, stop, busy, conflict, …}`.
  - `useRunEstimate(pipelineId, model)` returns `{estimate, noPriorRuns, …}`.
- **Live updates.** A `doc-work:*` signal makes a hook re-read only the record it names. A scope signal moves
  the row's status and rank straight away, then re-reads that record. `activeRun` and the estimate cache follow
  `pipeline:all`, which `usePipelineCatalog` now shares through the refcounted `acquireChannelSubscription`. Each
  new reconnect epoch triggers one re-read. Nothing polls.
- **Gateway** `2e9c82c2`. The new `doc-work` service (`src/realtime-fanout/doc-work-service.ts`) accepts
  `{service:'doc-work', action:'subscribe'|'unsubscribe', documentId | scopeId, documentGrant?}`:
  - A document or parent scope needs `read` on `doc:<id>` through `authorizeDocumentOperation`, or through the
    per-document grant the frame carries. That is the rule the CRDT channels use.
  - A `type:<type>` scope gets only the org gate (`enforceChannelPermission`).
  - The generic `subscribe` service now refuses `doc-work:*` and `doc-work-scope:*`.
  - Fan-out uses `subscribeToChannel`. Checked live: an ack on :18080, and the raw path is refused.

**For WS-B to confirm or rename.** Nothing had landed in PA when this shipped, so these are assumptions:
- `GET /api/documents/:id/run-drafts` → `{drafts: RunDraft[]}` and `GET …/run-drafts/:draftId` → the draft.
  §2.2 does not list these routes. The hook needs them for reload and signal re-reads.
- A PATCH 409 body carries `fields: string[]`.
- The PATCH, PUT and dispatch responses are the row itself or wrapped (`{work}` / `{draft}`). Both are accepted.
- The list body is `{scope, rows, rollup}`. `items` is accepted in place of `rows`.
- `activeRun` is `{runId, pipelineId, draftId?, status}`.
- An estimate is `null` when the body is `null`, `basis.runs` is 0 or `confidence` is `'none'`.

**Open questions:**
- ~~A `type:` scope channel is not org-prefixed.~~ **Resolved (follow-up, gateway `7b71a8c4`, realtime-modules
  0.91.1 `1e9903dc`).** The client still sends `scopeId: 'type:<type>'`; the gateway subscribes
  `doc-work-scope:<orgId>:type:<type>` with the connection's verified `userContext.orgId`, never an org from the
  frame. An org-less connection gets `AUTHZ_CHANNEL_DENIED`. `useWorkList` matches the org-qualified name
  (`docWorkScopeChannelMatches`). Live: a dev-org socket that sent `orgId: 'other-org'` in the frame was acked on
  `doc-work-scope:dev-org:type:page`. A PATCH moving `audit-nfr36-1790143756` into `type:page` answered at
  1 390 ms, and `doc:work_updated` rev 5 reached that socket at 1 392 ms. An other-org socket got nothing.
- event-catalog does not declare `client.doc-work.*` yet (the inbound validator only warns).

## WS-B as built (2026-09-23)

**platform-api `376d2f1`** (one commit; no event-catalog repo change — PA declares its events in
`src/lib/event-catalog.ts`). Jest: 25 new (work 10, run drafts 9, estimate 6) plus 150 existing trigger /
idempotency / app / event-catalog cases, all passing. Both tables are created with their GSI when missing; no
GSI was added to a populated table.

**Work fields — table `document-work`** (PK `documentId`, GSI `scope-index` on `scopeId`, hash only; the list
sorts by `rank`, then `documentId`). The row is §2.1's `DocumentWork` plus `scopeId`, `createdAt` and `updatedBy`.
Criteria entries carry `rev` (the revision that last changed them), links carry `rev`, and `fieldRevisions` also
versions `scopeId`.

- `GET /api/documents/:id/work` → `{ work }`. `work` is the row plus `tracked` (false = no row) and
  `backfilled: ('status'|'ownerId')[]`. The backfill is per field: a field that has never been written shows
  lifecycle's value (`in_review`/`changes_requested` → `in_review`, `approved` → `done`). Nothing is written.
- `PATCH /api/documents/:id/work` `{ expectedRevision, set?, criteria?, links? }` →
  - `200 { work, applied, changed }` (`applied: false`, `changed: []` for a replay);
  - `409 { error: 'work_conflict', fields, work }` where `fields` names what moved on: `status`, `criteria:<id>`,
    `links:<id>`;
  - `409 { error: 'work_busy' }` after 3 lost CAS rounds; `400 { code: 'invalid_patch' }`; `403 { code:
    'forbidden', role }`; `404 { code: 'document-not-found' }`.
  - `set` scalars: `status | points | ownerId | priority | rank | outcome | scopeId`; `null` clears. `scopeId` is a
    parent document id without `:` or `type:<type>`.
  - Ops: criteria `add{id,text,rank?} | check{id,done} | edit{id,text} | move{id,rank} | remove{id}`; links
    `add{id,documentId,relation} | edit{id,relation} | remove{id}`.
- `GET /api/document-work?scope=<parentId|type:<type>>` → `{ scope, rows, rollup }`. Each row is the backfilled
  work plus `lifecycleStatus?` and `activeRun?: { runId, pipelineId, draftId, status, startedAt?, completedAt?,
  dispatchedAt? }`. The run is the document's latest `dispatched` draft, joined to its pipeline rollup's `recent`
  entry. The status is `pending` until the rollup has seen the run. A `dispatching` draft gives no `activeRun`,
  and the Run draft pane reads it from the draft. `rollup` is `{ pointsDone, pointsTotal, decisions, agents,
  spentUsd? }`:
  - `decisions` counts `decided-by` links.
  - `agents` counts drafts in `draft`/`dispatching`, plus active runs whose status is live.
  - `spentUsd` is `costOfRun` summed over dispatched runs, and absent when no run recorded a cost.
  - A `type:` scope lists only the caller's org.

**Run drafts — table `document-run-drafts`** (PK `documentId`, SK `draftId`, GSI `runId-index`). The row is
§2.2's `RunDraft` plus `dispatchStartedAt`, `dispatchError`, `createdAt` and `updatedBy`. A GET adds
`dispatchStale: true` once a draft has been `dispatching` for more than 60 s. Nothing is written.

- `GET …/run-drafts` → `{ drafts }` (newest first) · `GET …/run-drafts/:draftId` → `{ draft }`.
- `PUT …/run-drafts/:draftId` `{ pipelineId, instruction, model?, contextBudgetTokens?, hints?, sources?,
  expectedRevision? }` →
  - `201 { draft, replayed: false }`;
  - `200 { draft, replayed: true }` for the same body, in any status;
  - `409 draft_conflict` when a changed body is sent without the current `expectedRevision`;
  - `409 draft_not_editable` once the draft has left `draft`.
- `POST …/run-drafts/:draftId/dispatch` →
  - `200 { draft, runId, replayed }`;
  - `409 { error: 'dispatch_in_progress', retryAfterSeconds: 2, claimLeaseSeconds: 120 }` with `Retry-After: 2`;
  - `409 draft_cancelled`;
  - a trigger refusal (`400`/`502`/…, `{ error: 'trigger_failed', message }`) puts the draft back to `draft`
    with `dispatchError`.
  - The run is triggered through `triggerPipelineRun`, the exported body of `POST /api/pipelines/:id/runs`, under
    the Idempotency-Key claim `idem:pipeline-trigger:<dispatchedBy>:run-draft:<draftId>` (`runIdempotent`).
  - `triggerPayload` is `{ documentId, instruction, requestedBy, requestId: draftId, runDraftId, model?,
    contextBudgetTokens?, hints?, sources? }`. `requestedBy` is pinned to `dispatchedBy`, the verified caller who
    moved the draft to `dispatching`. A retry by another editor still runs as that person, so both hit the same
    claim.
- `POST …/run-drafts/:draftId/cancel` → `200 { draft }` (from `draft` only).
- **Not built: `pipelineId: null` + `generate: true`.** A PUT needs a `pipelineId` (400 otherwise). Composing it
  from `POST /api/pipelines/defs/generate { requestId: <draftId>, mode: 'draft' }` does not work for
  dispatch yet, for two reasons:
  - A generated definition is stored per user, and `triggerPipelineRun` resolves it as the dispatcher. An
    editor dispatching the owner's generated draft would not find it.
  - The run also needs the generator's own `triggerPayload`, which the draft does not keep.
  This needs its own change (see open items).

**Estimate** — `GET /api/pipelines/:id/estimate?model=` → `{ pipelineId, basis: { runs, costRuns, model?,
repriced }, costUsd, durationMs, confidence, reason? }`. `reason` is `'no-completed-runs'` or
`'no-cost-recorded'`. `confidence` is `none` for 0 runs, `low` for 1–3 and `medium` for 4–5. With a model, a run
that has per-model `tokenUsage` is repriced as all-tokens-at-that-model. A run that recorded only a total keeps its
own cost, and `repriced` is then false.

**Event contract.** Payloads carry ids and enums only.
- `doc:work_updated {documentId, revision, fields}` goes on `doc-work:<documentId>`.
- The scope channel gets the same event plus `status?`, `rank?` and `scopeId?`. When a row moves scope, the old
  and the new scope both get it.
  - A parent-id scope uses `doc-work-scope:<parentId>`.
  - **A type scope uses `doc-work-scope:<orgId>:type:<type>`.** A row with no org publishes no type-scope signal.
  - The gateway subscribes that name with the connection's org (`7b71a8c4`, follow-up; see WS-C as built).
- `doc:run_draft_updated {documentId, draftId, status, revision, runId?}` goes on `doc-work:<documentId>`.
- The durable `document.work.updated {documentId, organizationId?, revision, fields, updatedBy, status?,
  scopeId?}` goes through the outbox. Live, it reached the drainer about 0.5 s after the PATCH.

**Auth.** Writes (PATCH, PUT, dispatch, cancel) go through the `document:edit` policy: the `crdt-documents` row's
`createdBy` or `editors`, or the lifecycle owner when there is no row. A scoped grant that the document-policy
middleware already checked for `edit` is honoured. Reads need the document to exist and the org to match. This is
the same bar as comments; viewers read.

**Two replicas.**
- Every write is conditional and every read is strongly consistent. There is no cache and no leader.
- Jest runs two routers, each with its own repository, over one fake table, with one shared claim store:
  - Concurrent PATCHes on different fields both land.
  - The same field gives 409.
  - A concurrent double dispatch starts one run.
  - Replica A crashing after the trigger and before step 3 leads to one run: the retry on B, by another editor,
    replays `run-1`.

**Dispatch-claim measurement (risk 8).**
- Case 1: a dispatcher that dies holding the claim, i.e. inside the trigger. Every retry gets 409
  `dispatch_in_progress` until the claim's `pending` lease lapses. The lease is `PENDING_TTL_SECONDS = 120`, and
  the condition is `expiresAt < now` at second granularity. Measured live with the real `DynamoClaimStore`
  against DynamoDB Local, a second client retrying every second: it was taken over after **121.2 s (119
  refusals)**.
- Case 2: a dispatcher that dies after the trigger answered. The claim is already committed, so a retry replays
  the same runId at once.
- Case 3: a dispatcher that dies before claiming. A retry takes the claim at once.
- ~~**Residual risk.**~~ **Closed (follow-up, platform-api `e56064c`, distributed-core v0.46.2 `737b8824`).**
  Step 1 now records `pendingRunId` (chosen before the trigger) and `dispatchOwnerNodeId` on the conditional
  draft → dispatching write. The trigger starts the run under that id (`triggerPipelineRun`'s server-side
  `runId`, validated, never read from the HTTP body; DC `createResource` accepts `applicationData.runId`). A
  retry that meets the pending claim does one of three things:
  - It looks the run up by id through `runId-index`. If the run exists, it adopts it: `adopted: true`, and no
    second run.
  - If there is no run and the owner's incarnation has lost its liveness lease, it CASes the dispatch over to
    itself. Then it releases the dead holder's still-pending claim and triggers under the same id, straight away.
  - If the owner is alive, or its liveness cannot be read, it answers 409 as before. The 120 s lease still bounds
    the wait, and the takeover then adopts a run that has surfaced.
- **Measured after the fix** (live, draft on `audit-nfr36-1790143756` → `audit-rollup-probe`, DDB state of a
  dispatcher that died inside step 2, retried every second):
  - Dead owner with no run: taken over in **1 148 ms with 0 refusals** (before: 121.2 s, 119 refusals). It used the
    same runId, and exactly one run row exists.
  - Crash between starting the run and committing the claim: **adopted in 359 ms**, with 0 runs added.
  - Live-owner control: still 409 at 0 s and at 3 s.
  - A normal dispatch answers `runId === pendingRunId`.
- **Retry copy:** "Dispatch not confirmed — Retry" shows after 60 s. Before 120 s the retry may answer "still
  being dispatched, try again in about 2 minutes".

**Live (dev-connor, `dev-org`).** Platform process restarts: 17:28:05Z (the batch) and 17:31:15Z (the WS-C
alignment batch). No runs were in flight.
- Estimates:
  - `deck-revise` → `runs: 2, costUsd: null, reason: 'no-cost-recorded'`, `durationMs 4 322–205 932`. Its runs
    record no token usage.
  - `audit-rollup-probe` → `runs: 5, medium`.
  - `audit-wsb-new-pipeline` → `null`, `confidence: 'none'`, `reason: 'no-completed-runs'`.
- Work on `audit-nfr36-1790143756`:
  - The first PATCH (status, points, priority, rank, outcome, scope `audit-wsb-scope`, two criteria, a
    depends-on link) went to rev 1.
  - Check `audit-c1` → rev 2. The same PATCH again → `applied: false`, still rev 2.
  - A status edit from rev 0 → 409 `['status']`. An `ownerId` edit from rev 0 → 200, rev 3.
  - `points: 500` → 400.
- Run draft `audit-wsb-draft-1790184708` on `audit-rollup-probe`:
  - PUT ×2 → 201 then 200 `replayed`, both rev 1.
  - Two concurrent dispatches → one 200 (`fc95c675`) and one 409 `dispatch_in_progress`. A third dispatch →
    200 `replayed`, the same runId.
  - The pipeline shows exactly one run at 17:31:48.
  - The scope list shows `activeRun {runId: fc95c675…, status: 'completed'}`.
- Raw gateway socket (`ws://127.0.0.1:18080`, `service: 'doc-work'` subscribe for the document and
  `audit-wsb-scope`): the PATCH answered at 1 571 ms. `doc:work_updated` arrived on both channels at
  1 573–1 574 ms.

**Open items.**
1. ~~WS-C gateway: subscribe type scopes on the org-qualified channel.~~ Done: `7b71a8c4` and RM 0.91.1.
2. `generate: true` on PUT: store the generator's `triggerPayload` on the draft, and resolve the definition as
   its creator at dispatch.
3. ~~Close the few-ms duplicate-run window.~~ Done: PA `e56064c`. The runId is chosen first and looked up by
   `runId-index`, and a dead owner is taken over at once. No new GSI.
4. The work-graph `task` projection from `document.work.updated` stays deferred (deck agent owns `work-graph/**`).
5. Run drafts do not yet record composer `deck-revise-run` or `/doc` runs (risk 4).

## WS-F as built (2026-09-23)

**RE `280e6cb2`, `336a4632`** plus the label fix below. On ui-components 2.385.0 (`RunDraftPanel`) and
realtime-modules 0.91.2 (`useRunDraft`, `useRunEstimate`).

- **`explorer/RunDraftPane.tsx`.** It exports `RUN_DRAFT_PANEL_ID = 'run-draft'` and
  `useRunDraftPanel({documentId, idToken})`, which returns `ContextColumnPanel[]` (empty without a document).
  WS-D mounts it in `DocumentExplorer`'s `panels`, and the composer opens it with `aside.open('run-draft')`.
  The draft and the run status live in the hook, so the folded strip's badge is right while the pane is closed.
  - **Agent select:** the published catalog entries (`usePipelineCatalog`).
  - **Estimate:** `useRunEstimate`. `null` → "No prior runs". `costUsd: null` → "Cost not recorded". No duration
    → "Duration not recorded". The confidence note carries the run count. No number is made up.
  - **Budget:** tokens. The "≈ $x" line uses the platform table's input rate per million tokens for the
    pipeline's step model (`llm-pricing.ts`, which is unverified list prices).
  - **Advanced:** instruction, hints and sources.
  - **Access:** `GET /api/documents/:id/lifecycle/write-policy`. An approved document gets **Reopen** (the
    lifecycle's real transition). A finalized one gets no action. A view-only grant gets "Edit access required".
    The dispatch route's own refusal is shown verbatim.
  - **Save / Dispatch** go through `useRunDraft`. A double click makes one dispatch POST (checked live).
  - **After dispatch:** an `AgentTaskCard` in the `live` slot, driven by `usePipelineRunStatus`. It has Open
    run, and Stop through `POST /api/pipelines/:runId/cancel`. A stop is recognised from the rollup's
    `cancelled` status, because the run frames report a cancel as a failure.
- **`workbenchEntries.tsx` `runDraftEntry`.** The label is always "Run draft", because it is also the tab text.
  It shows badge 1 while a draft is unsent, dispatching or unconfirmed, or while its run is live.
  `workbenchEntries({runDraftLive})` drops the workbench's own task entry.
- **`DocumentWorkbench.tsx`.** It draws no task card while a draft run is live, so there is one card, not two.
- **`workbenchPreference.ts`.** Unchanged. Opening the pane by default at ≥ 1440 px was not approved (§3).
- **Tests.** 15 in `__tests__/runDraftPane.test.tsx`, covering no draft, saved, unsaved, dispatching, running
  plus Stop, stopped, refused (403 verbatim plus the access notice), approved → Reopen, conflict, the
  mappings, the badge and the panel hook. The explorer suite is 63/63 and the typecheck (`tsc -b`) is clean.

**Live (1640×960, light and dark).** The documents used were `audit-nfr-race-1790128431`,
`audit-nfr61-1790147230` and `audit-nfr4-1790136724`, with the `audit-rollup-probe` pipeline.
- The flow was save (one PUT, 201) → dispatch (one POST, 200, on a double click) → the running card (step
  "echo") → Stop (one cancel POST). After a reload, the pane read **Stopped**, with "Stopped before it finished".
- The probe runs in under 1 s, so on the second document the run finished before Stop could be pressed, and
  the pane read Completed after a reload.
- The `deck-revise` estimate reads "Cost not recorded", with a duration of 0.1 – 3.4 min and "Low confidence ·
  Based on 2 runs".
- There were zero console errors and no horizontal scroll. The pane is about 320 px wide; the mockup's 390 is
  the column width, which WS-D/G own.

**Found, not faked (open):**
1. **PA ignores `triggerPayload.model` and `contextBudgetTokens`.** Steps read `data.model` and
   `data.contextBudgetTokens` from their own config. So the Model select is disabled with its reason: "Set by
   this workflow's steps" or "This workflow picks its own model". The budget is disabled for workflows with no
   agent steps. For workflows that have agent steps, the draft stores the budget, but a run does not enforce it
   until PA threads the trigger values into the agent steps.
2. **No way to start a second draft from the pane once one is dispatched.** `useRunDraft.draftId` stays on the
   dispatched draft. RM needs `startNew()`, or `currentRunDraft` should stop preferring a finished dispatched
   draft.
3. **No access-request flow exists.** A view-only grant gets the notice with no action.
4. **Every catalog run so far is "Cost not recorded".** Costs will show once runs record `tokenUsage`.

**Follow-ups to #1 and #2 (2026-09-23).**
- **#1 closed: agent steps honour the trigger's model and budget** (platform-api `740d942`, `56ce600`).
  - **Model.** `triggerPayload.model` must be a model the pricing table prices: `haiku`, `sonnet`, `opus` or
    a priced model id (`isPricedModel`, `llm-pricing.ts`). The estimate endpoint now enforces the same list.
    Anything else is a 400: at `POST /api/pipelines/:id/runs`, and at a draft's dispatch
    (`invalid_run_overrides`, before the draft moves). The draft PUT still takes only `haiku|sonnet|opus`.
  - **Budget.** `triggerPayload.contextBudgetTokens` must be a positive integer. It is capped at
    `PIPELINE_MAX_CONTEXT_BUDGET_TOKENS` (default 2 000 000). In each agent step it becomes the lower of
    itself and the step's own budget, so it can lower a step's cap but never raise it. As before, the
    budget is enforced only by the devbox runtime.
  - **Where it lives.** The trigger stamps the validated values into the payload as `runOverrides` and
    throws away any `runOverrides` the caller sent. Steps read `runOverrides`, never the bare `model` key,
    because an agent step's output merges `model` into the context. With no override, every step runs on
    its own config, as before.
  - **What the run record shows.** The run row, the runs list and the run detail carry top-level
    `runOverrides`. Each agent step's summary carries `agent: {model, contextBudgetTokens, runtime}`, which
    is what the step actually ran with. The rollup's `recent[]` entries carry `model`.
  - **Tests.** 11 new Jest cases (`runOverrides.test.ts` 10, `runDrafts.test.ts` 1). They cover the override
    applied, an invalid model refused, the budget capped under the step and the platform maximum, no
    override meaning the step's config, and the row, list and rollup. The pipeline and routes suites
    passed: 2981 tests, plus one `eventBusCompact` timing flake that passed on its own.
  - **Live.** Draft `audit-override-1790187281` on `audit-nfr4-1790136724` used `audit-rollup-probe` with
    `opus` and a 60 000-token budget. It dispatched run `3ee70e74-d44c-4565-968b-5e8652804cf0`, which
    completed. After a platform restart, both the run detail (read from the row) and the list show
    `runOverrides: {model: 'opus', contextBudgetTokens: 60000}`. `model: 'gpt-9'` got a 400 at the trigger
    ("is not a priced model") and at the PUT, and no run was started. The probe has no agent step, so Jest
    is what shows the per-step effective settings.
  - **Pane follow-up (not done).** The Model select can be enabled for workflows with agent steps. The
    budget now applies to them too.
- **#2 closed in the library: `useRunDraft.startNew()` and `history`** (realtime-modules **0.93.0**,
  `4e2c3681c7fa99711c797c017ee60dbabdd129dd`, tag `realtime-modules-v0.93.0`). `startNew()` clears the
  shown draft (phase `none`) and mints a fresh requestId. The dispatched draft moves to `history`, where
  its signals keep it current. List re-reads never bring it back as the current draft. `startNew()` is
  refused while a dispatch is in flight. The host is **not** re-pinned yet; the documents host streams
  pick it up.

## WS-D as built (2026-09-23)

**Pin** `00081133`: ui-components 2.385.0 (`34165933`, `dist/index.js` sha1 `fa811bcd…`, `ui-components.css`
`66e66496…`, served CSS carries `uic-composer-single-row`) + realtime-modules 0.91.2 (`c706f1bb`: the 0.90.0
documents hooks — `useDocumentWork`, `useWorkList`, `useRunDraft`, `useRunEstimate` — and 0.91.2
`useDocumentFolders`). Later pins by other streams superseded it (2.385.2 in `999df5a0`).

**Code** `1c40bb78` + the footer follow-up. Files: `explorer/DocumentExplorer.tsx`, new
`explorer/{workListModel.ts, folderTreeModel.ts, WorkListColumn.tsx, ScopeHeaderBinding.tsx}`,
`AppLayout.tsx` (sidebar region only), `sidebarPreference.ts`.

- **Group by Folders · Types · Status.** A `SegmentedControl` in the rail header, remembered in
  `documents:rail:groupBy`. Folders is the default. Types is the old type tree, kept as a view (R1.4), so
  `documentTreeNodes` / `planMove` and their tests are unchanged.
- **Folders (R2).**
  - The header reads "Documents 49" (`railCount` = `useDocumentFolders().totalCount`), with `+` (new
    document), `⋯` and collapse. The `⋯` menu holds New folder…, Sort (Manual · Name · Recently updated), and
    All documents / Notices, which moved out of the shelf.
  - The search box says "Search all files…".
  - The shelf holds Recent, Shared with me and Inbox (with its count). Choosing Recent or Shared with me
    swaps the tree for a flat list; choosing it again goes back.
  - Rows are the real tree (`folderTreeNodes`):
    - Folders show the platform's `count`, which includes sub-folders.
    - Documents show `FileKindMark` and `formatCompactAge(updatedAt)` as `meta`.
    - Unfiled comes last. It is a tree group, not a folder record.
  - Dragging a document goes through `moveDocument` with `positionBetween` (`planFolderMove`). A drop is
    allowed only into a folder or Unfiled, or beside a document that is already filed.
  - The row menu's "Move to" lists every folder by path, plus Unfiled.
  - The folder menu has New folder inside…, Rename… and Delete. Delete appears only for an empty folder.
  - A failed move or folder write shows the service's `code`/`message` in a rail banner. A pending move
    draws the row translucent.
- **Recent and Shared with me.**
  - Recent is the viewer's own activity-bus events on a document, plus documents they created, newest
    first (`recentDocuments`).
  - Shared with me is documents owned by someone else **and** placed for this viewer by the folder
    service (`sharedWithMe`). The service applies the document policy's `read`; the gateway's
    `documentList` is not filtered per viewer. With the current policy that is every visible document
    someone else owns. Nothing counts it, because the mockup shows no count.
- **Status (PLAN §1.4).** `WorkListColumn` renders `WorkListView` (`chrome="embedded"`) over `useWorkList`.
  `railWidth: 'lg'` applies, and the Manage footer is hidden.
  - **Scope** (`workScopeFor`): the open document's parent, else its type. With nothing open, it is the
    remembered scope (`documents:work:scope`), else the newest usable type. A type with a space, such as
    "Meeting Notes", cannot be a platform scope (`/^type:[A-Za-z0-9_-]+$/`).
  - The platform lists only rows written with that `scopeId`. Every other document in the scope is added
    as an untracked row under **Not planned** (`mergeScopeRows`).
  - A row shows points and owner (Unassigned when there is none), a type chip (left off in a type scope),
    and "Agent running" or "Awaiting review" / "Changes requested" (from `activeRun`, then
    `lifecycleStatus`).
  - Sort options are Manual (rank), Priority, Updated and Title. Reorder is offered only under Manual.
  - A tick PATCHes `status: done` (unticking sets `next`). A drag writes `rank` (base-62 `rankBetween`),
    and `status` when the row changes group, or `null` for Not planned. Both carry `expectedRevision`,
    and add `scopeId` when the row had none. A refusal shows in the column's error banner and re-reads.
- **Scope header** (`ExplorerLayout.header`, Status view only). `ScopeHeaderBinding` draws:
  - breadcrumbs (type › ancestors) and the title (the scope document, or the type);
  - the scope document's own work status and owner, from `useDocumentWork`;
  - "x / y points delivered" and `spentUsd`, from the rollup, each only when real;
  - the scope document's row menu as `⋯`;
  - tabs Work · Decisions · Agents. Decisions and Agents filter the list, to rows with `decided-by`
    links and rows with a live run. Budget, the allocation, SMEs and the repo link are left out (§4 risk 1).
- **Left nav (§1.2).** On `/documents/*` the **expanded** sidebar is a grouped `NavRail` of real routes only
  (`documentsSurfaceNav`):
  - Work: Documents, Inbox, Pipelines, Runs;
  - Social: Chat, Calls, Contacts, Recordings;
  - Media: Media, Previews;
  - You: Profile.

  Folded, the surface keeps the 56 px icon strip (R7), and that is still the default. Social and Pipelines
  keep their sidebars.
- **R7 "In call".** This was already true: `CallToolbarControls` reads "In call" from `hangoutOpen`. Nothing
  changed.
- **Run draft panel.** `useRunDraftPanel` (WS-F) is mounted after the workbench in `panels`.

**Evidence.** Measured with Playwright (`?as=connor`); the numbers:
- **Screens.** 1640×960 and 1280×720, light and dark, Folders and Status views, list and an open document:
  16 shots, plus two with the expanded NavRail. None has horizontal overflow or a page scroll, and there were
  0 console errors.
- **Folders.** The tree matches the seed: Sprint planning 6 › Meetings 3 / Release assets 3, Auth migration 4,
  Audit Renderers 10, Research 2, Unfiled, and Documents 49 (later 50).
- **Status.** Verification rows went on four of connor's audit decks in `type:presentation`. The header read
  "2 / 18 points delivered", and the groups were Next up 2, In progress 1, Done 1, Not planned 33.
- **Live tick.** A tick in tab A took the row out of Next up in tab B after **262 ms**.
- **Reorder.** Alt+↓ on a focused row persisted across a reload. Afterwards the rows were restored to their
  seeded status and rank.
- **Tests.** `workListModel.test.ts` (10) and `folderTreeModel.test.ts` (8) are new. The existing explorer,
  workbench and sidebar suites pass (80 in the folder run). `npm run typecheck` is clean.

**Open items.**
1. **`⌘K Search` trigger.** ui-components has `CommandPalette` but no `SearchTrigger`, and WS-A did not ship
   one. The trigger belongs in the library first, then in the header.
2. **Work filter.** `WorkListView`'s `FilterPopover` (type, owner, priority) is not wired. Sort is wired.
3. **Folders cannot be dragged.** Folders move only through the service (`moveFolder`); the menu has no
   "Move folder to…" yet.
4. **Type-scope "Not planned" can be wrong.** It lists every document of the type without a row in this
   scope. A document tracked under a parent scope therefore also shows here as untracked. The fix is a
   platform read of "rows for these ids", or a `scope` filter on the document list.
5. **Owners show "Unassigned".** Most seeded documents have no lifecycle owner, so the backfill leaves
   `ownerId` empty. WS-G's `seed-work-scope.mjs` should set owners.
6. **`visual-audit.mjs` needs a new ready hook.** Its `documents-list` surface waits for
   `[data-testid="explorer-documents"]`, which is now only the Types tree. Folders renders
   `explorer-folders`, and Status renders `explorer-work-list`. That file had another stream's uncommitted
   edit, so WS-G should update the hook.

## WS-E as built (2026-09-23)

**Commits.** RE `74f25021` (host). ui-components **2.385.1** `d52eadf8` (`WorkspaceDocumentHeader`
`actionsLayout="menu"`, `DOCUMENT_MODE_LABELS`) and **2.385.3** `61d35281` (`DocumentLinkClick`). The frontend is
pinned to `61d35281`. The installed `dist/{index,doc-editor,diagram}.js` match the build byte for byte, and the dev
server was restarted and checked to serve the new chunk.

**Editor head (R3).**
- The title row is: kind mark, title, lifecycle pill, then the folder path inline. The path comes from
  `useDocumentFolders().pathOf(folderOf(id))` (`EditorShell.path`). Crumbs above the title show only for a document
  that is not in a folder.
- Under the title are the `subtitle` (the record's description) and the save state. While nothing is in flight the
  save state reads "Saved 5 hours ago": the persistence state if one is active, otherwise the last `updatedAt`
  (`brief/savedAgo.ts`).
- The right side is Share (icon and label), (i) and ⋯.
  - (i) toggles the workbench panel and sets `aria-pressed`. Checked live: true, then false.
  - ⋯ holds "Owned by …", the mode with its reason, My items and the review actions (the library's new `menu`
    layout). It also has **Track as work item**, which is the first PATCH `{status:'next', scopeId}`.
- Tabs:
  - Untracked documents: Editor · Comments n · Versions · History.
  - Tracked documents: **Brief** (the default, with no `?tab`) · Page · Discussion n · Versions · Activity.
  - A deck never gets Brief (`resolveEditorShellTab`).

**Work item.**
- `metaBar` = `WorkMetaBar`, the library `WorkItemMetaBar` over `useDocumentWork`, which the binding owns. It
  shows status, points, owner (searchable over the people directory) and priority.
- Non-editors see every field read-only, with the reason "Only the owner and editors can change this work item".
  This is the same owner-or-editor rule platform-api's `document:edit` uses.
- The Brief tab (`brief/BriefTab.tsx`) contains:
  - `OutcomeSection`.
  - `ChecklistSection` over the typed `criteria`: check, add, edit and remove ops, keyed by client ids.
  - `LinkedItemsSection`. Each chip is the linked document's **own** row read at request time: "Completed" from
    its work status, or "Approved" when platform-api backfilled `done` from an approved lifecycle. There is no chip
    when the linked document has no status.
  - `CommentList` of the newest unresolved top-level threads. Its "View all" opens Discussion.
- The composer is the footer on Brief as well as on Page.

**Composer (R6).**
- The `DocumentComposerDock` `workflows` prop turns on `/workflow <pipeline>`. The argument menu is
  `usePipelineCatalog` summaries: this file kind first, then agents, then documents, then the rest. Conversation
  work and archived pipelines are left out.
- "Workflow ▾" writes the same command line into the controlled draft, so the library's menu-mode chip names the
  pick.
- The context chip reads "This work item" on Brief and the title elsewhere, and can be removed. Removing it drops
  the document from the draft's `sources`.
- With a workflow in the draft, Send reads **Prepare run** and calls `useRunDraft.save`, then
  `aside.open('run-draft')`.
- Measured live on `audit-rollup-probe`: exactly **one** `PUT …/run-drafts/<id>` and **zero** POSTs, triggers or
  dispatches. WS-F's pane opened on "Draft saved · audit rollup probe".
- A typed id that is not in the catalog is refused with its reason, and so is a workflow with no instruction.

**Page content (R5).**
- Tables (header row, bordered cells), checklists and links were already rendered (`TableKit`, `TaskList`, the
  canvas CSS). Verified by pasting markdown into `audit-ws-e-work-item` (`f784dc26-…`).
- What was missing: a click on a "Sources:" reference opened a **new browser tab**, from the Link mark's
  `window.open`.
  - `DocumentLinkClick` (priority 1001, above Link) sends same-origin `/documents/…` links through the router
    (`binding.openPath`).
  - Measured: the URL changes in place, with 0 new tabs. Before the change there was 1.

**Toolbar (R4).** Unchanged `DocumentToolbar`, one row. At 1640 px it shows B, I, U, lists and link, with the rest
under ⋯. It is not the mockup's full set.

**Checked live.**
- Playwright ran at 1640×960 and 1280×720, light and dark, on the folders-mockup document (today's Release plan)
  and the tracked `audit-ws-e-work-item`.
- Every run had no horizontal or vertical page scroll, the composer pinned at the column bottom, and 0 console
  errors. One dark run logged a transient WebSocket reconnect.
- Tests:
  - `brief/__tests__/brief.test.tsx` (10) and `DocumentComposerDock.workflow.test.tsx` (6).
  - ui-components `DocumentHeaderMenuLayout` (4) and `documentLinkClick` (4).
  - The doc-editor and chat suites: 929/930 pass. The one failure, `ReviewModeIdentity` (render count 2 vs 1),
    fails the same way with the HEAD page.

**Data written for the shots.**
- Work rows on `f784dc26-6cff-4497-ae4e-7b2583f8157d` (`audit-ws-e-work-item`, created in the UI) and on
  `active-now-2026-09-22-release-plan`. The latter is a legacy sectioned document, so it has no composer; it was
  tracked by mistake and left.
- One run draft on the audit document (`audit-rollup-probe`, not dispatched).

**Open items.**
1. **WS-D:** a path segment goes to `/documents?folder=<id>`, and the explorer does not read `folder` yet. It
   should expand and select that folder.
2. The library pill says "draft" in lower case, where the mockups say "Draft". `lifecycleStatusLabel` is
   status-cased, and host and library tests pin the lower case.
3. Menu-mode `/workflow` shows the chip **and** keeps the command text on the first line of the draft. The mockup
   shows only the chip. Hiding the text would be a library change to `RichChatComposer`.
4. With no path, the lifecycle pill sits at the right of the title row (the title is `flex-1`). With a path it sits
   beside the title, as in the mockup.
5. The toolbar item set is narrower than the mockup's (item 4 above). That set belongs to `DocumentToolbar`.
6. Planning-note authors show the comment's stored `displayName`, which for older threads is an email.

## WS-G as built (2026-09-23)

**Commits.**
- RE `a602c669`: `?folder=` and the Model select.
- RE `94e56a58`: the pin to ui-components 2.385.4 and realtime-modules 0.93.0.
- RE `3538c9d1`: no subtitle on a plain file, Archive starts folded, the side strip carries only parts with
  content.
- RE `d1222ef9`: the seed and the audit surfaces.
- RE `45efea66`: the pin to 2.385.7, the dock strip, and owner names.
- RE `b3b72956`: the workflow chip.
- A final commit pins 2.385.8 and adds this doc.
- ui-components releases:
  - 2.385.4 `cf396b8d`: "Draft" in sentence case, the `/workflow` command text hidden behind its chip, the pill
    beside the title.
  - 2.385.7 `e5528e8d`: page typography on a 4 px grid with a muted byline under the opening H1, a measured
    toolbar, `toolbar="editor"` with `moreActions`, and the 32 px `FileKindMark size="xl"`.
  - 2.385.8 `06100e3c`: the mark and the title share one row that does not wrap.
- realtime-modules stays at 0.93.0 `4e2c3681` (`useRunDraft.startNew`).

**The WS-D and WS-E leftovers.**
- **`/documents?folder=<id>`** switches the rail to Folders, opens the folder and its parents
  (`folderChainNodeIds`), and selects it. Checked live: a start from Status landed on the Folders view with
  "Release assets" selected (`aria-selected=true`).
- **Model select.** It is enabled for workflows that have agent steps. "Set by the pipeline" sends no
  override; Haiku, Sonnet and Opus send `model`. The estimate is repriced at the chosen model. Without agent
  steps it stays disabled, with its reason. Covered by one new pane test.
- **Status pill and folder path.** The pill sits after the title with or without a path. The path links
  above land on the folder.
- **Composer.**
  - The page dock has the mockup's strip, with Send as the primary. Page actions are under ⋯.
  - "Workflow ▾" writes the command on its own line. The library hides that line and the caret returns to the
    instruction line, so only the chip shows. Send then reads "Prepare run".
- **`visual-audit.mjs`.**
  - `documents-list` is ready when any rail view is. `findDoc` pins the Types view for its lookup.
  - New `documents-folders` surface: today's Release plan.
  - New `documents-work` surface: the StatsD item in Status, with the Run draft pane open. `--work-doc`
    overrides the item.
  - Committed without another stream's uncommitted hunks in the same file.

**Seed.** `scripts/seed-work-scope.mjs`; see README "Seed". Live result:
- Scope `21f738b0-…` ("Observability Platform"): Next up 4, In progress 2, In review 1, Done 4. Rollup
  18 / 52 points, 2 decisions, 1 agent (the saved StatsD draft).
- The span-metrics draft was dispatched once as run `72a57b2c-…` to `audit-rollup-probe`, which completed.
- The folders: Meetings and Release assets show one current copy each, and 4 older copies are in
  Sprint planning › Archive.
- A second run changed nothing: 0 created, 0 PATCHes, 18 already filed.
- `seed-documents-folders.mjs` now leaves archived copies alone.

**Also fixed.** Work-list owners fell back to raw ids ("dev-carol") when the owner was offline. The list now
starts from `usePeopleDirectory`.

**Verification.**
- `visual-audit.mjs` ran at 1672×941, 1640×960 and 1280×720, in light and dark: 13 surfaces and 132 shots
  (run `final3`) with **0 FAIL**. That covers no horizontal overflow, no page scroll, the Connected pill,
  and 0 console errors.
- The documents surfaces were compared with both mockups shot by shot. What still differs is in README
  "Known gaps":
  - The second table row and "Sources:" sit about 45 px below the fold at 1672×941, because of the status
    bar and the table cell size.
  - The chip sits on a row above the instruction, not inline before it.
  - The list buttons have no dropdowns.
  - No seeded row stays "Agent running": the probe finishes in under a second.
- Tests: the frontend runs 3921 of 3922. The one failure is `ReviewModeIdentity`, which also fails on HEAD
  without these changes. The explorer suite is 69/69 and `npm run typecheck` is clean.

**Open.**
1. The status bar costs about 32 px on the page. Whether to fold word count and zoom into the toolbar is a
   decision for the user.
2. An inline chip placement in `RichChatComposer` (library).
3. Dropdown menus on the toolbar's list buttons (library).
4. A durable "Agent running" demo needs a pipeline that runs longer than the probe. The only pipeline this
   stream may run is the probe.
5. From earlier streams: `⌘K` trigger, the work filter, dragging folders, type-scope "Not planned", and
   `generate: true` drafts.

## WS-H (mockup match) — in progress (2026-09-23)

Goal: the Folders detail view matches the mockup
(`~/.codex/generated_images/01a0bcc7-…/exec-b10409b0-….png`, 1672×941) pixel-closely.

**Compare tool.** `node scripts/dev/mockup-compare.mjs --mockup <png> [--url …] [--viewport 1672x941]
[--theme light|dark] [--out <dir>] [--name <label>]` — a sibling script, not a mode of `visual-audit.mjs`.
It shoots the live page (default: today's seeded Release plan, explorer on Folders) and writes
`<name>-<theme>-<WxH>.png`, `…-compare.png` (mockup | live, side by side) and `…-overlay.png` (50 % blend
on top, pixel difference below). Output defaults to the mockup's folder; pass `--out` to keep it in a
scratchpad. Read the compare image — the script scores nothing.

**Lanes.** A = deltas 1, 2, 8 (left panel, tree, rails) + the compare tool + the final pass.
B = 3, 4, 5 (header, tabs, toolbar). C = 6 (page, zoom bar, table, fold). D = 7 (composer card).

**Progress.**
- A: compare tool committed.
- A (deltas 1, 2, 8) as built — ui-components 2.386.1 `72b09cb7` + 2.386.3 `26d7298b`:
  - Left panel: no Folders/Types/Status strip and no Inbox row. View (Folders/Types/Status) and Inbox are in
    the rail header ⋯ (ghost trigger). Order: Documents N · search (`SearchInput size="md"`, 36px) · Recent,
    Shared with me (`ConversationShelf size="md"`) · FOLDERS · tree · MANAGE. Rail 320px (`railWidth="ml"`).
  - Tree: `TreeView size="md"` (15px, 32px rows, 18px indent, selected = `bg-primary-bg` + brand bar +
    brand ink, row ⋯ laid over the time on hover); `FileKindMark variant="glyph"` (neutral page/folder,
    three-colour deck bars, brand diagram nodes); counts are `Chip size="md"` pills.
  - Rails: left strip is the library `CollapsedIconStrip` (menu in the header row via AppShell
    `sidebarFullHeight`, 52px, Documents active = tinted square + 3px bar). Right strip is 48px: chevron,
    chat, branch — a page's comments are on its Comments tab, so `workbenchEntries` gives a page no
    comments icon (ContextColumn `entries: []` = nothing on the strip); Run draft is always offered for an
    open file and sits after the conversation; its icon is the bare branch glyph.

### Lane B — header, tabs, toolbar (deltas 3–5)

*As built (ui-components 2.386.5 `5669c54b`, 2.386.7 `7c32ba0a`, 2.386.8 `52bcac5e`, 2.386.9 `13e613fe`).*
- **Header.** `EditorShell` draws the kind mark as a 40px outline glyph (`FileKindMark variant="outline"
  size="2xl"`, no tinted box) beside a column of title (20px bold) + save line (13px), so both share
  one left edge. The pill is `DocumentLifecyclePill variant="tag"` (soft rounded label, no dot); the
  folder path is 13px after a 1px divider. Share is a 40px bordered button with the people icon, (i)
  is `IconButton variant="outline" size="lg"`, and the header's ⋯ (menu layout) is a 40px bordered
  square. Measured at 1672×941: header 53→153 (mockup 51→151), title row y 67, save line y 95.
- **Tabs.** 15px, primary underline, 30px row; Comments carries the open-thread count. The seed
  (`seed-documents-folders.mjs`) now posts three document comments on today's Release plan once, so
  the badge reads 3 as in the mockup.
- **Toolbar.** `CanvasDocumentView toolbarStyle="card"` (set by `CanvasDocumentPane`) draws one white
  rounded card 8px under the tabs; it passes `DocumentToolbar extras="overflow"`: undo/redo ·
  Heading · Default · Size · B I U S code · link image · bullet ▾ numbered ▾ list-style ▾ checklist ·
  A ▾ · highlight · ⋯, 32px controls on a 34px pitch with drawn 18px glyphs. The carets open real
  menus (`CanvasListStyle`, registered by `TiptapEditor`: disc/circle/square, 1./a./A./i./I., and
  two multilevel presets). Alignment, spacing, indent, rule, table, clear formatting, the plain
  highlight toggle, the comments-margin switch and **Zoom** (lane C's `zoomControl`: Fit width +
  steps) live in ⋯. At 1280 the row folds (Style ▾, colour/image/extras into ⋯) and still fits.
- **Host.** The shell body around a canvas page has no 16px padding any more (the card and sheet
  keep their own gutters).
- **Left / decisions.** The seeded comments open the comment margin for a reader whose margin
  preference is the default (on); the mockup is a reader with it off (⋯ → Comments … hidden). At
  1280 the margin squeezes the sheet. Either the compare/audit reader sets
  `doc-editor:canvas:gutter-visible=0`, or document-level comments move to the Comments tab only
  (a product call — `useCanvasGutterItems` stacks them deliberately today). The ⋯ panel is a
  wrapped strip of icon groups, not a labelled menu.

### Lane C — page (delta 6)

**Zoom interface (for lane B's ⋯ overflow).** The page still owns zoom (remembered per reader, fit
width resolved against the rails). With `CanvasDocumentView showStatusBar={false}` (and `zoomMode`
`remembered`) it passes `DocumentToolbar` a new optional prop `zoomControl: DocumentZoomControl`
(exported from ui-components, defined in `DocumentStatusBar.tsx`):
`{ zoom: number; fitActive: boolean; steps: readonly number[]; onZoomChange(z): void; onFitWidth?(): void }`.
B renders it in the toolbar's ⋯ overflow as a Zoom group (Fit width when `onFitWidth` is set, then
`steps` as percentages, the active one checked). Lane C adds only the prop type to
`DocumentToolbarProps`; the rendering is B's. Absent prop → no zoom item.

**Word count.** `CanvasDocumentView onDocumentStats={({ wordCount, pageCount }) => …}` reports the
length for a host that shows it elsewhere (header ⋯ info / info panel — B's header, wiring optional).

**Page.** `pageMargin="narrow"` (0.75in, ruler follows) on the documents page; h1 40/48px; table
cells 14/20px → 32px rows; task checkbox 16px with a 12px gap. Status bar off in `CanvasDocumentPane`.

*As built (ui-components 2.385.10, `391b9fc4`).* At 1672×941 the page reads title → Sources above the
composer (Sources baseline ≈ 774px, composer top ≈ 812px); Outcome fits on one line; table rows 33px.
Seed already had the mockup's rows and Sources links — no seed change. Dark and 1280×720 checked (720
scrolls, as before). Left: the page's top margin is 48px (mockup ≈ 32px) — it equals pageFlow's
`DOC_CONTENT_TOP`, so shrinking it is a pagination change, not a style tweak; the Sources line is body
size (mockup ≈ 14px). **Zoom is not reachable until lane B renders `zoomControl` in the ⋯ overflow.**

### Lane D — composer card (delta 7)

Gated in ui-components on `modeControl="menu"` + `toolbar="editor"` (the "docked" editor card), so the
chat column, Pipelines and deck composers keep their layouts (screenshotted, unchanged).

- Header: `✦ Agent ⌄` (new `SparkleIcon`, `ChevronIcon`), `⌥2` as a tinted chip, the context chip in a
  boxed `md` size (`ComposerReferences size="md"`).
- Input line: the picked `/workflow <pipeline>` chip sits INLINE at the start of the instruction line
  (`${testId}-input-line`, chip `data-command-chip="inline"`); the command's own editor line stays hidden.
  15px type (`.uic-composer-docked-input`).
- Strip: 36px controls with icon glyphs (`CodeIcon`, new `ListIcon`), divider, bordered `Workflow ⌄`
  (host trigger, `DocumentComposerDock`), `/ commands` at 15px, a 36px Send with an arrow. No `?` or `⋯`:
  the folded marks (strikethrough, numbered list), page actions ("Make a deck") and keys are under
  `Agent ⌄` after the modes. Send reads "Prepare run" with a workflow (b3b72956 behaviour kept).
- Card: 1px edge, `primary/25` (in use `/35`) instead of a 2px ring; rounded-lg.

*As built:* ui-components 2.386.0 `15196d60`, 2.386.2 `409af2b9`, 2.386.4 `47e7d9cc`, 2.386.6
`6ae0b49a`. Checked light/dark 1672×941 and 1280×720 with a workflow draft typed (never sent).
**Left:** the attach clip is not shown in Agent mode — files only go to the conversation in Chat mode
(the dock's no-dead-affordance rule), so the mockup's clip appears only in Chat. Send's colour is the
theme's primary token (lighter than the mockup's blue) — a token change, not this lane's.

**Final pass (lane A, 2026-09-23).** ui-components 2.386.10 `9160c2f0` (`useCommentMarginPreference`: the
comment margin starts closed; a stored '1'/'0' wins; the host's `useGutterPreference` wraps it) and 2.386.11
`16972fad` (no extra ruler padding under the card toolbar — the sheet starts 12px higher). Seed
(`seed-documents-folders.mjs`, idempotent, deletes nothing): Meetings = Planning sync transcript, Sprint
notes; Release assets = Sprint review, Release plan, Launch checklist; Auth migration = Auth architecture,
Migration brief (the three new pages are created only when absent); Audit Renderers = the mockup's three
audit items + an Archive subfolder with every other audit-* file (the NFR decks moved out of Auth
migration); Research › Archive = the older dated copies (Sprint planning's Archive moved there) and the
legacy checks. The explorer folds an Archive and any folder holding only folded folders
(`folderStartsFolded`), so Research reads collapsed. Composites: `final-{light,dark}-1672x941-compare.png`
and `final-light-1280x720-compare.png` next to the mockup; no overflow in any.
Remaining, accepted: the composer shows its placeholder (the mockup shows a drafted instruction; Send is
dimmed until there is text); the page's 48px top margin (pagination's `DOC_CONTENT_TOP`); an "Archive" row
under Audit Renderers; the host Comment button at the toolbar's right end.

## WS-I (Work view mockup) — Lane W1 (2026-09-23)

Scope: console errors, the right column's tab strip, the Run draft pane.

- **27 console 404s → 0** (all four shots). Every one was `GET /api/documents/<deck>/revisions` from
  `useDeckRowSummaries`: the documents list is org-wide, a deck's revisions answer only its readers
  (NFR #135), so each org deck the viewer may not read logged a 404 (9 per load; the audit loads 3×).
  Fixed at the source: platform `GET /api/deck/row-summaries?ids=…` (3be9e55) answers the page of deck
  rows in one read and leaves missing and unreadable decks out alike; the hook makes that one call.
- **Tab strip**: `ContextColumn` (ui-components 2.386.13) turns a crowded header's inactive tabs into
  icons named by tooltip/aria-label (the active tab keeps its label); `roomy` opens it 384px at 2xl
  (Status view only), 320px below 1536px.
- **Run draft**: 24px workflow glyph in primary ink beside the name; "For this work item" when the open
  document is a row of the Work list; labels primary 14px; each of cost / duration / budget ruled; rule
  under the target; Advanced settings 14px (2.386.13, 2.386.15). Disabled reasons shortened to one line.
- Left, honest: no tab row in the mockup (ours keeps a compact one — Workbench and Conversation are
  real panels); the model row reads "Set by the pipeline" and cost "Cost not recorded" (the seeded
  draft's workflow has no agent step); budget is tokens, not $; no access notice (none applies).

## WS-I (Work view mockup) — Lane W2 (2026-09-23)

Scope: the detail column (head, meta row, tabs, Brief, planning notes). ui-components 2.386.15 `cca546d7`
(restored in `832af575` after W1's `ba98e0fe` undid it), 2.386.18 `c818f512`, 2.386.19 `6c6c4e7e`, 2.386.20
`6f418fc3` (plain tab counts). Compare: `scratchpad/w2/cmp.mjs` (Status rail, Run draft open, detail column cropped
beside the mockup's).

- **Head.** `EditorShell variant="work-item"`: a 28px crumb line "› <parent item> / [Story] <key>" with a
  ghost ⋯ (`WorkspaceDocumentHeader menuTrigger="ghost"`) at its right; 22px title on the subtitle's edge
  (no kind mark, no Draft pill, no Share / (i)); subtitle 15px. Share…, Show details · <lifecycle>, Open page
  and Version history are in ⋯. The save receipt is gone from the head; an in-flight or failed save still
  shows. Plain files keep the Folders head unchanged (separate branch in `renderShell`).
- **Meta row.** `WorkItemMetaBar appearance="boxed"`: 36px bordered status ("● Next up ⌄") and priority
  ("Priority: [High] ⌄") boxes over a transparent native select; "5 points" 14px; owner 28px avatar + 15px
  name; one rule between points and owner. Under 36rem (1280 with both side columns) "Priority:" drops so
  the row stays one line.
- **Tabs.** Brief · Discussion n · Activity, plain counts. Page / Versions open from ⋯ and join the row only
  while showing (`documentShellTabs({ activeTab })`).
- **Brief.** Sections default to `variant="heading"` (16px sentence-case, 24px heading rows, 14px body, no
  rules); Edit / Add criterion / Add link / View all appear on hover (always on touch); the add field opens on
  request. Links: 14px, kind glyph, soft `StatusPill variant="tag"`; relation read out, not printed; a done
  `decision` reads "Approved". Body aligned with the head (px-5, no centring).
- **Planning notes.** Newest 3, oldest first, named from the people directory. The seed
  (`seed-work-scope.mjs` `ensurePlanningNotes`, idempotent by text) posts the mockup's two notes as the named
  person, falling back to the owner when the route answers 404 — which it does today (Carol and Frank cannot
  read Connor's unshared item), so both read "Connor Hoehn".
- **Left, honest:** notes show no role ("PM") — nothing stores one; the key is the id's first block, not
  "wi-obs-e1-s4"; the parent is the scope (the seed has no epic level); `seed-work-scope.mjs` currently stops
  at `ensureFolders` ("createFolder Archive: conflict") after the notes step — not this lane's code.
  Checked light/dark 1672×941 and 1280×720.

## WS-I (Work view mockup) — Lane W3 (2026-09-23)

Scope: the Work list rail and the scope header. ui-components 2.386.14 `6b33d760` + 2.386.17 `9b832bfc`.
Compare: `node scripts/dev/mockup-compare.mjs … --group-by status --ready '[data-testid="explorer-work-list"]'
--click '[data-testid="document-context-column-panel-run-draft"]'` (the two flags are new; defaults unchanged).

- **Rail header.** "Work 11" (the whole scope's count, also while filtered), a primary +, the collapse ‹. No ⋯:
  its View switch (Folders / Types / Status) and Inbox / All documents / Notices moved to the scope header's
  ⋯, after the scope document's own items.
- **Toolbar.** 36px search; sort select "Priority ↓" (default; urgent → low, the manual rank within a
  priority), Manual order, Recently updated, Title A–Z; a 36px square funnel (`FilterPopover trigger="icon"`,
  primary dot when active) opening Kind / Owner / Status facets (`WorkListView filterFacets` →
  `WorkListFilters`, FilterChip rows with counts, Clear filters). Filtering is client-side over the scope's
  own read and never changes the header numbers — NFR #160 records when that stops being enough.
- **Rows.** `GroupedList size="md"`: 15px group headers and titles, 13px meta, ~57px rows, 16px checkbox,
  10px signal dots, a 20px grip always visible; current row = tint + 3px primary bar. Drag works under
  Priority as well as Manual: `planWorkReorder(…, priorityTier)` ranks between same-priority neighbours.
  Kind chip only for the exception kind (the scope's most common kind — Story — goes unlabelled; Bug shows).
- **Scope header.** Crumb "Initiatives › Observability" = plural type of the outermost document › the folder
  it is filed in › parent documents ("Plan" is the mockup app's nav section; nothing here backs it). Status
  is `StatusPill variant="label"` (soft rectangle + dot); tab counts `Tabs badgeStyle="plain"`. Owner only
  (no SMEs in the data); spend/allocation/repo still omitted (no data); Budget tab omitted.
- **Left, honest:** row order differs from the mockup because Priority really sorts (the seeded Bug is the
  most urgent); "Tune tail sampling" is not "Agent running" (its seeded run finished); one owner avatar,
  Agents 1 — seed data, not layout. Checked light/dark 1672×941 and 1280×720 (no overflow).

## WS-J (comments) — 2026-09-23

Two lanes on the page editor's comment margin. **Lane A** (where a comment was made) owns the
anchor data, the editor highlight and the card's quote header. **Lane B** (what you can do from a
comment) owns the card's actions and reaches the card only through the slot below.

### Anchor data shape (lane A, live)

A root comment row (`document-comments`, no new GSI) carries at most one of:

```ts
anchor?: {            // CanvasAnchor, realtime-modules adapters/tiptap/canvas/anchors.ts
  v: 1;               // encoding version
  key: 'body';        // Y root (CANVAS_BODY_KEY)
  start: string;      // base64 Y.encodeRelativePosition — survives concurrent edits
  end: string;
  quote: string;      // the selected text when the anchor was made (≤500 chars, server-truncated)
}
scope?: 'document';   // a comment on the whole document (no anchor, no section)
```

Replies carry neither; they inherit their root's position. `quote` is the snapshot to hand an
agent ("the user commented on: <quote>"); it is also what the card shows when the range has been
deleted ("Original text was removed"). Resolve the LIVE text with `resolveAnchor(ydoc, anchor)` →
`{from,to}` in plain-text offsets, `null` when orphaned.

- Create: `POST /api/documents/:id/comments { text, anchor }` (CanvasCommentComposer, from a selection).
- Re-anchor: `PATCH /api/documents/:id/comments/:commentId { anchor }` — author or document owner,
  root comments only; drops `scope`; emits `doc:comment_updated` with the full row.

### Card contract (ui-components `CommentThreadNode`)

- `context` (lane A): `{ kind: 'quote', text }` | `{ kind: 'removed', text }` | `{ kind: 'document' }`
  → the muted, left-ruled quote header above the body (root only).
- `actions?: ReactNode` (lane B): rendered in the root card's action row after Reply / Resolve.
  Lane B reads the quote from the thread's `anchor.quote` in the host (`useCanvasGutterItems`).

### Lane A as built (2026-09-24)

- platform-api `ff7d00e` (PATCH `{ anchor }`); ui-components `a269e6f2` 2.386.23 (`CommentContext` /
  `CommentContextHeader`, `actions` slot, `DocumentGutter.onHoverItem`, active card scrolls into view);
  frontend `c758c7a6` (quote header per card, hover → strong highlight, card click scrolls to the range;
  seed re-anchors Release plan). Live quote = the anchored text NOW, one piece per text run joined " · ".
- **Lane B note:** `c758c7a6` accidentally swept your uncommitted `onAskAgent` / `CommentReplyField`
  hunks in `useCanvasGutterItems.tsx`; `03bee1dd` took them back out of the index only — your working
  tree still has them; commit them with `CommentReplyField.tsx`.
- Verified light/dark × 1672×941 / 1280×720, both click directions, hover, a concurrent edit above the
  anchor, and pod A → pod B (NFR #167).

### Lane B as built (2026-09-24)

- **Card:** `CommentThreadNode.onAskAgent` ("Ask agent" beside Reply / Resolve, open roots only) and
  `renderReply` (host reply box instead of the textarea); comment text links same-origin
  `[label](/path)` (ui-components 2.387.2 `15c47462`, 2.387.5 `b8679237`). Lane A's `actions` slot is
  still free.
- **Reply box:** `CommentReplyComposer` (RichChatComposer, compact; @mentions; `/resolve [note]`,
  `/agent <what>`, `/assign @person` → "Assigned to @Name"; `DictationButton` beside Send). The host
  (`canvas/CommentReplyField.tsx`) binds it to `useTranscribeControl({ onText })` — the header
  Transcribe's capture with the field as the sink.
- **Hand-off:** `canvas/commentAgentHandoff.ts` (per-document store). `DocumentComposerDock` switches
  to Agent, adds the comment chip, prefills "Address <author>’s comment: …", shows
  `CommentHandoffBar` ("Resolve when applied", default on) and sends `commentId` + `resolveOnApply`
  with the agent-edit request. ⌥2 with a card open (`CanvasDocumentPane`, `agentHandoff`) does the same.
- **Resolve on apply:** platform-api `ef93f83` / `43b6f13` — `agentRequest` on the comment row, run
  link in `idempotency-claims`, `CommentAgentResolver` settles once per run from the terminal event.
  Data path and gaps: NFR #168.

### Polish (2026-09-24)

- **Resolve on ACCEPT, not on suggest:** a suggesting run leaves the comment `suggested`; the margin's
  Accept / Reject reports to `POST /pipelines/:id/runs/:runId/review` (`useCommentSuggestionVerdicts`),
  whose `pipeline:run:reviewed` settles it on the server — Accept resolves (as the accepter) when
  "Resolve when applied" is on, Reject replies "Suggestion rejected by <name>" and leaves it open.
  platform-api `65f3893`; data path NFR #168.
- **Resolved card header:** one row — ✓ "Resolved by <name>" · short time · icon Reopen · chevron; the
  row toggles the thread; `agent:haiku` reads "Haiku agent" (`ResolvedBanner`, `resolverLabel`).
- **Reply `/` menu:** a compact composer's menu is sized to its rows and kept inside the composer and
  the window (`mountSuggestionMenu` horizontal collision). ui-components 2.387.6 / 2.387.7.
- **Not done:** the Workflow ▾ / Prepare run path does not carry the comment (see NFR #168 gaps).

## WS-K (All documents mockup) — 2026-09-24

Mockup: `~/.codex/generated_images/01a0bcc7-…/exec-ac864c57-….png` (1672×941). Lanes: **L1** left rails +
Documents panel · **L2** main header, search, results list · **L3** the docked composer at the bottom of the
main column + the multi-source deck run.

### Shared "prompt context" (L3 owns, L2 codes against it)

The set of documents the viewer has gathered to use together in the next prompt. It lives in
**ui-components** (`src/hooks/usePromptContext.ts`, exported from the root) because both halves are
ui-components surfaces — the result row's Add/Added toggle and the composer's chip row — and it is pure
client state (no network, no auth: it holds ids + the titles THIS viewer already saw; the server
authorizes every id again with `document:read` when a run is prepared).

```ts
import { usePromptContext, PROMPT_CONTEXT_DRAG_TYPE, writePromptContextDrag, readPromptContextDrag } from '@connorhoehn/ui-components';

interface PromptContextItem { id: string; title: string; kind?: string }   // kind: 'page' | 'presentation' | 'diagram' | …
const ctx = usePromptContext(scope = 'documents');
ctx.items;              // PromptContextItem[] in the order added
ctx.add(item);          // no-op when already present (title refreshed); capped at 10 (oldest kept, newest refused → returns false)
ctx.remove(id);
ctx.has(id);            // → boolean — drives "Add" / "✓ Added"
ctx.toggle(item);       // add when absent, remove when present
ctx.clear();

// Drag: a result row sets the payload; the composer is the drop target.
onDragStart={(e) => writePromptContextDrag(e.dataTransfer, [{ id, title, kind }])}
// MIME `application/x-uic-prompt-context` (JSON array) + text/plain title fallback.
```

- **One store per scope, shared by every hook instance** (module store + `useSyncExternalStore`), so the row
  toggle and the composer chips can never disagree.
- **Persists per viewer, per tab:** `sessionStorage['uic:prompt-context:<scope>']`, read/write wrapped in
  try/catch (a blocked store degrades to in-memory). Not localStorage: a gathered set is a working draft,
  not a preference, and must not leak into another tab's run. Not server state.
- **Send path (L3):** `/workflow presentation-deck` with the chips → the target presentation is created →
  run draft `{ pipelineId, instruction, sources: [{kind:'document', id} × N] }` → the deck opens on its
  Run draft pane → Dispatch. Every id is `document:read`-checked (draft PUT, dispatch, generic trigger and
  in the step, `runSourceAccess.ts`); any unreadable → 404 `source-unreadable` / the whole run fails, ids named.
- **Live:** ui-components 2.389.3 `7ec7617f` exports `usePromptContext`, `promptContextStore`,
  `writePromptContextDrag` / `readPromptContextDrag` / `isPromptContextDrag`, `PROMPT_CONTEXT_DRAG_TYPE`,
  `PROMPT_CONTEXT_LIMIT` (10) and `PromptContextPicker` (the "+" chip). `add` returns false when full.
- **L3 also owns** the muted line under the results ("Open a document to read it. Drag documents into the
  prompt to use them together.") — it is the composer dock's `above` slot, so L2 should not render it.

### L3 — composer + multi-source deck (as built, 2026-09-24)

- ui-components 2.389.3 `7ec7617f`: `usePromptContext`, `PromptContextPicker`, docked card `hideModeMenu` /
  `referencesAction` / `referenceDrop`. platform-api `36ca7b5` (`presentation-deck` system pipeline,
  `draftable`; multi-document fixture drafter through `guardedSlot`) + `053efa9` (`runSourceAccess.ts`).
  Gateway `7287021b` (`AllDocumentsComposerDock`, pinned via `ComposerDockPlacementContext` "pinned").
- Live run: 3 `audit-l3-*` pages → run `c26cebd4` completed (model), Sources slide cites all three; check
  0 source problems, 1 soft status-word flag. NFR #231.
- Left: attach and the list/quote marks (the mockup's strip is B, I, code, link, attach) — attach has no
  destination on this page; the Run draft pane does not list the draft's sources.

### L1 — left rails + Documents panel (as built, 2026-09-24)

- **Workspace rail** (`AppLayout.tsx`, `sidebarPreference.ts`): the grouped `NavRail` is labels only at
  `size="md"` (ui-components 2.389.2 `5c6d9e59` / 2.389.5 `47f3cf6a`: 15px rows inset under the group
  caret, hairline between groups, no rule under WORKSPACE), 224px edge to edge. Groups/routes unchanged and
  all real: WORK Documents `/documents`, Inbox `/documents/inbox`, Pipelines `/pipelines`, Runs
  `/pipelines/runs`; SOCIAL Chat/Calls/Contacts/Recordings under `/social/*`; MEDIA `/media`, `/previews`;
  YOU Profile `/social/profile`. One item lights (exact match on a derived href, so Inbox no longer lights
  Documents too). Group headers fold and remember (`gw:shell:documents-nav`).
- **Default**: `documentsRailDefaultOpen` — open on `/documents` at ≥ 1440px, folded below and on every
  other Documents route; a stored fold choice still wins (it is only `readSidebarOpen`'s fallback).
- **Documents panel** (`DocumentExplorer.tsx`): heading `railHeading="label"` ("DOCUMENTS 140", new
  WorkspaceRail heading), 300px (`railWidth="md"`), **no rail search** (the `query` state is still there
  for L2's main-column search to bind if it wants the tree filtered), plain list All documents / Recent /
  Shared with me (`ConversationShelf plain`: no icons, primary tint + left accent — lit only while no
  folder or document is picked), FOLDERS with a + (New folder dialog), folder/type counts as plain meta
  text instead of chips, MANAGE Templates + Data types (both folder glyphs).
- **Left open**: the mockup's tree shows sub-folders collapsed; ours still opens every folder on first
  load (kept "as today"). Rails have no tinted background in light (tokens say white).
- Composites read: `scratchpad/l1/l1b-light-1672x941-compare.png`, `l1-dark-1672x941.png`,
  `l1-light-1280x720.png` (rail folded to the strip, no horizontal scroll).
