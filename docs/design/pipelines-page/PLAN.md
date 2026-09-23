# Pipelines page rebuild — plan (2026-09-23)

Target: the mockup at
`~/.codex/generated_images/01a0bcc7-6b6b-7843-9c8f-28fa8a5eba68/exec-49fb66a0-52dd-4b10-b6f7-67484ee9748f.png`.
User's words: "build this newer version of the pipeline page. Dont hand roll ui. update the
data model. bring in the chat panel at the bottom etc".

Repos: `RE` = realtime-examples (this repo, gateway + `frontend/`), `PA` = platform-api,
`UI` = ui-components (2.377.0 pinned, `d9854439`; working tree carries an uncommitted 2.378.0),
`RM` = realtime-modules (0.87.0 pinned, `23ec5d77`). Line numbers are as of this morning.

Read-only planning pass: no repo edits, no commits.

## 0. What the page is today, in one paragraph

`/pipelines` is the host's own fork of the library list (`RE frontend/src/components/pipelines/PipelinesPage.tsx`,
1596 lines; the library's `UI src/components/pipelines/PipelinesPage.tsx` is an older card grid nobody routes
to). It renders a `PageHeader` with five buttons (Metrics, Dead letters, All runs, Templates, + New Pipeline,
`:1255-1283`), a toolbar of `SearchInput` + trigger/sort `DropdownMenu`s + status and last-run `FilterChip`
groups (`:1318-1410`), and a flat `Table` with checkbox multi-select and a sticky bulk bar
(`:1489-1502`, columns Name/Status/Last run/Trigger/Size/Edited). Rows come from one
`GET /api/pipelines/defs` (`persistence/pipelineStorageRemote.ts:36,190`), which merges the user's
DynamoDB definitions with the ten code-defined system pipelines (`PA src/routes/pipelineDefinitions.ts:133-166`,
`PA src/pipeline/systemPipelines.ts:20-30`). Last-run health is assembled in the browser by probing
`GET /api/pipelines/:id/runs` for at most 20 rows, 5 runs each, 60 s TTL
(`hooks/usePipelineHealth.ts:43-49`) — the fan-out that once 429-stormed the read budget, now capped, so
rows past 20 read "not measured". The sub-nav "All pipelines | Pending approvals | Runs" already exists
(`RE frontend/src/components/AppLayout.tsx:454-465`, rendered through `AppShell subheader` at `:786`).
There is no composer on the page; `/agent` only exists as a chat command.

## 1. Gap table

| Mockup element | Exists today | Gap | Layer |
| --- | --- | --- | --- |
| Top app nav (Previews/Social/Documents/Pipelines/Media, Connected, Call/Transcribe, theme, Sign Out) | `AppLayout.tsx` → `AppShell`/`TopNav` | none | — |
| Sub-nav "All pipelines · Pending approvals · Runs" with approvals badge | `AppLayout.tsx:454-465` (`pipelineNavItems`), `:786` `subheader={<NavTabs …>}` | none | — |
| Title "Pipelines" + count chip "12" | `PageHeader` has a `badge` slot (`UI shared/PageHeader.tsx:16-26`); host passes a `description` sentence instead (`PipelinesPage.tsx:1256-1258`) | pass `badge={<Chip>{visibleCount}</Chip>}`, drop the sentence | host |
| Right: "…" menu, "Templates", "Start from blank" | five buttons (`:1262-1281`); `DropdownMenu` exists (`UI shared/DropdownMenu.tsx:59`) | Metrics / Dead letters / All runs / Import JSON move into "…"; "+ New Pipeline" → "Start from blank" (same `NewPipelineModal`, `:265`) | host |
| Toolbar: search "Search pipelines…" | `SearchInput` (`:1338-1343`) | placeholder text only | host |
| Toolbar: "Filter" button with popover | status + health `FilterChip` groups inline (`:1379-1410`), trigger filter as a `DropdownMenu` (`:1350`) | a `FilterPopover` (button + `InlineMenu` holding the existing chip groups); URL state `?status=`/`?health=` kept | ui-components (primitive), host (wiring) |
| Toolbar: "Group: Work type ▾" | nothing; `Select` exists (`UI forms/Select.tsx:43`) | a `groupBy` URL param (`worktype` default, `status`, `kind`, `none`) | host + data model |
| Group header: caret, folder mark, name, count, collapsible | `TreeView` has carets + dir rows (`UI shared/TreeView.tsx:43-100`), `FileKindMark kind="folder"` (`:17`), `Chip` | no two-line, pill-bearing row primitive; `TreeView` is a one-line, DnD-capable tree | ui-components: new `GroupedList` |
| Row: kind icon (document, presentation, diagram, sparkle, flask, mic, phone) | `FileKindMark` kinds `page · presentation · recording · transcript · diagram · folder` (`:17`); host rows carry an emoji `icon` (`PipelinesPage.tsx:229`) | add `agent`, `experiment`, `call`, `conversation`, `media`, `workflow` marks; a `kind` field on the definition | ui-components + platform data model |
| Row: status pill (green "Published", orange "1 of 5 failed · 29m ago", red "Failed · 10h ago", gray "Draft") | `StatusPill` state/label/icon (`UI shared/StatusPill.tsx:24-32`); health verdict computed client-side by `usePipelineHealth` | a `meta` slot on `StatusPill` ("· 29m ago"); a server-side last-run rollup so every row has one, not 20 | ui-components + platform data model |
| Row second line: description or step route "/doc → Read → Plan → Approval → Suggestions" | `description` exists on the type (`RE frontend/src/types/pipeline.ts:1095`), never rendered in the list; node labels exist (`data.label`); `canvas/topologicalNodeOrder.ts` orders nodes | a `route` summary (ordered short step labels) derived from the graph; rule: show `route` when the row is current/hovered or has no description, else `description` | platform (derive) + host |
| Row actions: hover "▶ Open", "View run" link on a failed row, "⋯" menu | `PipelineCard.tsx` row has Open/Run/Publish buttons and a menu (`:119-121`) | hover-reveal trailing actions + `rowMenu` sections; "View run" needs `rollup.lastRunId` | ui-components (`GroupedList` trailing slot) + host |
| Current row highlight | none (selection is checkbox-based) | `current` row id (last opened / just created), tinted background | ui-components + host |
| Docked composer card: "✦ Agent ▾" + "⌥2", context chip right, instruction, attach/+/"/ commands", "Draft only ▾", "Create draft →" | `FloatingComposerDock` (`UI doc-editor/FloatingComposerDock.tsx:39-56`) + `RichChatComposer` `modeControl` (`UI social/RichChatComposer.tsx:404`), `sendOptions` (`:385,2385-2406`); the **uncommitted UI 2.378.0** adds `modeControl="menu"` (the `✦ Agent ▾` + `⌥n` chip, references chip on the right, `/ commands` hint) and the card look; host examples `RE frontend/src/components/doc-editor/DocumentComposerDock.tsx` (in flight) | a `PipelinesComposerDock` in the host; depends on 2.378.0 landing | host (after UI 2.378.0) |
| "Create draft" → a draft pipeline appears in the list | `/agent` is a chat command only: `PA src/chat/agentLoopPlanner.ts:226,298,702` (parse → plan → `buildAgentLoopDefinition`), `agentLoopRunner.ts:200` runs it through the chat command path and never persists a definition; `routes/agentLoops.ts` has no `POST /` | `POST /api/pipelines/defs/generate` that plans and **stores a draft definition** (optionally publishes + runs) | platform + realtime-modules (request helper) + host |
| Group counts, "12" total | client-side | derived from the filtered list; no server change | host |
| Light + dark parity | tokens exist; the dark composer/backdrop fixes are the other agent's 2.378.0 | verify at 1640×960 both themes | verification |

## 2. Data model

### 2.1 Definition metadata (stored on the definition JSON)

`PA` stores definitions opaquely (`definitions-repository.ts:43-53`: `{ id, [key]: unknown }` inside
`{ userId, pipelineId, definition, updatedAt }`, table `pipeline-definitions`, PK `userId`, SK `pipelineId`),
so new fields are additive with no table change. The host type is `RE frontend/src/types/pipeline.ts:1092-1118`.

```ts
// shared vocabulary — one source, see 2.5
export type WorkType = 'documents' | 'agents' | 'conversations' | 'other';
export const WORK_TYPE_LABEL: Record<WorkType, string> = {
  documents: 'Documents & presentations',
  agents: 'Agents & experiments',
  conversations: 'Conversations & media',
  other: 'Other',
};
export const WORK_TYPE_ORDER: WorkType[] = ['documents', 'agents', 'conversations', 'other'];
// group header mark is always FileKindMark kind="folder" (the mockup)

export type PipelineKind =
  | 'document' | 'presentation' | 'diagram'          // → workType documents
  | 'agent' | 'experiment'                           // → agents
  | 'recording' | 'call' | 'conversation' | 'media'  // → conversations
  | 'workflow';                                      // → other
export const KIND_MARK: Record<PipelineKind, FileKind> = {
  document: 'page', presentation: 'presentation', diagram: 'diagram',
  agent: 'agent', experiment: 'experiment',
  recording: 'recording', call: 'call', conversation: 'conversation', media: 'media',
  workflow: 'workflow',
};
export const KIND_WORK_TYPE: Record<PipelineKind, WorkType> = { /* as the comments above */ };

interface PipelineDefinition {
  // existing: id, name, description?, tags?, icon?, version, status, publishedVersion?,
  //           triggerBinding?, nodes, edges, createdAt, updatedAt, createdBy
  workType?: WorkType;        // group; inferred when absent (2.3)
  kind?: PipelineKind;        // row mark; inferred when absent
  route?: string[];           // explicit short step labels; system pipelines set it, users may
  origin?: {                  // where the definition came from
    kind: 'system' | 'template' | 'agent' | 'blank' | 'import';
    templateId?: string;
    instruction?: string;     // the /agent text, verbatim (≤ 4000 chars, MAX_INSTRUCTION_CHARS)
    plannerSource?: 'model' | 'fallback';
    plannedAt?: string;
  };
}
```

`status` stays `'draft' | 'published' | 'archived'` (`types/pipeline.ts:1090`). System pipelines are
`published` (`PA src/documents/documentAgentPipeline.ts:165,204,230`, `chat/agentLoopPlanner.ts:833`);
the list route also marks them `readOnly: true` when no stored override exists (today the UI cannot tell
a seed from a saved copy).

**Route summary** is derived, not a second copy of the graph: `routeSummary(def)` walks nodes from the
trigger in topological order (`RE frontend/src/components/pipelines/canvas/topologicalNodeOrder.ts` has the
algorithm; port a tiny pure version to `PA src/pipeline/definition-metadata.ts`), takes
`data.shortLabel ?? data.label`, shortens the trigger to its command form ("/doc command" → "/doc"),
maps approval nodes to "Approval", caps at 6 entries with "… +N". System builders set `route` explicitly
so the mockup's "/doc → Read → Plan → Approval → Suggestions" is exact, not a heuristic.

### 2.2 Last-run rollup (derived read model, its own row)

Not on the definition row: definition writes carry an optimistic lock (`pipelineDefinitions.ts:230-245`)
and belong to one user, while runs of a system pipeline are triggered by everyone. A run finishing must
not bump a definition's `version` or fight an editor's save.

New table `pipeline-run-rollups` (PK `pipelineId`), provisioned beside `pipeline-runs` in
`PA src/lib/dynamo-setup.ts`; repository `PA src/repositories/PipelineRunRollupRepository.ts`:

```ts
interface PipelineRunRollup {
  pipelineId: string;
  lastRunId: string;
  lastRunAt: string;            // startedAt of the newest run
  lastRunStatus: RunItemStatus; // running | awaiting_approval | completed | failed | cancelled | interrupted | rejected | stuck
  recent: Array<{ runId: string; status: RunItemStatus; startedAt: string; completedAt?: string }>; // newest first, ≤ 5
  failedOfRecent: number;       // recent.filter(failed|interrupted|stuck).length
  runningCount: number;         // recent rows still running / awaiting approval
  updatedAt: string;            // the event time that produced this row
}
```

The pill reads from it: `failedOfRecent > 0 && lastRunStatus !== 'failed'` → warning "1 of 5 failed · 29m ago";
`lastRunStatus === 'failed'` → error "Failed · 10h ago"; `running`/`awaiting_approval` → info; otherwise the
definition status ("Published"/"Draft"). Time is `formatTime.ts` relative.

**Kept fresh by events, not polling.** A new subscriber `PA src/pipeline/run-rollup-subscriber.ts`,
registered in `bootstrap.ts` next to `executor-audit-subscriber.ts`, listens to the executor's run
lifecycle events (`pipeline:run:started|completed|failed|cancelled` — the same source the durable catalog
entries `pipeline.run.started/completed/failed` come from, `PA src/lib/event-catalog.ts:387-424`) plus the
orphan/stuck transitions (`interrupted`, `stuck`) and applies them with a **conditional write**:
read → merge by `runId` (dedupe, at-least-once safe) → `PutItem` with `ConditionExpression: attribute_not_exists(pipelineId) OR updatedAt <= :at`.
A late duplicate or an older event cannot regress the row. This deliberately avoids editing
`runPersistence.ts` (see §4: the NFR agent is in that projection code).

The browser keeps its copy fresh from the events it already receives: the gateway fans every run event
out on `pipeline:all` (`RE src/pipeline-bridge/pipeline-bridge.ts:34-35,419-422`; MQ and Redis copies deduped
by id in `pipeline-bridge/event-dedupe.ts`), and the host already subscribes there
(`components/pipelines/context/WebSocketEventAdapter.ts:71-106`). The catalog hook (§2.5) applies the same
merge rule to `rollup` client-side; no refetch, no timer. A reconnect triggers one `refresh()`.

**Read path.** `GET /api/pipelines/defs?include=rollup` → one `BatchGetItem` over the returned ids
(≤ 100 per call; chunk) → each entry gains `rollup: PipelineRunRollup | null`. Cost: 1 query + ⌈n/100⌉
batch gets per page load, versus today's up-to-20 run-list GETs.

**Backfill on read, non-destructive.** A definition with no rollup row: the list route computes one
from `PipelineRunRepository.listByPipeline(id, { limit: 5 })` (`:409`) for at most 10 missing ids per
request (oldest-updated first), writes it with the same conditional put, and returns it; the rest come
back `null` and heal on the next request. No migration job; nothing is rewritten. Definitions with no
runs get a sentinel row `{ recent: [], lastRunId: '' }` so the probe is not repeated every load.
`workType`/`kind`/`route` are backfilled the same way in the response (`decorateDefinition`) and only
persisted when the user next saves (the editor round-trips the whole definition) — existing rows are never
written by a read.

**Two platform replicas.** A run executes on the replica that took the POST (NFR §13,
`docs/design/nfr/active-now-and-decks.md:380`); its lifecycle events fire there, so that replica writes the
rollup. The leader's orphan scan may finalise a run on the other replica; the conditional put orders the two
by event time, and `runId` dedupe makes a replayed durable outbox delivery a no-op. Reads go to DynamoDB, so
either replica answers the same list. The definitions cache invalidation (`definitions-invalidator.ts`,
Redis channel `platform-api:pipeline-definitions:invalidate` + 60 s tick) already covers cross-replica
definition changes for webhooks/schedules; the list route reads the repository directly and needs nothing.
Known pre-existing hole, out of scope but flagged: `GET /api/pipelines/approvals` reads the bridge's
in-memory `getPendingApprovals()` (`PA src/routes/pipelineTriggers.ts:877-897`), so its answer depends on which
replica answers; the sub-nav badge is therefore replica-local today.

### 2.3 Inference for legacy definitions (`PA src/pipeline/definition-metadata.ts`, pure, unit-tested)

- `kind`: explicit field wins; else by node types (`document.*`/`deck.*` → document/presentation,
  `diagram` → diagram, `agent`/devbox kinds → agent, `recording`/`transcribe`/`captions` → recording,
  `call` → call, `chat:read-history`+summarise → conversation, `media`/`image` → media); else `workflow`.
- `workType`: explicit wins; else `KIND_WORK_TYPE[kind]`.
- `route`: explicit wins; else `routeSummary(def)`.
- System builders get explicit values (§3, WS-B) and `systemPipelineLint.ts` requires `workType`,
  `kind`, `route` the way it requires retries and approvers today.

### 2.4 "Create draft" / "Create and run" (the `/agent` planner on the page)

New `POST /api/pipelines/defs/generate` in `PA src/routes/pipelineDefinitions.ts` (auth as every defs route):

```
body   { instruction: string, hints?: string[], model?: string, contextBudgetTokens?: number,
         action: 'draft' | 'draft-and-run', context?: { scope: 'all-pipelines' | 'pipeline', pipelineId?: string } }
200    { pipeline: PipelineDefinition, runId?: string, planner: { source: 'model' | 'fallback', steps: number } }
422    { error: 'invalid_instruction' | 'planner_failed', detail }
```

Flow: `parseAgentLoopCommand(instruction, extra)` (`agentLoopPlanner.ts:226`, so `[200k]`/`--model` in the
text mean the same thing as in chat) → `planAgentLoop` (`:298`) → `buildAgentLoopDefinition(plan, request)`
(`:702`) → stamp `{ id: 'agent-<slug>-<6 chars>', name: plan.title ?? first 6 words, description: instruction,
workType: 'agents', kind: 'agent', status: 'draft', version: 1, origin: { kind: 'agent', instruction,
plannerSource, plannedAt }, createdBy: userId, createdAt, updatedAt }` → `definitionsRepo.put(userId, def)` →
`publishInvalidate('generate')` → respond. `draft-and-run` additionally sets `status: 'published'`,
`publishedVersion: 1`, and triggers a run through the existing trigger path (the code behind
`POST /api/pipelines/:id/runs`, `pipelineTriggers.ts`) and returns `runId`.

The planner is one model call (5–20 s on the CLI-backed client): the response is synchronous but the page
shows the composer's pending state (`TaskStrip` above the composer) and the row appears as `current`
on success. A `fallback` plan (planner down → single step) is still a draft, and the row's second line
says "Planned without the model" via `origin.plannerSource` so it is never hidden (the existing rule).

Risk to verify in WS-B before exposing "Create and run": the generated nodes are the loop's devbox step
kinds (`LOOP_STEP_KINDS`), which today run with `extra.agentLoop` context supplied by the chat command
path (`agentLoopRunner.ts:210-214`). If a `/runs` trigger of the stored definition does not carry that
context, WS-B either passes it in the trigger body or ships "Draft only" first and keeps "Create and run"
disabled with the reason in the send-option menu.

### 2.5 Where the shared types live

- `RM src/client/pipelines/catalog.ts` (new): `WorkType`, `PipelineKind`, labels, order, `KIND_MARK`,
  `PipelineRunRollup`, `PipelineCatalogEntry` (= definition + `rollup` + `readOnly`), and
  `usePipelineCatalog()` — fetch `?include=rollup`, subscribe `pipeline:all` over the gateway socket, merge
  rollups on run events, expose `{ entries, groups(groupBy), loading, error, refresh }`; plus
  `generatePipelineDraft(input)` (request helper, same shape as `requestPipelineRun`).
- `PA` mirrors the enum in `definition-metadata.ts` with a contract test that pins the values (platform-api
  does not consume the client bundle). Host `types/pipeline.ts` and `types/pipeline-contracts.ts` re-export
  from `RM`.

## 3. Workstreams

Run A and B first, in parallel. C needs A's kinds only as strings (no build dependency) and can start
with B. D waits for A + B + C releases. E waits for D and for UI 2.378.0. F last. Each stream owns its
files outright; nobody edits another stream's file, and every commit stages by path.

### WS-A — Library foundation (`UI`) · no dependencies

Goal: every visual in the mockup exists as a ui-components primitive or composite, in light and dark,
with stories and tests, released as **2.379.0** (after the other agent's 2.378.0; see §4).

Add first, in this order:
1. `src/components/shared/FileKindMark.tsx` — kinds `agent` (sparkle), `experiment` (flask), `call` (phone),
   `conversation` (chat bubble), `media` (image), `workflow` (branch); same three sizes.
2. `src/components/shared/StatusPill.tsx` — `meta?: string` rendered "· 29m ago" in tertiary; `state: 'neutral'`
   if not already present (gray dot, "Draft").
3. `src/components/shared/GroupedList.tsx` (+ `GroupedList.stories.tsx`, `__tests__/GroupedList.test.tsx`) —
   `groups: [{ id, title, count, icon?, defaultOpen }]`, `rows: [{ id, groupId, icon, title, pill?, subline,
   hoverSubline?, trailing?, current?, disabled? }]`, `rowMenu(row) → DropdownMenuSection[]` (the
   `TreeView.tsx:98` pattern), `onOpenRow`, `onToggleGroup`, `storageKey` for collapsed state, roving
   `role="listbox"`-free semantics (`<ul>` of `<li>` with buttons; groups are `<section>` +
   `<button aria-expanded>`), hover/focus-revealed `trailing` slot, `current` tint, keyboard: arrows move,
   Enter opens, `Left/Right` collapse/expand group, `⌘/Ctrl+K`-free. No DnD (that stays `TreeView`).
4. `src/components/shared/FilterPopover.tsx` — a `Button` ("Filter", funnel icon, count badge when active)
   opening an `InlineMenu` whose body is caller-provided (`FilterChip` groups); `activeCount` prop.
5. `src/components/pipelines/list/PipelinesListView.tsx` (presentational, no fetching) — composes
   `PageHeader` (badge = count `Chip`, actions = "…" `DropdownMenu` + Templates + Start from blank),
   `Toolbar` (`SearchInput`, `FilterPopover`, `Select` "Group: …"), `GroupedList`, `EmptyState`, `Banner`
   for load errors, and a `footer` slot for the dock. Props are data + callbacks; export the row/group
   mapping helpers (`toGroupedRows(entries, groupBy)`) so the host and tests share them.
6. Barrels: `src/components/shared/index.ts`, `src/components/pipelines/index.ts` (the `./pipelines` subpath).

Do not touch: `RichChatComposer.tsx`, `FloatingComposerDock.tsx`, `ComposerReferences.tsx`, `styles.css`,
`RippleGridBackground.tsx`, `EditorShell.tsx` (all in the other agent's working tree).

Acceptance: stories render both themes; unit tests for keyboard and menu; `npm run build` from a **clean**
tree at the released HEAD (never from the dirty shared checkout — a dirty build ships the other agent's
unreleased composer in `dist/`); commit `src/` + `dist/` + `CHANGELOG.md` entry under `## [2.379.0]`;
the host's four-step pin ritual (repo `CLAUDE.md`) verified by `shasum` of `dist/pipelines.js`.

Owned files: the six above plus their stories/tests, `CHANGELOG.md` (own section only), `package.json`
version, `dist/**` at release.

### WS-B — Platform data model (`PA`) · no dependencies (runs beside WS-A)

Goal: the list endpoint returns everything the page needs in one call, the rollup is event-driven, and
`/generate` stores a draft.

Files:
- new `src/pipeline/definition-metadata.ts` (§2.1/2.3 enums, inference, `routeSummary`, `decorateDefinition`) +
  `src/pipeline/__tests__/definition-metadata.test.ts`.
- new `src/repositories/PipelineRunRollupRepository.ts` (+ test); `src/lib/dynamo-setup.ts` (the
  `pipeline-run-rollups` table, PK `pipelineId`, on-demand); `DDB_TABLE_PREFIX` respected via `tableName()`.
- new `src/pipeline/run-rollup-subscriber.ts` (+ test) registered in `src/pipeline/bootstrap.ts` next to
  the audit subscriber — **one import + one registration line in bootstrap.ts, nothing else there**.
- `src/routes/pipelineDefinitions.ts`: list `?include=rollup` + decoration + `readOnly`; `POST /generate`;
  `GET /:id` decoration. Tests in `src/routes/__tests__/pipelineDefinitions.list.test.ts`,
  `pipelineDefinitions.generate.test.ts`.
- system builders gain `workType`/`kind`/`route`: `src/documents/documentAgentPipeline.ts` (`:162-230`),
  `src/documents/conversationSummarizePipeline.ts`, `src/documents/diagramGeneratePipeline.ts`,
  `src/recordings/recordingPipelines.ts`, `src/recordings/liveCaptions.ts`, `src/media/mediaCatalogPipeline.ts`,
  `src/deck/deckReviseDefinition.ts`, `src/chat/agentLoopPlanner.ts:826-835` (the `chat-agent-loop` entry;
  touch only that object literal); `src/pipeline/systemPipelineLint.ts` requires the three fields.
- `src/pipeline/http/contracts.ts` (response types) if that is where the wire types live; else the route file.

Acceptance (curl against Tilt, as `?as=connor`):
`GET /api/pipelines/defs?include=rollup` returns 11 system + user rows each with `workType`, `kind`,
`route`, `rollup|null`, `readOnly`; trigger a `deck-revise` run → within one event the rollup's
`lastRunStatus` moves `running → completed` with no request from the browser; replay the same completed
event twice → row unchanged (`updatedAt` equal); `POST /generate {action:'draft'}` → 200 with a definition
whose `status==='draft'`, `origin.kind==='agent'`, and it appears in the next list; `npm test` green;
`assertSystemPipelinesLint` names any builder missing the new fields at boot.

Caution: every `PA/src` edit restarts the pod under Tilt `live_update` and kills in-flight runs
(memory: tilt-forward-wedge). Batch edits; announce before saving while someone is measuring a run.

Owned files: the list above. Not owned: `runPersistence.ts`, `work-graph/**`, `routes/work-graph.ts`,
`WorkGraphRepository.ts` (NFR agent), `agentLoopRunner.ts`, `routes/agentLoops.ts`.

### WS-C — Shared types + catalog hook (`RM`) · starts with WS-B (needs only the field names from §2)

Goal: the host page reads pipelines through a realtime-modules hook, as the frontend rule requires, and the
enum has one home.

Files: new `src/client/pipelines/catalog.ts` (types, labels, `KIND_MARK`, merge rule for rollup events),
new `src/client/pipelines/usePipelineCatalog.ts` (+ `__tests__`), `src/client/pipelines/index.ts`,
`src/client/index.ts`, `CHANGELOG.md`, `package.json` → **0.88.0**. The transport is the same seam
`usePipelineRunStatus` uses (`transport` option: fetch + gateway socket send/receive), so the host passes
its `useWebSocket` handle; the hook sends `{ service: 'pipeline', action: 'subscribe', channel: 'pipeline:all' }`
and applies `pipeline:run:*` frames.

Acceptance: unit tests for the merge rule (older event ignored, duplicate runId ignored, `recent` capped at
5, `failedOfRecent` recomputed), `groups()` ordering and counts, reconnect → one refresh. Release commit with
`dist/` (same trap as ui-components: `prepare` does not rebuild for consumers).

Owned files: only the ones named. Not owned: `useAgentLoopRun.ts`, `usePipelineRunStatus.ts`, work-graph hooks.

### WS-D — Host wiring (`RE frontend/`) · depends on WS-A 2.379.0, WS-B, WS-C 0.88.0

Goal: `/pipelines` is `PipelinesListView` fed by `usePipelineCatalog`, grouped by work type, with the
mockup's header, toolbar, rows and menus; the old table, checkboxes, bulk bar and client-side health probe
are gone from this page.

Files:
- `src/components/pipelines/PipelinesPage.tsx` — rewrite (≈ 300 lines): URL state `?q`, `?group`,
  `?status`, `?health`, `?trigger` (keep `parseStatusParam`/`parseHealthParam` exports; other files import
  them — check `grep -rn "from './PipelinesPage'"` first); header "…" menu (Metrics, Dead letters, All runs,
  Import JSON); Templates → `TemplatesModal`; Start from blank → `NewPipelineModal` (moved to its own file
  `NewPipelineModal.tsx`); row menu: Open, Run (disabled on draft with reason), Publish (draft), Duplicate,
  Export JSON, Archive/Unarchive, Delete (confirm); hover "▶ Open"; "View run" → `/pipelines/:id/runs/:lastRunId`;
  `current` = `?current=<id>` or the row just created; a `footer` prop slot for WS-E.
- `src/components/pipelines/hooks/usePipelineHealth.ts`, `PipelineCard.tsx`, `BulkActionBar` (inline in the
  page) — delete once nothing imports them (`PipelineCard.tsx`'s header says it is on a fork-check allowlist;
  update that list in the same commit if the script exists).
- `src/components/pipelines/persistence/pipelineStorageRemote.ts` — `listPipelinesFull({ includeRollup })`
  passes `?include=rollup`; keep the localStorage cache path (`isRateLimited`) working with the extra fields.
- `src/components/pipelines/persistence/normaliseDefinition.ts:56-71` — client-side fallback for `workType`/
  `kind`/`route` on definitions that arrived from the local cache or an import (same inference, imported
  from `RM`), so an offline list still groups.
- `src/types/pipeline.ts:1092-1118` — add the optional fields (re-exported types from `RM`);
  `src/types/pipeline-contracts.ts` — the list/generate response types.
- `src/components/pipelines/__tests__/PipelinesPage.grouping.test.tsx` (new), update the existing page tests.
- `frontend/e2e/pipelines-list.spec.ts` (new): groups and counts match the API; the pill text of the row
  for a pipeline with a just-failed run reads "Failed · <rel>"; a `pipeline:run:completed` frame injected on
  the socket flips a pill without a network request (assert on `page.on('request')`).

Rules: no `style={{}}`, no bare divs with layout classes beyond what `PipelinesListView` exposes; typecheck
with `npm run typecheck` (never `tsc --noEmit`); after `npm install`, `grep` both pins and `shasum` the
library bundles.

Owned files: the above. Not owned: `AppLayout.tsx` (sub-nav already right), `doc-editor/**`,
`workGraphFullPage.css`, `package.json`/lock (pin bumps are one-line commits made by whoever lands a
release, coordinated in the channel — see §4).

### WS-E — Composer actions (`RE frontend/`) · depends on WS-D's footer slot, WS-B `/generate`, UI ≥ 2.378.0

Goal: the docked agent composer at the bottom of the list, exactly the mockup's card, creating drafts
or draft-and-run.

Files:
- new `src/components/pipelines/PipelinesComposerDock.tsx` — `FloatingComposerDock` (pinned placement via
  `ComposerDockPlacementContext` as the page's last row, the 2.378.0 card look) holding `RichChatComposer`
  `modeControl="menu"`, mode fixed to Agent (Chat and Terminal present in the menu but off, with the reason
  "Pipelines have no conversation" / "No running loop on this page"), `⌥2` chip, references chip on the
  right = "All pipelines" (or the current row's name when one is current — the `context` field of
  `/generate`), placeholder "Describe a pipeline…", slash commands `/agent`, `/template <name>`, `/blank`
  (a `/template` opens `TemplatesModal` filtered; `/blank` opens the new-pipeline modal), `sendOptions`
  `[{ id: 'draft', label: 'Draft only' }, { id: 'draft-and-run', label: 'Create and run' }]` with the
  primary button reading "Create draft →" / "Create and run →"; a `TaskStrip` above it while the planner
  runs ("Planning… 8 s"), and the result line ("Draft created · 4 steps · Open") on success.
- new `src/components/pipelines/hooks/useGeneratePipelineDraft.ts` — thin wrapper over `RM`'s
  `generatePipelineDraft` + toast + `catalog.refresh()`/optimistic insert; on `draft-and-run` hands the
  `runId` to `usePipelineRunStatus` for the strip.
- `PipelinesPage.tsx`: one line — `footer={<PipelinesComposerDock … />}` (WS-D leaves the slot; WS-E adds the
  import and the line after WS-D's commit).
- tests: `__tests__/PipelinesComposerDock.test.tsx` (send options, disabled modes' reasons, Enter submits
  the selected option, nothing is sent while planning); e2e `pipelines-composer.spec.ts` — type the
  mockup sentence, "Draft only" → a new highlighted row in "Agents & experiments" with pill "Draft",
  DynamoDB row has `origin.kind==='agent'`.

Owned files: the two new files, the tests, and one line in `PipelinesPage.tsx`. Not owned:
`DocumentComposerDock.tsx`, `PresentationComposerDock.tsx` (in flight; read them for the pattern only).

### WS-F — Visual verification and seed · depends on everything above

Goal: proof at 1640×960, light and dark, against the mockup; plus the data checks.

- new `scripts/seed-pipelines-scenario.mjs` (or a `--variant pipelines` on
  `scripts/seed-active-now-scenario.mjs` if its author agrees): produces the mockup's twelve rows against
  the running stack — the eleven system pipelines already exist; create the user draft "ZZ scratch live
  output test" (`kind: 'experiment'`), trigger five `deck-revise` runs with one failed (≈ 29 min ago via a
  forced failure), one failed `chat-agent-loop` run (≈ 10 h ago), idempotent by name.
- Add a `pipelines-list` (and `pipelines-composer`, focused) surface to `scripts/dev/visual-audit.mjs`
  **once that script is committed** (it is untracked and being built by another agent today); until then a
  standalone `frontend/e2e/pipelines-visual.spec.ts` that sets `viewport 1640×960`, runs light then dark
  (`data-theme` on `<html>`, the way the app's theme toggle sets it), screenshots the page, the composer with
  the mockup sentence typed (never sent), one row hovered (Open visible), one "⋯" menu open, and the Group
  select open. Output beside the mockup in a contact sheet; a reviewer checks: group order and counts
  (5/2/5), pill colours per state, second lines, the card's margin and radius, no horizontal scroll, no
  console errors.
- Data checks recorded in the report: list call count on load (exactly one defs request), pill flips on an
  injected run event without a request, `generate` round-trip time, the DynamoDB rollup row after a run.
- Update `docs/design/pipelines-page/README.md` with the shipped SHAs and the screenshots' paths (WS-F's
  only doc write).

Owned files: the seed script, the visual spec, the README. Not owned: `scripts/dev/visual-audit.mjs` until
it lands, then only the surface entries.

### Dependency summary

```
WS-A (UI 2.379.0)  ──┐
WS-B (PA)          ──┼──► WS-D (host list) ──► WS-E (composer) ──► WS-F (visual + seed)
WS-C (RM 0.88.0)   ──┘                          ▲
                              UI 2.378.0 (other agent's composer card) ─┘
```

Parallel from minute one: A, B, C. D starts when all three are released and pinned. E starts when D's
footer slot exists and the frontend pins UI ≥ 2.378.0. F after E.

## 4. Risks and conflicts with in-flight work

1. **The docked-composer agent (UI working tree, uncommitted 2.378.0).** `git status` in `UI` shows
   `RichChatComposer.tsx` (+88/−…), `FloatingComposerDock.tsx`, `ComposerReferences.tsx`, `styles.css`,
   `shared/index.ts`, `RippleGridBackground.tsx`, `CHANGELOG.md`, and deleted/rebuilt `dist/*` chunks. Its
   changelog text is the mockup's composer ("the docked composer is a card, not a row";
   `modeControl="menu"` with `✦ Agent ▾`, `⌥n` chip, references on the right, `/ commands` hint). WS-E is
   built on it; WS-A must not edit those files and must not build `dist/` from that tree. WS-A's changelog
   entry goes under its own version heading after theirs is committed. Host side, the same agent has
   uncommitted `frontend/src/components/doc-editor/DocumentComposerDock.tsx`, `PresentationComposerDock.tsx`,
   `package.json`/`package-lock.json` (a pin bump) and `docs/design/documents-editor-handoff/REVIEW.md`.
   Nobody else touches those; pin bumps for 2.379.0 / 0.88.0 are made after theirs lands, as one-line
   commits, and the SHA is re-checked after `npm install`.
2. **The backdrop-fill agent.** Latest host commit `7ef6d0b8` (work-graph activity backdrop, UI 2.377.0
   pin) and the uncommitted `frontend/src/work-graph/workGraphFullPage.css`; in `UI`,
   `RippleGridBackground.tsx` and the 2.378.0 dark-grid entry. Untouched by this plan; WS-F's dark-mode
   screenshots are taken after their pin lands so a dark-mode regression is attributable.
3. **The NFR agent on gateway membership signals.** `PA` HEAD `fe85999` "signal gateways when a sharing
   grant commits" and `RE` `b9631781`/`3dbff1a9` (event-driven access re-checks): the live files are
   `PA src/routes/work-graph.ts`, `src/repositories/WorkGraphRepository.ts`, `src/work-graph/**`, the
   work-graph projection inside `src/pipeline/runPersistence.ts`, and `RE src/work-graph/**`,
   `src/realtime-fanout/**`, `docs/design/nfr/active-now-and-decks.md`. That is why the rollup is a
   separate subscriber and not a line in `runPersistence.ts`, and why `bootstrap.ts` gets exactly one
   registration line (announce it; rebase if their commit touches the same import block).
4. **`scripts/dev/visual-audit.mjs` is untracked and being built.** WS-F writes its own spec until the
   script is committed, then adds surfaces only.
5. **Pod restarts on `PA/src` edits** kill in-flight runs and can wedge the `:13001` forward
   (memory: tilt-forward-wedge). WS-B batches saves and warns before each; WS-F seeds after WS-B is done.
6. **Library dist and pin traps** (repo `CLAUDE.md`, memory: library-pin-traps): commit `dist/`, re-grep the
   pin after install, `shasum` the bundle, `tilt trigger frontend-dev` and confirm `updateStatus: ok`.
7. **`PipelineCard.tsx` is on a fork-check allowlist** (its header, `scripts/check-forks.files.allowlist.txt`;
   the file was not found today). If the checker exists, deleting the card needs the allowlist edited in the
   same commit.
8. **`parseStatusParam`/`parseHealthParam`/`HEALTH_KEYS` are exported from the page** and may be imported
   by the runs pages; WS-D keeps the exports (or moves them to `utils/listParams.ts` with re-exports).
9. **Approvals count is replica-local** (§2.2). Not fixed here; noted so a wrong badge during WS-F is not
   blamed on the new list.
10. **Planner cost and latency.** `/generate` is a model call per click; rate-limit it per user (reuse the
    read-budget gate pattern) and never fire it on Enter without a selected send option.

## 5. WS-B as built (platform-api, 2026-09-23)

What landed differs from §2/§3 only where noted. Field names and endpoint shapes below are the
contract WS-C (`RM` catalog hook) and WS-D (host wiring) consume.

### 5.1 Definition metadata (`PA src/pipeline/definition-metadata.ts`)

Stored on the definition JSON, additive, no table change:

```ts
workType: 'documents' | 'agents' | 'conversations' | 'other'
kind:     'document' | 'presentation' | 'diagram' | 'agent' | 'experiment'
        | 'recording' | 'call' | 'conversation' | 'media' | 'workflow'
route:    string[]                       // ≤ 6 short labels, "… +N" folds the rest
origin?:  { kind: 'system' | 'template' | 'agent' | 'blank' | 'import',
            templateId?, instruction? (≤ 4000 chars), plannerSource?: 'model' | 'fallback', plannedAt? }
```

Exports: `WORK_TYPE_ORDER`, `WORK_TYPE_LABEL`, `PIPELINE_KINDS`, `KIND_LABEL`, `KIND_WORK_TYPE`,
`ORIGIN_KINDS`, `MAX_INSTRUCTION_CHARS = 4000`, `MAX_ROUTE_ENTRIES = 6`, `inferKind`, `inferWorkType`,
`routeSummary`, `topologicalNodeIds`, `decorateDefinition`. The Jest contract test pins the enum values;
`RM` mirrors them by hand (§2.5).

Inference order for `kind`: explicit → node types (`deck:`/`presentation:` → presentation, `diagram:` →
diagram, `recording:`/`transcription:`/`captions` → recording, `call:` → call, `media:`/`image:` → media,
`chat:read-history` → conversation, `document:` → document, `agent`/`devbox`/`runtime: 'devbox'`/`data.loop`
→ agent) → `origin.kind === 'agent'` → name/id/tags words → `workflow`. `workType` is `KIND_WORK_TYPE[kind]`
unless stored. `route` is `routeSummary` unless stored (trigger label → command form, `approval` → "Approval",
`data.shortLabel ?? data.label ?? type`, parentheticals stripped, 24-char cap).

**Backfill-on-read is response-only.** `decorateDefinition` returns a new object with the three fields
filled and `inferred: ('workType' | 'kind' | 'route')[]` naming what was guessed (absent when nothing
was). Nothing is written by a read; a legacy row is rewritten only when its owner saves it. A null node or
edge in a stored graph is skipped, never a 500. A stored `origin` whose kind is not one of ours is dropped
from the response. The list marks a seed with no stored override `readOnly: true` (so is `GET /:id`).

All 11 shipped seeds set `workType`, `kind`, `route`, `origin: { kind: 'system' }` explicitly.
`systemPipelineLint` gained the rules `work-type` | `kind` | `route`, **opt-in** (`{ metadata: true }`):
the boot assert over the shipped registry uses it; a pipeline a chat command or plugin registers at runtime
is linted for retries/approvers only and inferred on read (their authors are not made to know these fields).
`chat-agent-loop` is still registered lazily (on the first `/agent` run of a process, `chatCommandRegistry.ts`),
so a fresh pod lists it only after that — a static seed was built and reverted: `runPersistence.ts:1600` titles
every run with `getSystemPipeline(id)?.name`, so a seed present from boot changes agent-loop work-graph labels to
"Agent loop · <instruction>" on the first run too, which `runPersistenceWorkGraph.test.ts` ("planner never
answered") pins the other way. Open item for the NFR agent: decide the label, then the seed is a 40-line file.

### 5.2 Last-run rollup (`pipeline-run-rollups`, PK `pipelineId`, on-demand)

Repository `PA src/repositories/PipelineRunRollupRepository.ts` (creates the table when missing; no GSI on
`pipeline-runs`); pure merge rules in `src/pipeline/run-rollup.ts`:

```ts
interface PipelineRunRollup {
  pipelineId: string;
  lastRunId: string;             // '' = never ran (the sentinel row)
  lastRunAt: string;             // startedAt of the newest run; '' for the sentinel
  lastRunStatus: RollupRunStatus | null;
  recent: Array<{ runId; status: RollupRunStatus; startedAt; completedAt?; at }>; // newest first, ≤ 5; `at` = event time that set status
  failedOfRecent: number;        // failed | interrupted | stuck among recent
  runningCount: number;          // pending | running | awaiting_approval | paused_at_breakpoint among recent
  runCount: number;              // distinct runs absorbed (exact in order; a replay older than the window may count once more)
  updatedAt: string;             // newest event time absorbed — the CAS version
}
type RollupRunStatus = 'pending' | 'running' | 'awaiting_approval' | 'paused_at_breakpoint'
  | 'completed' | 'failed' | 'cancelled' | 'rejected' | 'interrupted' | 'stuck';
```

Merge (`applyRunEvent`): keyed by `runId` — a known run is updated in place, an unknown one inserted; a
terminal status never reverts (a late `running` / `interrupted` / `stuck` after `completed` is ignored); an
event older than the entry's `at` is ignored; a run older than the whole window cannot evict a newer one; an
event that changes nothing returns the same object so nothing is written. The run table's spellings
`succeeded`/`canceled` fold onto the vocabulary; `stuckAt` on a row reads as `stuck`.

**Event contract** (`PA src/pipeline/run-rollup-subscriber.ts`, PipelineModule EventBus, the audit
subscriber's source): `pipeline:run:started` / `pipeline:run:resumed` → `running` (carry `pipelineId`,
indexed by `runId`); `pipeline:run:completed` → `completed` | `rejected` (`event.status`);
`pipeline:run:failed` → `failed`; `pipeline:run:cancelled` → `cancelled`; `pipeline:run:orphaned` →
`interrupted`; `pipeline:run:stuck` → `stuck`. Terminal events name only the run: the index answers, else
one Query on the `runId-index` GSI of `pipeline-runs`, else the event is logged and skipped (the read-side
backfill heals the row). The handler is fire-and-forget at the bus (like the audit subscriber) so a slow
write never holds the executor. Registered by one line in `bootstrap.ts`
(`startRunRollupSubscriber({ eventBus, enabled: opts.pipelineRunRepository !== undefined })`); opt-out
`PIPELINE_RUN_ROLLUP_ENABLED=false`.

**Two replicas.** No lease, no leader, no polling: every replica applies what it observes. Exactly-once
comes from three layers — a bounded set of seen bus event ids drops an in-process redelivery before any
read; the merge is idempotent per `runId`, so the other replica's copy or a replayed durable outbox
delivery finds its run and changes nothing; the write is compare-and-set on the row it read
(`ConditionExpression: updatedAt = :seen`, or `attribute_not_exists(pipelineId)`), retried up to 4 times, and
events for one pipeline are serialised inside a process — two replicas merging the same pipeline at once
cannot lose each other's merge. Reads are strongly consistent. Jest: two subscribers over one fake table,
start on A / finish on B, concurrent starts, duplicate ids, out-of-order and regressing events.

**Not covered by events (open):** `scanOrphanedRuns.ts` writes `interrupted` straight to the run table with no
bus event, and the platform's `StuckRunDetector` sets `stuckAt` the same way; DC's own `orphaned`/`stuck`
events are subscribed but those paths do not fire here. A rollup can therefore say `running` for a run the
orphan scan finalised until the run is next touched. Fix when the NFR agent is out of those files: a
`getRunRollupSubscriber()?.applyResolved(...)` call at the two transition sites (no bootstrap change).

**Read path.** `GET /api/pipelines/defs?include=rollup` → one `BatchGetItem` (chunks of 100) → each entry
gains `rollup: PipelineRunRollup | null` and `pendingApprovals: number` (`include=approvals` alone gives
just the count; the count is the bridge's in-memory queue, replica-local as §2.2 warned). Missing rows:
at most 10 per request, oldest-updated first, each probed with `listByPipeline(id, { limit: 25 })` — 25, not
5, because the run table's sort key is a random `runId`, so "most recent first" from the table is not time
order; `rollupFromRuns` keeps the newest five by `startedAt`. Written with
`attribute_not_exists(pipelineId) OR updatedAt < :at` (a subscriber row wins), sentinel for no runs. The rest
come back `null` and heal next request.

### 5.3 `POST /api/pipelines/defs/generate`

```
body  { instruction: string, mode: 'draft' | 'run', requestId?: string,
        hints?: string[], model?: string, contextBudgetTokens?: number }
      // `action: 'draft' | 'draft-and-run'` (the §2.4 spelling) is accepted as an alias of `mode`
200   { pipeline: PipelineDefinition (decorated), runId?: string, runError?: string,
        planner: { source: 'model' | 'fallback', steps: number, notice?: string } }
400   { error: 'invalid_body' }        422 { error: 'invalid_instruction', detail }
409   { error: 'idempotency_in_progress' } (same requestId still running)  ·  500 internal_error
```

Flow: `parseAgentLoopCommand` (leading `/hints`, trailing `200k`, `--model`) → `buildAgentLoopRequest`
(`chatChannel: 'pipelines:<userId>'`, `requestedBy` = the verified caller) → `planAgentLoop` (one model call;
planner down or timed out → `fallback` single step, surfaced in `planner` and `origin.plannerSource`) →
`buildAgentLoopDefinition` → stamped `{ id: 'agent-<slug>-<6>', name: first 6 words…, description:
instruction, tags: hints, workType: 'agents', kind: 'agent', route, origin: { kind: 'agent', instruction,
plannerSource, plannedAt }, sourceInstruction, status: 'draft', version: 1, createdBy, createdAt, updatedAt }`
→ `definitionsRepo.put(userId, def)` → cache poke → audit row. `mode: 'run'` sets `status: 'published'`,
`publishedVersion: 1` and triggers through the bridge with the chat path's payload (instruction, hints,
budget, model, plan, requestedBy pinned to the caller, organizationId from the verified claim); a bridge
outage still stores the definition and answers `runError: 'bridge_unavailable'`. No chat message is posted.

Idempotency: `requestId` is carried as the `Idempotency-Key`, so the same DynamoDB conditional-write claim
that guards run triggers (NFR #97, `idempotency-claims`) guards this — scope `pipeline-generate`, keyed per
caller; a retry replays the cached 200, a non-2xx releases the claim, a duplicate in flight gets 409. Not
Redis.

Measured live (Tilt, CLI-backed planner): 36.6 s for a 3-step model plan; a second call hit the planner's
91.5 s stop and stored a `fallback` draft. Both drafts were stored although the client connection was cut
by a pod restart mid-call — the response is the only thing lost, which is what the requestId is for.

### 5.4 Files

New: `src/pipeline/definition-metadata.ts`, `run-rollup.ts`, `run-rollup-subscriber.ts`,
`run-rollup-read.ts`, `generate-definition.ts`,
`src/repositories/PipelineRunRollupRepository.ts`, and tests beside each plus
`src/routes/__tests__/pipelineDefinitions.{list,generate}.test.ts`. Edited: `routes/pipelineDefinitions.ts`,
`systemPipelineLint.ts`, `systemPipelines.ts`, `bootstrap.ts` (one import + one line), the seed builders
(`documentAgentPipeline`, `conversationSummarizePipeline`, `diagramGeneratePipeline`, `recordingPipelines`,
`liveCaptions`, `mediaCatalogPipeline`, `deckReviseDefinition`, the `chat-agent-loop` literal in
`agentLoopPlanner.ts`). Untouched, as agreed: `runPersistence.ts`, `work-graph/**`, `agentLoopRunner.ts`,
`routes/agentLoops.ts`, `scanOrphanedRuns.ts`.

### 5.5 Live evidence (Tilt, 2026-09-23 14:57–15:00Z, as dev-connor / dev-org)

- `GET /api/pipelines/defs?include=rollup` → 16 rows, every one with `workType`, `kind`, `route`, `rollup`,
  `pendingApprovals`, seeds `readOnly: true`. `deck-revise`: `lastRunId cf2341d8`, `completed`,
  `lastRunAt 14:28:39Z`, `runCount 20`, `failedOfRecent 1`. `chat-agent-loop` (connor has a stored
  override, `origin.kind: 'template'`): `c223f003`, `failed`, `failedOfRecent 4`.
- Event path, not backfill: stored `audit-rollup-probe` (trigger → `transform`, no model); a first list
  seeded its row from run `7473b5b3` (`updatedAt 14:57:58.131Z` = that run's `completedAt`); run `13adf58c`
  triggered at `14:59:50.552Z` → the next list, 6 s later, showed `lastRunId 13adf58c`, `completed`,
  `runCount 2`, `updatedAt 14:59:51.029Z` — a row that exists is never rewritten by a read, so this is the
  subscriber applying `pipeline:run:started` and `pipeline:run:completed`. No request from a browser.
- `POST /generate` with the mockup's instruction → `agent-create-pipeline-reviews-document-ch69s5`
  (`status: 'draft'`, `workType: 'agents'`, `kind: 'agent'`, `origin: { kind: 'agent', instruction: <verbatim>,
  plannerSource: 'model', plannedAt }`, 3 planned steps, 36.6 s) and, on a planner timeout, `…-znxvno`
  (`plannerSource: 'fallback'`, 1 step). Both appear in the next list under the `agents` group with the
  sentinel rollup. A third call answered end to end: HTTP 200 in 39.7 s, `…-2k8ki5`, `planner: { source:
  'model', steps: 3 }`, `route: ['/agent', 'Review document and cre…', 'Present plan for user a…', 'Suggest
  specific edits']`.
- Replay of the same completed event twice → row unchanged: covered in Jest
  (`run-rollup-subscriber.test.ts`), not reproducible live without a bus handle.

## 6. WS-D as built (`RE frontend/`, 2026-09-23)

Pins: `@connorhoehn/realtime-modules` `966570434baed95ccd8c44d5337a5761ce3cec04` (0.88.0);
`@connorhoehn/ui-components` `f9da9fbb1997af4b8f00be28b17ac3d3bb124484` (2.382.0 — the doc-editor agent moved
the pin past 2.380.0 `91d7f281` while this stream was open; 2.380.0 is an ancestor, `dist/pipelines.js` at
2.380.0 was `62a54557…`, at the shipped pin `c7445602…`; the served chunk carrying `data-grouped-list-menu` is
`FilterPopover-_uA0LKR-.js`, confirmed through Vite's `/@fs` path after `tilt trigger frontend-dev`).

### 6.1 The page (`src/components/pipelines/PipelinesPage.tsx`, 1596 → ~640 lines)

- `PipelinesListView` fed by `usePipelineCatalog({ apiBaseUrl: PLATFORM_API_URL, idToken, transport })`, the
  transport being the host's `useWebSocketContextOptional()` handle (`null` when the app has no socket — never
  `undefined`, which would make the library look for its own provider). One `GET /defs?include=rollup` per
  visit; rollups flip on `pipeline:event` frames from `pipeline:all`, no timer, no refetch.
- Honest without WS-B: an entry with `rollup` absent/`null`/sentinel (`lastRunId: ''`) shows the definition
  status ("Published" / "Draft") with no meta; the first rollup to arrive replaces it.
- URL is the state: `?q`, `?group` (`worktype` default, unwritten), `?status` (csv; missing → drafts +
  published, `""` → every status), `?kind`, `?origin`, `?health=failed` ("Has failures"; `attention` still
  parses as the same thing), `?current=<id>` (highlighted row — also set after Duplicate / Import).
  `parseStatusParam` / `parseHealthParam` / `HEALTH_KEYS` / `STATUS_KEYS` kept as exports; `parseGroupParam`,
  `originOf`, `hasFailures`, `toListEntry` added.
- Header: count chip = total entries; "⋯" → Metrics, Dead letters, All runs, Import JSON (hidden labelled
  file input → `importPipelineJSON` → `savePipeline` with `origin.kind: 'import'`); Templates →
  `TemplatesModal` (`origin: { kind: 'template', templateId }`); Start from blank → `NewPipelineModal`
  (`origin.kind: 'blank'`).
- Rows: hover "▶ Open" (▶ only on a published row) → `triggerRun(id, {})` → `/pipelines/:id/runs/:runId`;
  Open → editor; "View run" (a warning/danger pill with a `lastRunId`) → `/pipelines/:id/runs/:lastRunId`.
  "⋯" menu: Open, Run ("Publish first" as the description on a draft), Rename…, Duplicate, Export JSON, then
  Publish (draft only), Archive/Unarchive, Delete (confirm modal). The last group is omitted on a
  `readOnly` (platform-owned) row — there is no stored row to rename, publish, archive or delete.
  Duplicate/Export warm the local cache with `loadPipeline` first, since the catalog read no longer does.
- Filter popover: Status chips (default two active), Kind (`PIPELINE_KIND_ORDER`), Origin
  (`ORIGIN_KINDS`), Runs → "Has failures". `activeFilterCount` counts non-default groups; "Clear" resets all.
- **Composer**: WS-E's `PipelinesComposerDock` (committed `e51d2d31`) is the list's `footer`, built
  inside the page with its `idToken`, the `?current` row as `currentPipeline`, `navigate` for Open / View
  run, `onCreated` → `catalog.refresh()` + `?current=<new id>`, and the Templates / Start-from-blank modals
  for `/template` and `/blank`. `PipelinesPage({ pipelinesComposerSlot })` still overrides it (tests, other
  hosts). The interim card that only looked the part is gone.
- Gone: the table, checkboxes, bulk bar, `hooks/usePipelineHealth.ts`, `PipelineCard.tsx`, their four test
  files (the deletions were staged here and rode into `e51d2d31` when WS-E committed from the shared index;
  same outcome), and the `PipelineCard.tsx` line in `scripts/check-forks.files.allowlist.txt`.

### 6.2 Data plumbing

- `src/types/pipeline.ts`: `workType` / `kind` / `route` / `origin` / `inferred` on `PipelineDefinition`
  (types re-exported from `RM`: `PipelineWorkType`, `PipelineKind`, `PipelineOrigin`, `PipelineRunRollup`…),
  plus `PipelineCatalogListEntry` (= definition + `rollup?` + `readOnly?`).
- `src/types/pipeline-contracts.ts`: `PipelineDefinitionsListResponse`, `PipelineGenerateRequest`
  (`mode: 'draft' | 'run'`, `requestId`), `PipelineGenerateResponse`.
- `persistence/pipelineStorageRemote.ts`: `listPipelinesFullRemote({ includeRollup })` /
  `listPipelinesFull({ includeRollup })` pass `?include=rollup`; the localStorage write-through strips
  `rollup`/`readOnly` (a rollup in the cache would go stale) so a cached list is served with `rollup` absent.
- `persistence/normaliseDefinition.ts`: client half of §2.3 — `inferPipelineKind` (by node types, the
  platform's rules), `workType = KIND_WORK_TYPE[kind]`, `inferPipelineRoute` (topological order via
  `canvas/topologicalNodeOrder.ts`, trigger → command form, approval → "Approval", cap 6 with "… +N").
  Only fills what is missing, so a platform-decorated definition is untouched; an import or cached
  definition still groups offline. `pipelineStorageRemote.test.ts`'s two deep-equality asserts became
  `toMatchObject` for this reason.
- `NewPipelineModal.tsx` (own file) doubles as the Rename modal (`title`, `submitLabel`, `initialName`,
  `testIdPrefix`).

### 6.3 Tests

- `__tests__/PipelinesPage.grouping.test.tsx` (21) + `__tests__/fixtures/pipelineCatalog.ts` (the mockup's
  twelve rows with real rollups, `NOW` fixed): parsers; 5/2/5 groups in order and the header "12"; pills
  "1 of 5 failed · 29m ago" / "Failed · 10h ago" / "Published" / "Draft"; a rollup arriving later flips a
  pill; error banner → Retry → `refresh()`; Open / ▶ Run / View run routes; menu differs for a `readOnly`
  row; Start from blank / Templates open their modals; `?group`, `?q`, `?status`, `?health`, `?current`,
  and the Filter popover writing `?status=`.
- `routesSmoke` / `a11y` updated (socket mock gains `useWebSocketContextOptional`, catalog hook mocked;
  the a11y "seeded" case audits the fixture list — hidden file input needed an `aria-label`).
- `e2e/pipelines-list.spec.ts` (6, all green against Tilt at 1640×960): groups/counts equal the API's
  `?include=rollup` answer, exactly one rollup read and **zero** `/runs` probes on load; a failed last run
  reads "Failed · <rel>" and its View run lands on `/runs/<lastRunId>`; a `pipeline:run:started` +
  `pipeline:run:failed` pair injected through `page.routeWebSocket` flips Published → Running → Failed with
  no `/api/pipelines` request; Group select and Filter write the URL; Rename and Delete reach the server
  (404 after delete); light + dark screenshots (page, row hovered, "⋯" open).
- e2e helpers moved to the new ids: `pipelineCards()` = `pipelines-list-groups-row-*`, new `pipelineRow()`
  and `clickRowMenuItem()`; `new-pipeline-btn` → `pipelines-list-start-blank`, `templates-btn` →
  `pipelines-list-templates`, `pipeline-search` → `pipelines-list-search` across the pipeline specs; the two
  bulk tests in `pipelines.spec.ts` and the mega spec's step 11 now use the row menu.

### 6.4 Screenshots (session scratchpad, not committed)

`/private/tmp/claude-501/-Users-dev-Projects-realtime-examples/6c3b3602-2307-4efd-8427-2169063c15ca/scratchpad/shots/pipelines-list/`
`page.{light,dark}.png`, `row-hover.{light,dark}.png`, `row-menu.{light,dark}.png`. Against the mockup:
group order and counts 5/2/5 match; pills match per state (orange "1 of 5 failed · 35m ago", red
"Failed · 10h ago", green "Published", gray "Draft"); the hovered/current row shows the route line
("/doc → Read → Plan → Approval → Suggestions"); the docked composer card is the page's last row. Differences
that are not this page's: the workspace sidebar is expanded (the mockup shows the collapsed rail — AppLayout);
the seeds' descriptions are longer than the mockup's one-liners (platform copy).

### 6.5 Open

- The app shell's sidebar "Pipelines" panel still issues its own `GET /defs/` (`providers/PipelinesDomainProvider.tsx:97`)
  on every page — two list reads per visit to `/pipelines`. Folding it onto the catalog hook is a
  provider change, not this page's.
- The typecheck is clean for every file here; `tsc -b` still reports the doc-editor agent's in-flight
  `DocumentComposerDock.tsx` / `PresentationComposerDock.tsx` / `DocumentListPage.tsx` (their uncommitted
  work against a newer ui-components than the pin).
- `?health` accepts the old `running|ok|never` values but the popover no longer offers them; a shared link
  with one of those is read as "no run filter".

## 7. WS-F findings (visual verification and seed, 2026-09-23)

Seed `scripts/seed-pipelines-scenario.mjs` (`0aed7945` + this stream), spec `frontend/e2e/pipelines-visual.spec.ts`,
audit surfaces `pipelines-list` / `pipelines-composer` in `scripts/dev/visual-audit.mjs`. How to run them and the
element-by-element comparison with the mockup: `README.md`. What is not this stream's to fix:

- **`chat-agent-loop` is a system row only after a `/agent` run.** `chatCommandRegistry.ts` registers it inside the
  first chat-command run of a pod process (§5.1), so a restarted pod lists eleven system rows, not twelve. The seed
  stores an owner copy when the directory lacks it — not `readOnly`, and it shadows the system row once the pod has
  registered one (`DELETE /api/pipelines/defs/chat-agent-loop` restores it). Closes when PA seeds it statically
  (§5.1's open item on the run label).
- **A definition without `status` is counted but never shown.** `active-now-presentation-agent` (the Active Now
  seed's row) comes back from `GET /defs?include=rollup` with no `status`; the default status filter hides it while
  `count={catalog.entries.length}` counts it, so the chip reads 17 over 16 rows. Either PA's `decorateDefinition`
  defaults `status` (draft), or the host counts the rows shown (the library's default when `count` is omitted) —
  WS-D's e2e pins the chip to the API total, so that is a deliberate change, not a one-liner.
- **Library (`ui-components`), noted, not changed:** the Filter popover is clipped — `PipelinesListView` renders it
  `position: absolute` inside a toolbar row with `overflow: auto`, so it never paints (layout says visible, the
  shot is empty, `elementFromPoint` at its centre hits a row); portal it or drop the row's overflow. Also: `PipelinesListView` has no card-frame option (the mockup's
  border + radius around toolbar and groups); `RichChatComposer` has no `toolbar: 'none'` preset (the mockup's strip
  is attach and "+" only — `compact` is the nearest, four controls); the send button draws its own arrow, so a label
  must not (fixed on the host: "Create draft", not "Create draft →").
- **Shell:** the page must subtract the shell's content padding (`pt-4 pb-6`, 2.5rem) as well as
  `--app-shell-chrome-h` to fill the viewport without scrolling the window. A shell-provided
  `--app-shell-content-pad` (or an `h-full` content box) would make that a library contract instead of a host constant.
  The workspace sidebar showed the expanded panel until another stream's `sidebarSurfaceFor` change in
  `AppLayout` (in flight during this run) gave the route the mockup's rail.
- **Copy:** the system rows' descriptions are the platform's full sentences; the mockup has one-liners. Platform copy.
- **Drift:** the seed back-dates once; "29m ago" reads "47m ago" eighteen minutes later. Re-running keeps what is
  there. A `--rewind` that rewrites the rollup from a new `now` is a 20-line addition if the exact pill matters.

## 8. WS-E as built (`RE frontend/`, 2026-09-23)

The docked composer from §2.4 / §3 WS-E, mounted by WS-D as the list's last row (`acdaecb0`), and what
was measured live. Commits: `e51d2d31` (dock + hook + tests), `a7073746` (network-failure wording);
`cdd7bf8f` (WS-F: single arrow, `toolbar="compact"`) and `da9245cf` (the TS1312 that left the page blank)
touched the dock from the other side. Platform: `b240c01` (CORS allows the `Idempotency-Key` request header —
without it every browser call to `/generate` died in preflight as "Failed to fetch"; curl never saw it).

### 8.1 The card (`src/components/pipelines/PipelinesComposerDock.tsx`)

`FloatingComposerDock` (pinned by the shell) holding `RichChatComposer modeControl="menu"`,
`backdropTone="none"`, `toolbar="compact"`, mode fixed to Agent. Chat and Terminal sit in the `✦ Agent ▾`
menu, off, with the reasons `PIPELINES_CHAT_UNAVAILABLE` ("Pipelines have no conversation to post to —
Agent (⌥2) plans a pipeline from what you type.") and `PIPELINES_TERMINAL_UNAVAILABLE` ("No running loop on
this page — Terminal sends lines to a running agent loop."). Nothing is ever posted as chat from the card.

- **Reference chip** (row 1, right): "All pipelines", or the current row's name when `?current=<id>` is set —
  the page passes `currentPipeline`, and the planner then receives `context: pipeline <id> (<name>)` as a hint
  (the `context` object of §2.4 did not ship in `/generate`; the hint carries the same words).
- **Send option** (the mockup's "Draft only ▾"): a `DropdownMenu` in `submitLead` with checked rows
  `Draft only` (default) / `Create and run`; the primary button reads `Create draft` / `Create and run` (the
  library's send icon draws the arrow — `cdd7bf8f` removed the "→" the label carried, which had doubled it).
  Not the library's `sendOptions` caret: that caret cannot show which option is current, and §4 risk 10 says
  the planner never fires on Enter without a chosen option. Enter sends the selected option.
- **Commands:** `/agent <text>` (same send, prefix stripped), `/template <name>` (argument menu over
  `pipelineTemplates`, pick = open `TemplatesModal`; the modal has no filter prop, so the name is not yet
  applied — open item), `/blank` (opens `NewPipelineModal`). The last two are off with a reason when the page
  passes no handler. "+" in the strip offers the same two; `/ commands` is the library's hint for `commands`.
- **Strip and status line:** while the planner works, `TaskStrip` "Drafting: <instruction> · Planning… n s"
  (one-second ticker, no percentage — there is none) and `working` on the composer. The result is the
  composer's own `status` line: "Draft created · N steps — Open", "Run started · N steps — View run",
  "Published, but the run did not start: <runError> — Open", or the server's reason (409 "Still planning your
  last request", 422 quoting `detail`, a bare `TypeError` from fetch as "The platform could not be reached").
  A fallback plan says "· planned without the model" (the §2.4 rule). For a run, the strip then follows the
  run's phase through `useAgentRunStatus` (the `pipeline:run:<runId>` frames), with Open run.
- **Attachments:** none — `allowAttachments={false}`, so the strip has no paperclip (the mockup's is the one
  visible difference). `/generate` has no file field; a disabled paperclip would promise what it cannot do.

### 8.2 The hook (`src/hooks/useGeneratePipelineDraft.ts`)

Thin wrapper over realtime-modules 0.88.0 `generatePipelineDraft` + `newPipelineDraftRequestId`. One
`requestId` per submission; a resend of the same instruction + action after a failure reuses it (the platform's
Idempotency-Key claim replays the first answer or answers 409 while it is still planning), a new instruction
draws a new one. A second submit while one is in flight is refused before any request (`busy`). `onCreated`
is the page's seam: `catalog.refresh()` + `setParam('current', id)`.

### 8.3 Tests

`src/hooks/__tests__/useGeneratePipelineDraft.test.ts` (12: request id fresh / replayed / per-action, busy
refusal, 409/422/401/TypeError wording, empty and signed-out sends make no request) and
`src/components/pipelines/__tests__/PipelinesComposerDock.test.tsx` (12: modes and reasons, default option and
label flip, Enter sends the selected option with the request id, "Planning… n s" and the busy refusal, run →
strip follows the run, 409/422 keep the draft, `/template` `/blank` and "+" open the modals and never the
planner, signed out). Typecheck clean (`npm run typecheck`).

### 8.4 Live (Tilt, 2026-09-23 15:36–15:43Z, as dev-connor / dev-org, headless Chromium 1640×960)

Script: session scratchpad `ws-e-live.cjs` (shots in `scratchpad/shots/pipelines-composer-*.png`, read back).

- **Card vs mockup (light and dark):** `✦ Agent ▾` + `⌥2`, "All pipelines" chip right, the typed mockup
  sentence at the input's size, strip B · I · link · list · + · `/ commands` · ?, "Draft only ▾",
  "Create draft →" with one arrow. Dock 104..1592 × 113 px (the column's width), `scrollWidth == clientWidth`.
- **Create draft:** typed "Create a pipeline named audit-composer-draft that reviews a document, asks me to
  approve the plan, then suggests edits." → 33 s → status "Draft created · 2 steps — Open"; requests during
  the click: `POST /defs/generate` then one `GET /defs?include=rollup` (the `onCreated` refresh — the catalog
  hook merges run frames, not new definitions, so the row arrives by that one refetch, no reload); the URL took
  `?current=agent-create-pipeline-named-audit-composer-draft-kffn1k`, the row is highlighted with "▶ Open", and
  the reference chip switched to that row's name. Open landed on `/pipelines/agent-…-kffn1k` (the editor).
- **Create and run:** "Create and run" picked from the select (button flips to "Create and run →"), typed
  "Create a pipeline named audit-composer-run that summarises a short note and posts one line about it." →
  30 s → status "Run started · 4 steps — View run"; the strip read "Running: Create a pipeline named
  audit-composer-run that… · agent:s1 · Open run" (the run's first step, from the `pipeline:run:<runId>`
  frames); View run landed on `/pipelines/agent-create-pipeline-named-audit-composer-run-azwfvl/runs/
  ed8b3b25-7324-438c-84db-5f07260e317d`; zero console errors. An earlier attempt (15:43Z) shows the failure
  mode worth knowing: the platform answered in 37 s (`agent-…-audit-composer-run-ryl80q`, `published` v1,
  run `433e003a-…`, rollup `lastRunStatus: running · runCount 1`) while the browser saw
  `ERR_CONNECTION_REFUSED` — a replica was SIGTERMed by another agent's `platform-api/src` save mid-request
  and the `:13001` forward switched pods — so the status line said "The platform could not be reached"
  although the work was done. That is the case the per-submission `requestId` exists for: the same words
  sent again replay the stored 200 instead of planning a second pipeline.
- **Created ids (kept, not deleted):** drafts `agent-create-pipeline-named-audit-composer-draft-{swm2j4,
  bymc9g, 0upwe1, kffn1k}`, `agent-create-pipeline-named-audit-curl-probe-i38np4` (curl), earlier smoke
  drafts `agent-create-pipeline-reviews-document-{ch69s5, znxvno, 2k8ki5}`; published + run
  `agent-create-pipeline-named-audit-composer-run-{ryl80q, azwfvl}`.

### 8.5 Open

- The mockup's paperclip: `/generate` takes no file, so the strip has none. A 30-line version existed in the
  dock's working tree (text/markdown/JSON/CSV/YAML → first 4,000 chars as a `hints` entry, anything else refused
  with the reason) and was reverted to avoid a collision with WS-F's edit; re-add it with WS-B's agreement.
- `/template <name>` opens the modal unfiltered (`TemplatesModal` has no query prop).
- The typed instruction is dropped on a successful send (the library clears the draft); on a network failure it
  stays. A replay-on-reload (the same requestId across a page refresh) would need the key persisted — not done.
- A run started from the card shows the run's phase in the strip only while the card is mounted; leaving the
  page loses the strip (the row's pill carries on).
- The planner is 30–40 s per click on the CLI-backed client; the strip's seconds are the only feedback.
