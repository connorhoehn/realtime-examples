# Documents editor handoff — review and work breakdown

Reviewed 2026-09-22 against the Codex handoff at
`~/Documents/Codex/2026-09-19/goal-image-1-so-there-is/outputs/editor-handoff.md`
(prototypes `presentation-editor-handoff-preview.html#presentation`,
`document-editor-handoff-preview.html`; React source in `work/documents-preview/App.tsx`
+ `style.css`). Read-only review; nothing else in any repo was changed.

Screenshots (prototype exercised in Chrome, live app just looked at):
`/private/tmp/claude-501/-Users-dev-Projects-realtime-examples/4f64f531-77c6-42aa-b833-1be58cb67579/scratchpad/handoff/`
`01-proto-presentation.jpg` … `08-proto-page-editor.jpg` (prototype: filmstrip, Activity/Details
tabs, pause/resume, row ⋯ menu, More context, Option-1/2/3, `>` → Terminal, `/run` → Agent),
`09-live-documents-list.jpg`, `10-live-presentation-editor-audit-deck-2355.jpg`,
`11-live-page-document-editor.jpg`.

Pins at review time: ui-components **2.361.1** (`6c52b764`), realtime-modules **0.79.2**
(`e49c531`), platform-api deck routes at `src/routes/deck.ts`.

---

## 1. Verdict

The handoff asks for one Documents workspace with five columns — icon rail, Documents nav,
project explorer, editor pane, right workbench — where the *editor pane* swaps between a
page editor and a presentation editor while the explorer, workbench and a floating
Chat/Agent/Terminal composer stay put. It is a **layout and chrome** handoff: the prototype
demonstrates selection, tabs, composer modes and pause/resume with no data behind them.

Today's app is roughly **half-way there, unevenly**:

- The **page editor is close**: toolbar, white page on gray, ruler, save state, comments,
  version history and activity all exist (screenshot 11). It lacks the Editor/Comments/
  Versions/History tab row, the floating composer + task strip, and the static workbench.
- The **presentation editor is functionally ahead but visually behind**: it already has a
  real agent box on `/api/deck/revise` with slide/deck scope, sources chips, revisions and
  `.pptx` export (screenshot 10) — none of which the prototype has. But its rail is a list
  of 72×44 rows, the stage is not 16:9, speaker notes are a form field, there is no
  toolbar, no per-slide `Generating…`, and no Present button.
- The **shell is the biggest gap**: no shared `EditorShell`, no workbench (task card /
  comments / activity / details), no task strip, no hover-revealed row metadata, no
  version/rename/move/details row menu, and the Chat/Agent/Terminal composer with modes
  exists only on `/social/chat` (`MessagesPage.tsx:2969-3008`).

Nothing here requires new backend capability to reach parity with the prototype; three
backend items (streaming/`generating` signal, field-level revise target, agent-loop
pause/resume) are needed to make the prototype's *promises* true rather than faked.

Prototype quality notes (do not copy as-is): filmstrip thumbs have no `onClick`
(`App.tsx:74`) so selection is not actually demonstrated; the row popover is a `<div>` of
buttons with no `role="menu"`/keyboard handling (`App.tsx:62`); the composer `role="tablist"`
has buttons without `role="tab"` (`App.tsx:76`); `Mark` and the slide chart use inline
`style={{}}` (`App.tsx:20,74`) and 86 lines of hand-rolled CSS. All of that is banned by
`~/.claude/CLAUDE.md` and `CLAUDE.md:57-62` — the library is the target, not the prototype's
markup.

---

## 2. Gap table

Paths: **lib** = `/Users/dev/Projects/ui-components/src/components/`,
**host** = `/Users/dev/Projects/realtime-examples/frontend/src/`,
**platform** = `/Users/dev/Projects/platform-api/src/`,
**rtm** = `/Users/dev/Projects/realtime-modules/src/client/`.

| # | Handoff requirement | Current state (evidence) | Gap | Layer |
|---|---|---|---|---|
| S1 | Shared shell: keep top nav + Documents nav; editor surface swaps per file kind | `AppLayout` → `AppShell` (host `components/AppLayout.tsx:641`); `DocumentExplorerRoute` frames `/documents/*` (host `app/App.tsx:624-678`); `DocumentEditorRoute` branches on `type==='presentation'` to `PresentationDocumentPage` else `DocumentEditorPage` (`App.tsx:1146-1162`) — two unrelated pages, no shared editor chrome | Need an `EditorShell` (crumb, title row with star/status pill/collaborators/save state, head actions, Editor/Comments/Versions/History tabs, toolbar slot, surface slot, floating footer slot) that both pages render inside | lib (new) + host |
| S2 | Explorer with hover-only metadata and row ⋯ (version, rename, move, details) | `DocumentExplorer` uses `ExplorerLayout` + `TreeView` (host `doc-editor/explorer/DocumentExplorer.tsx:85-109`); row menu on hover = Open / Open in new tab / Copy link / Share to… (`:554-583`); `TreeView.meta` always visible (lib `shared/TreeView.tsx:273`), row actions only via `renderTrailing` (`:73`); rename is explicitly not offered (host `DocumentListPage.tsx:21-24`); move exists via `updateDocumentMeta` drag (`DocumentExplorer.tsx:456-479`) | `TreeView` needs `hoverMeta` + built-in `rowMenu` (DropdownMenu, keyboard, `role=menu`); explorer needs version (`vN` from revisions), Rename (needs a title-update call — verify platform), Move (reuse `updateDocumentMeta`), View details (opens workbench Details tab) | lib + host (+ platform if no rename route) |
| S3 | Static right workbench: current agent task, comments, activity, file details | `ContextColumn` exists (lib `layout/ContextColumn.tsx:82`) and the explorer registers page panels + an Activity feed into it (host `DocumentExplorer.tsx:711-761`); no `Workbench`, `TaskCard`, `TaskStrip`, `DetailsPanel` components anywhere in lib; run cards exist for chat (`social/AgentRunCard.tsx:144`); `ProgressBar` exists (`shared/ProgressBar.tsx:51`); `Tabs` exists (`shared/Tabs.tsx:100`) | Need `Workbench` composite (header with kind mark + title + close; `AgentTaskCard`; `Tabs` Comments/Activity/Details; `MoreContext` disclosure; footer actions) rendered inside `ContextColumn`; "static" = open by default at ≥2xl per `ExplorerLayout` rules (lib `layout/ExplorerLayout.tsx:21-25`) | lib (new) + host |
| S4 | Compact composer with Chat/Agent/Terminal, Option-1/2/3, `>` → Terminal, `/run` → Agent | `RichChatComposer` has `ComposerMode` (lib `social/RichChatComposer.tsx:134`), controlled `mode`/`onModeChange`/`fixedMode` (`:305-329`), `onShellCommand` (`:355`), `sendOptions`, `hints`; mode switch is a segmented `Tabs` (three large tabs — exactly what the brief says not to do); no Alt+digit handling (only `compute/components/ComputeDock.tsx:85`); no `/run` or `>` prefix detection; no model/skill picker; host uses modes only in `pages/MessagesPage.tsx:2969-3008`, deck composer is `fixedMode="agent"` (`presentation/PresentationAgentComposer.tsx`) | Add to `RichChatComposer`: `modeControl="compact"` (label + 1/2/3 + kbd), `modeShortcuts` (Option-1/2/3, scoped to the composer's shell not `window`), `modeTriggers` (`>` and `/run` prefixes), `submitLead` slot (model/skill picker). Host: wire modes on both editors | lib + host |
| P1 | Page editor: existing title/header + save state | `DocumentHeader` wraps lib `WorkspaceDocumentHeader` (lib `doc-editor/WorkspaceDocumentHeader.tsx:23`), `saveState` wired at host `DocumentEditorPage.tsx:2203-2207`, `DocumentSaveStatus` (lib `doc-editor/DocumentSaveStatus.tsx:4`) | None functionally; header moves inside `EditorShell` and gains the tab row | host |
| P2 | Formatting toolbar: undo/redo, styles, font, size, inline, lists, links, inserts | `DocumentToolbar` has all of it (lib `doc-editor/DocumentToolbar.tsx:34`; screenshot 11) | None | — |
| P3 | White page on neutral gray with ruler | `CanvasDocumentView` (lib `doc-editor/CanvasDocumentView.tsx:200-207`), `DocumentRuler` (`doc-editor/DocumentRuler.tsx:45`), used by host `canvas/CanvasDocumentPane.tsx:29-58` | None | — |
| P4 | Chat/agent composer floats at the bottom of the editor, does not replace the canvas | `DocumentChatPanel` is a side panel with commands only, no modes (host `DocumentChatPanel.tsx:915`); nothing floats over the page | Need `FloatingComposerDock` (task strip + composer overlay, bottom gradient, respects page padding) | lib (new) + host |
| P5 | Compact task strip immediately above the composer | Nothing; agent progress lives in `ChatLabShell` steps/`DotMeter` (lib `social/ChatLabShell.tsx:98-123`) and `ChatLabPill` (`:580`); no pause/resume anywhere (`onStop` only, `:112,401-406`) | Need `TaskStrip` (label · %, `ProgressBar`, pause/resume, dismiss); a run-status source (rtm `pipelines/usePipelineRunStatus.ts:810` phases; no pause) | lib (new) + host + platform/rtm for pause |
| D1 | Slide filmstrip on the left | Rail of `SlideRow` (72×44 thumbnail, number, title, uncited/changed markers, up/down/dup/delete) (lib `presentation/PresentationEditor.tsx:665-738`, `SlideRow.tsx:26,125`); selection is slide-level `selectedId` (`:236`); ←/→/Home/End (`:379-409`); DnD reorder via `SortableSlideList` | Restyle as 16:9 numbered thumbs with a dashed "Add slide" at the end; keep reorder/dup/delete behind row hover/menu | lib |
| D2 | Centered 16:9 canvas with speaker notes below | Stage is `min-h-[14rem]` scaled `<img>` of server SVG (`PresentationEditor.tsx:743`); `PresentationView` already has a real `aspect-[16/9]` frame (lib `doc-editor/PresentationView.tsx:233-240`); notes are a `SlideForm` textarea "Speaker notes" (`presentation/SlideForm.tsx:443-452`) bound to `DeckSlide.notes` (platform `deck/DeckSpec.ts:55`, 2000 chars) | Lift the 16:9 frame into a `SlideStage`; add `SpeakerNotes` pane under it bound to `notes`; `SlideForm` stays inside the "Edit slide details" disclosure | lib |
| D3 | Toolbar: new slide, layout, theme, formatting, inserts, Present | Add slide + Layout `Select` in rail (`:679-708`), Theme `Select` in title row (`:594-601`), "Open in presentation view" button (`:520-557`); `PresentationDocumentPage` presents via local `reading` state (host `PresentationDocumentPage.tsx:57,150-166`); no `/present` route; no formatting buttons — DeckSpec fields are plain strings, layouts are typed (`DeckSpec.ts:16`) | Need `SlidesToolbar`: New slide (primary), Layout menu, Theme menu, undo/redo, inserts (chart/quote/image/two-column = layout changes), Present → `onOpenPresentationView`. **Inline B/I/font cannot apply** to a DeckSpec (see §3.4) — show layout/theme/inserts only | lib + host |
| D4 | Agent-generated slides appear in the filmstrip with a restrained `Generating…` state | Only whole-preview `'loading'`/error (`PresentationEditor.tsx:486-499`); `PresentationView.pending` has `generating`/`failed` for the *deck* (`PresentationView.tsx:81,157`); `/api/deck/revise` is request/response, 45 s timeout, no streaming (platform `deck/deckRevise.ts:36`, `routes/deck.ts:105`); no status event for a slide (only pipeline `pipeline:step:deck:produced`, platform `deck/DeckStepHandler.ts:174`) | Add `generatingSlideIds`/placeholder slide to the filmstrip; host marks the targeted slide (or an appended placeholder for "create a slide") pending while `reviseDeck` is in flight; real progress needs a platform signal (§3.1) | lib + host (+ platform for real progress) |
| D5 | Chat/agents reference the selected slide, create a slide, revise selected elements, generate a whole deck from grounded files | `onInstruct(instruction, {scope:'slide'|'deck', slideId})` (`PresentationEditor.tsx:194`); host `reviseDeck` sends whole spec + `slideId?` + `sources` (host `doc-editor/deckApi.ts:158-183`); `POST /api/deck/revise {spec, instruction, slideId?, sources?}` grounded in cited/named documents and transcripts, result validated, may cite only what it was given (platform `deck/deckRevise.ts:289-368`); whole-deck generation = `POST /api/deck/fixture {from:{documentId|recordingId}}` (platform `routes/deck.ts:59`); **no element ids below the slide** (`DeckSpec.ts:45-57`) | "Reference selected slide" and "revise whole deck" exist. "Create a slide" = deck-scope instruction (works, but no placeholder). "Revise selected elements" needs a `target` field (§3.4). "Generate a complete deck" from the editor needs a host action on `/deck/fixture` + sources picker | host + platform (target field) |
| D6 | Reuse Button, IconButton, Avatar, SearchInput | Prototype `shared.ts` imports them from lib; lib has them (`ui/Button.tsx:22`, `ui/IconButton.tsx:13`, `shared/Avatar.tsx:94`, `shared/SearchInput.tsx:14`) plus `PresenceAvatars` (`shared/PresenceAvatars.tsx:62`), `Breadcrumbs` (`shared/Breadcrumbs.tsx:36`), `DropdownMenu` (`shared/DropdownMenu.tsx:92`), `SegmentedControl` | None; also use `PresenceAvatars` for the collaborator stack (needs `usePresence('presentation:<id>')`, absent today — NFR §9) | host (+ rtm hook already exists) |
| D7 | Page and presentation as editor variants under one file model | One `documents` table, `type` field; presentation content is a DeckSpec stored per revision (platform `deck/presentationDocuments.ts:38,251`); page content is a Y.Doc via `useYjsDoc`/`GatewayProvider` (host `hooks/useCollaborativeDoc.ts:16,128`); prototype's "Page / Slides" switch flips the *same* file | Keep two document types; the switch is a conflict (§3.5) | host |
| D8 | Keyboard access, focus states, labels, roles | Lib primitives are ARIA-complete (`TreeView` WAI-ARIA, `Tabs`, `DropdownMenu`); prototype itself is weaker (see §1) | Verify with the acceptance checks in §4; do not port prototype markup | — |

---

## 3. Conflicts with current decisions and constraints

### 3.1 "Do not introduce backend behavior in this pass" vs the real `/api/deck/revise`
The brief's prototype fakes a 45 % run. We already have a real agent path (README items
56–57: `d23a520`, library 2.361.x) that is grounded, validated and returns
`changedSlideIds`. **Resolution:** wire the UI to the real thing and never render a
fabricated percentage. In this pass the task strip/task card show *phase* only
(`Starting → Editing slide 4 → Done/Failed`) from the in-flight `reviseDeck` promise; the
percentage and `Started 2m ago` arrive only when a run-status source exists (WS5). The
`Generating…` thumb is optimistic host state keyed on the request, cleared on
response/timeout (45 s, `deckRevise.ts:36`).

### 3.2 Every slide must cite a source
`validateSources` requires 1–10 `DeckSource`s per slide (platform `DeckSpec.ts:328-352`);
preview refuses uncited specs (library 2.360, README item 55). The prototype's `+ New slide`
and `+ Add slide` create bare slides. **Resolution:** keep the existing "uncited" marker and
"Add a source to preview this slide" behavior; a hand-added slide is allowed in the editor
but blocks `Save as vN` until cited (`canSaveDeck`, lib `presentation/deckSpec.ts`). An
agent-created slide always arrives cited because revise output is validated.

### 3.3 Speaker notes — not a conflict
`DeckSlide.notes` already exists (platform `DeckSpec.ts:55`, capped 2000 chars, written
into the `.pptx` notes with sources appended, `deck/renderPptx.ts:37`). Move it from the
form to a pane under the stage; no schema change.

### 3.4 Element-level selection vs a slide-level, typed-layout spec
DeckSpec slides have an id; bullets/columns/series/quote are plain strings with no ids
(`DeckSpec.ts:45-57`); layouts are typed (`:16`), unknown keys rejected (`:88-96`). The
prototype's inline B/I/font/size buttons and "revise selected elements" assume a freeform
canvas. **Resolution:** (a) selection stays slide-level in the filmstrip; (b) add an
optional `target` to revise — `{ field: 'title'|'eyebrow'|'bullets'|'columns'|'chart'|'quote'|'notes', index? }`
— so "revise the third bullet" is addressable without inventing element ids; (c) the
slides toolbar exposes layout, theme, inserts (layout changes), undo/redo and Present, and
**omits** inline formatting until DeckSpec carries rich text. Say so in the UI rather than
show dead buttons.

### 3.5 The "Page / Slides" switch on one file
The prototype flips a single title between "Release plan" and "Sprint review". Our deck is
a separate `presentation` document derived from a page/recording via `/deck/fixture`
(README items 52–57). **Resolution:** drop the switch. Express derivation as explorer
**lineage** (the prototype already draws it under "Release plan") and, in the workbench
Details tab, "Built from: Release plan v2, Planning sync transcript". "Generate a deck from
this page" becomes an agent action on the page editor, not a toggle.

### 3.6 Static workbench vs the existing collapsible `ContextColumn`
The explorer already owns a right column with registered panels and persisted state
(host `DocumentExplorer.tsx:648-761`). **Resolution:** the workbench is *content* inside
`ContextColumn`, open by default at ≥2xl and stacked below the pane at xl per
`ExplorerLayout` (lib `layout/ExplorerLayout.tsx:21-25`). Do not add a second right rail.

### 3.7 Pause / resume with no backend
No route pauses an agent loop; `ChatLabShell` has `onStop` only (lib `ChatLabShell.tsx:112`),
`usePipelineRunStatus` exposes `awaiting_approval` but no pause (rtm
`pipelines/usePipelineRunStatus.ts:33`). **Resolution:** ship the strip with **Stop** and
**Open run** in v1 (same contract as ChatLabShell); add `POST /api/agent-loops/:runId/pause|resume`
and a `useAgentLoopRun` hook in WS5, then flip the button. Never show a pause control that
does nothing.

### 3.8 Comments / Activity for presentations
Page documents have `SectionComments`, `VersionHistoryPanel`, `ActivityFeed` (host
`DocumentEditorPage.tsx:2726,2801-2817`). Presentations have revisions but no comment store
and no presence (NFR §9). **Resolution:** Comments tab renders the page's existing comment
threads for pages and an `EmptyState` for decks; Activity uses `useActivity('document:<id>')`
(rtm `useActivity.ts:77`); Details = type, revisions (`GET …/revisions`), sources, owner.
Deck comments are out of scope for this pass.

### 3.9 Terminal mode inside an editor
On `/social/chat`, terminal mode is only allowed when an instructable loop is running
(`MessagesPage.tsx:3007`; `sendShellCommand` → `POST /api/agent-loops/:runId/instruct`).
**Resolution:** same rule in both editors: `>`/Option-3 switch to Terminal only when the
workbench's current task is an instructable run; otherwise the composer shows the hint
"Start an agent task first" and stays in Chat.

### 3.10 Concurrent saves and presence (NFR §6 P0, §9 P1)
A shell that shows collaborator avatars implies co-editing; revision append is
unconditional today (`v{len+1}`), so two saves lose one. **Resolution:** WS5 does the
conditional write + idempotency key before WS3 shows other people's avatars on the deck.

### 3.11 Prototype markup vs the library rule
The prototype is hand-rolled (inline `style={{}}` at `App.tsx:20,74`; 86 lines of CSS with
`!important`). `CLAUDE.md:57-62` bans this in the host. **Resolution:** every new surface is
a library composite first (WS0), then consumed; the host adds zero CSS.

---

## 4. Work breakdown

Ordering: **WS0 and WS5 first, in parallel** (no shared files). WS1, WS2, WS3 start once WS0
has a committed `dist/` + SHA (they can develop against a library branch and re-pin; check
the four-step ship rule in `CLAUDE.md`). **WS4 last** (needs WS0's composer props and WS5's
run hook). File ownership below is exclusive; anything not listed is read-only for that
stream.

### WS0 — Library foundation (ui-components)  ·  no dependencies
**Goal:** ship every primitive the other streams need, with tests and stories, in one
minor release (2.362.0).

Add:
- `layout/Workbench.tsx` (+ `AgentTaskCard.tsx`, `MoreContextDisclosure.tsx`): header
  (kind mark, title, close `IconButton`), task card (title, status `Badge`, description,
  `ProgressBar`, started/percent line, actions), `Tabs` (`variant="underline"`,
  `stretch`) with slot children, footer actions. Export from `layout/index.ts` and root.
- `shared/TaskStrip.tsx`: label · percent, `ProgressBar`, `onPause/onResume/onStop/onDismiss`
  (render only the buttons whose handlers are passed), `status` phase. Export from `./shared`.
- `doc-editor/EditorShell.tsx`: props `breadcrumbs`, `title` (with `InlineEditableText`),
  `starred/onStar`, `statusPill`, `participants` (`PresenceAvatars`), `saveState`
  (`DocumentSaveStatus`), `headActions`, `tabs` (Editor/Comments/Versions/History with
  badges), `toolbar`, `children` (surface), `footer` (dock). Export from `./doc-editor`.
- `doc-editor/FloatingComposerDock.tsx`: absolutely positioned bottom overlay with the
  gradient fade, `maxWidth`, slots `strip` + `composer`; sets a `--dock-height` custom
  property the surface pads by. Export from `./doc-editor`.
- `shared/TreeView.tsx`: add `hoverMeta?: string` on `TreeNode` (visible on `group-hover`/
  `focus-within`) and `rowMenu?: (node) => DropdownMenuSection[]` rendering a ⋯
  `DropdownMenu` with `role="menu"`, opens on `Shift+F10`/context-menu key. Add
  `shared/FileKindMark.tsx` (page/presentation/recording/diagram glyph with tone tokens).
- `social/RichChatComposer.tsx`: `modeControl?: 'tabs'|'compact'` (compact = mode label +
  1/2/3 + `<kbd>⌥n</kbd>`), `modeShortcuts?: boolean` (Option-1/2/3 bound on the composer
  root, `altKey` + digit, preventDefault), `modeTriggers?: { terminalPrefix?: string;
  agentPrefix?: string }` (default `>` and `/run`, consumed on match, mode flips, draft
  cleared), `submitLead?: ReactNode` (model/skill picker slot), per-mode `submitLabel`.
  Keep `fixedMode` behavior for existing hosts.
- `doc-editor/presentation/`: **no changes in WS0** (owned by WS3).

**Acceptance:** Storybook stories for Workbench, TaskStrip, EditorShell (both variants),
FloatingComposerDock, TreeView with hover meta + row menu, RichChatComposer compact.
Vitest: Option-1/2/3 flips mode and does not fire when focus is outside the composer;
typing `>` in chat mode yields terminal mode with an empty draft; `/run` yields agent
mode; row menu is reachable by keyboard and announces `menu`/`menuitem`. `npm run build`,
commit `dist/`, tag, note in CHANGELOG under 2.362.0. Screenshot of each story matches the
prototype's proportions (composer ≤ 120px tall, strip 30px).

**Owns:** `ui-components/src/components/{layout/Workbench*.tsx, shared/TaskStrip.tsx,
shared/TreeView.tsx, shared/FileKindMark.tsx, doc-editor/EditorShell.tsx,
doc-editor/FloatingComposerDock.tsx, social/RichChatComposer.tsx}`, the barrels
`layout/index.ts`, `shared/index.ts`, `doc-editor/index.ts`, `src/index.ts`, `CHANGELOG.md`,
`package.json`, `dist/`.
**Conflicts:** WS3 also edits `doc-editor/index.ts` (adds exports) — WS3 appends after WS0
lands. WS4 must not touch `RichChatComposer.tsx`; it consumes props only.

### WS5 — Platform + realtime-modules  ·  no dependencies (runs beside WS0)
**Goal:** make the three faked behaviors real: a generating signal, field-level revise
targets, and pause/resume; and close the concurrent-save P0.

- `platform-api/src/deck/DeckSpec.ts` + `deckRevise.ts` + `routes/deck.ts`: accept
  `target?: { field, index? }` on `/api/deck/revise` (validate field exists on the slide's
  layout; prompt scopes to that field; response unchanged). Keep `slideId` semantics.
- `platform-api/src/routes/deck.ts`: emit `deck:revise:started|completed|failed`
  `{documentId, slideId?, requestId}` on the existing Redis relay
  (`pipeline/event-redis-relay.ts` pattern) so a second tab / the workbench sees
  `Generating…`; also `presentation.revision.created` on save (NFR §12).
- `platform-api/src/routes/documentRevisions.ts`: conditional append
  (`size(revisions)=:n`) + `Idempotency-Key` header (NFR §6).
- `platform-api` agent loops: `POST /api/agent-loops/:runId/pause` and `/resume`
  (phase `paused`), surfaced on the existing run snapshot.
- `realtime-modules/src/client/useAgentLoopRun.ts` (new; export from `client/index.ts`):
  `{ status, phase, steps, startedAt, percent?, pause(), resume(), stop() }` over the
  `pipeline:event` frames + snapshot, reusing `usePipelineRunStatus` internals. Add
  `useDeckReviseStatus(documentId)` for the relay events above.

**Acceptance:** platform tests in `src/deck/__tests__/deckRevise.test.ts` for `target`
(bullets index 2 changes only that bullet; invalid field → 400); a revise emits
started/completed on the relay (test with the fake relay); two concurrent saves → one 409;
pause then resume → phases `paused → running`. rtm: hook tests with a fake socket. Bump rtm
to 0.80.0 and note the SHA for WS4.

**Owns:** `platform-api/src/deck/{DeckSpec.ts, deckRevise.ts}`, `src/routes/deck.ts`,
`src/routes/documentRevisions.ts`, the agent-loops route file, `src/deck/__tests__/*`;
`realtime-modules/src/client/{useAgentLoopRun.ts, useDeckReviseStatus.ts, index.ts}`,
`package.json`.
**Conflicts:** none in the frontend. WS3 mirrors `DeckSpec.ts` into
`ui-components/src/components/doc-editor/presentation/deckSpec.ts` only *after* WS5 lands
the `target` type (it's a copy, header lines 1-13).

### WS1 — Shared shell + explorer (host)  ·  depends on WS0
**Goal:** every `/documents/:id` renders inside `EditorShell` + `Workbench`, and the
explorer rows behave like the handoff.

- `frontend/src/app/App.tsx` `DocumentEditorRoute` (`:1087-1178`): build the shared
  props (breadcrumbs from folder/type, title, participants, save state, tabs state in the
  URL `?tab=editor|comments|versions|history`) and pass them into both pages; register the
  Workbench into the explorer's `ContextColumn` (replaces the loose Activity feed at
  `DocumentExplorer.tsx:711-761`).
- `frontend/src/components/doc-editor/explorer/DocumentExplorer.tsx`: `TreeNode.hoverMeta`
  = `vN` (from the list's revision chip data, `DocumentListPage.tsx:901-905` pattern —
  batch it, do not add per-row `GET /revisions`); `rowMenu` = Version (opens Versions tab),
  Rename (inline via `InlineEditableText`; if no title-update route exists, stub behind a
  feature flag and file it), Move (reuse `updateDocumentMeta`), View details (Details
  tab). Remove the hand-rolled `<span>` action wrapper at `:558`.
- `frontend/src/components/doc-editor/explorer/DocumentWorkbench.tsx` (new): binds
  `Workbench` to data — task card from `useAgentLoopRun` (WS5) or hidden when none;
  Comments = page comment threads / `EmptyState` for decks; Activity =
  `useActivity('document:<id>')`; Details = type, owner, revisions, sources, lineage.
- `frontend/src/components/doc-editor/DocumentListPage.tsx`: row menu parity (Version /
  Rename / Move / Details) so the two surfaces agree.

**Acceptance:** Playwright: open a page and a deck — both show breadcrumb, title,
Editor/Comments/Versions/History tabs, and the workbench with three tabs; hovering
"audit-deck-2355" reveals `v4` and a ⋯; ⋯ opens a `role=menu` with the four items; `View
details` switches the workbench to Details showing `4 revisions`. Zero `style=` in touched
files (`grep -c "style={{"`).

**Owns:** `frontend/src/app/App.tsx` (only `DocumentEditorRoute` + the explorer route),
`frontend/src/components/doc-editor/explorer/*`, `DocumentListPage.tsx`,
`DocumentWorkbench.tsx` (new).
**Conflicts:** WS2 and WS3 receive shell props through a typed `EditorShellBinding` that
WS1 defines in `frontend/src/components/doc-editor/editorShellBinding.ts` (WS1 creates it
first, in its first commit, so WS2/WS3 can import it). Neither WS2 nor WS3 edits `App.tsx`.

### WS2 — Page editor variant (host)  ·  depends on WS0, WS1's binding file
**Goal:** `DocumentEditorPage` renders inside `EditorShell` with the floating composer and
task strip, keeping `DocumentToolbar`/`CanvasDocumentView`/`DocumentRuler` as they are.

- `frontend/src/components/doc-editor/DocumentEditorPage.tsx`: header → `EditorShell`
  (keep `WorkspaceDocumentHeader` menu items as `headActions`); tabs: Comments →
  `SectionComments`/gutter, Versions → `VersionHistoryPanel` (drop the `?history=1`
  drawer entry at `:634` in favor of the tab), History → `ActivityFeed`; footer →
  `FloatingComposerDock` with `TaskStrip` + `RichChatComposer` (`modeControl="compact"`,
  `modeShortcuts`, `modeTriggers`); page surface pads by `--dock-height`.
- `frontend/src/components/doc-editor/DocumentHeader.tsx`: becomes a thin adapter or is
  deleted.
- `frontend/src/components/doc-editor/DocumentChatPanel.tsx`: its commands feed the
  dock's chat mode (`/agent` via `chat/commands/index.ts:58`); agent mode = "generate a
  deck from this page" → `POST /api/deck/fixture {from:{documentId}}` then navigate to
  the new presentation (this is the replacement for the prototype's Page/Slides switch).
- `frontend/src/components/doc-editor/canvas/CanvasDocumentPane.tsx`: bottom padding only.

**Acceptance:** Playwright on `a3d00891-…?type=page`: toolbar, ruler and white page
unchanged (pixel-compare against screenshot 11 above the dock); dock visible at the bottom
with mode label "Chat · ⌥1"; Option-2 → "Agent", typing `>` → "Terminal" only when a run is
attached, else hint; Comments tab shows existing threads; Versions tab lists versions; no
regression in `useCollaborativeDoc` (existing tests).

**Owns:** `DocumentEditorPage.tsx`, `DocumentHeader.tsx`, `DocumentChatPanel.tsx`,
`canvas/CanvasDocumentPane.tsx`, `hooks/useSidebarPanels.ts`.
**Conflicts:** none with WS3 (different pages). Shares the `editorShellBinding.ts` type
with WS1 (read-only).

### WS3 — Presentation editor surface (library + host)  ·  depends on WS0
**Goal:** filmstrip, 16:9 stage, speaker-notes pane, slides toolbar, per-slide
`Generating…`, Present — inside the same shell.

Library (`ui-components/src/components/doc-editor/presentation/`):
- `Filmstrip.tsx` (new, replaces the rail at `PresentationEditor.tsx:665-738`): numbered
  16:9 thumbs from the preview SVGs, `selectedId`, `generatingIds`, `uncitedIds`,
  `changedIds`, hover ⋯ (duplicate/delete/move via `DropdownMenu`), keyboard as today,
  DnD via existing `SortableSlideList`, dashed "Add slide" at the end.
- `SlideStage.tsx` (new): lift `PresentationView`'s `aspect-[16/9]` frame
  (`PresentationView.tsx:233-240`); shows the selected SVG, `generating` overlay, and
  the existing "Add a source to preview this slide" state.
- `SpeakerNotes.tsx` (new): pane under the stage bound to `slide.notes` (2000-char cap,
  counter), replaces the textarea at `SlideForm.tsx:443-452`.
- `SlidesToolbar.tsx` (new): New slide (primary), Layout menu, Theme menu, undo/redo
  (wrap existing `undoSpec`), Inserts (chart/quote/image/two-column → layout change),
  spacer, Present → `onOpenPresentationView`. No inline formatting (§3.4).
- `PresentationEditor.tsx`: compose the above; new props `generatingSlideIds?`,
  `toolbarExtras?`; remove the in-editor title/theme row when hosted in `EditorShell`
  (`hideHeader` prop) — the shell owns title/subtitle/theme. Keep `onInstruct` contract.
- `deckSpec.ts`: mirror WS5's `target` type once it lands.
- Export the new pieces from `presentation/index.ts` and `doc-editor/index.ts`.

Host:
- `frontend/src/components/doc-editor/PresentationDocumentPage.tsx` and
  `PresentationEditorPage.tsx`: render inside `EditorShell` (props from WS1's binding);
  Present = existing `reading` state, now also a `/documents/:id?present=1` URL; wire
  `usePresence('presentation:<id>')` → `PresenceAvatars` in the shell (only after WS5's
  conditional save lands); `sources` no longer `[]` at `PresentationDocumentPage.tsx:160`.

**Acceptance:** Vitest for Filmstrip (selection, keyboard, generating state renders the
label and `aria-busy`), SlideStage aspect ratio, SpeakerNotes cap. Playwright on
`6cdfcbaf-…`: left filmstrip with five numbered 16:9 thumbs, centered 16:9 stage, notes
pane below reading the slide's `notes`, toolbar with New slide/Layout/Theme/Present; press
Present → full presentation view; header shows revisions v1–v4 and Save as v5 still work;
`.pptx` download unchanged.

**Owns:** `ui-components/src/components/doc-editor/presentation/*` and its
`index.ts`, the presentation lines of `doc-editor/index.ts` (append only, after WS0);
host `PresentationDocumentPage.tsx`, `PresentationEditorPage.tsx` (layout and shell only —
the agent handlers are WS4's), `presentationDocument.ts`.
**Conflicts:** WS4 also needs `PresentationEditorPage.tsx`. Split: WS3 owns the file; WS4
delivers a hook `useDeckAgent.ts` and a small `PresentationComposerDock.tsx`, and WS3
mounts them through the `footer` slot with a one-line integration commit at the end.

### WS4 — Composer modes + agent actions on documents (host)  ·  depends on WS0, WS5, and WS3's footer slot
**Goal:** the compact Chat/Agent/Terminal composer drives the real deck agent, the task
strip and workbench task card reflect the real run, and pause/resume/stop are honest.

- `frontend/src/components/doc-editor/useDeckAgent.ts` (new): wraps `reviseDeck`
  (`deckApi.ts:158-183`) with scope (`slide`/`deck`), `target` (WS5), "create a slide"
  (deck scope + appended placeholder id → `generatingSlideIds`), "generate deck from
  files" (`/api/deck/fixture` with the sources picker), undo (existing `undoSpec`
  semantics — page state only, decided in item 57), and status for the strip.
- `frontend/src/components/doc-editor/PresentationComposerDock.tsx` (new): `TaskStrip` +
  `RichChatComposer` (`modeControl="compact"`, `modeShortcuts`, `modeTriggers`,
  `submitLead` = skill picker: "Presentation skill" / "Cloud project"), `hints` per mode,
  scope `SegmentedControl` (This slide / Whole deck) kept from
  `PresentationAgentComposer`; chat mode → `useChat('document:<id>')`; terminal mode →
  `POST /api/agent-loops/:runId/instruct` only when instructable (rule from
  `MessagesPage.tsx:3007`).
- `frontend/src/components/doc-editor/deckApi.ts`: `target` on `reviseDeck`,
  `generateDeck(from, sources)`.
- `frontend/src/chat/composerModes.ts`: share the send-option labels with the editors.
- Workbench task card (via WS1's `DocumentWorkbench.tsx` props — WS4 supplies the data
  hook `useDocumentTask.ts`, WS1's component accepts it) showing phase, started-ago,
  percent when known, Pause/Resume from `useAgentLoopRun`, Open run.
- Retire `ui-components` `PresentationAgentComposer` usage (leave the component in the
  library; WS3 stops rendering it).

**Acceptance:** Playwright on `6cdfcbaf-…`: type "Tighten the bullets" in Agent mode with
"This slide" → thumb 2 shows `Generating…`, then "Edited by agent", summary line appears;
network shows one `POST /api/deck/revise` with `slideId`; "Add a slide about risks" →
placeholder thumb 6 in generating state, then a real cited slide; Option-3 with a running
loop → Terminal; Pause → task card `Paused`, strip shows ▶; Stop ends it. Vitest for
`useDeckAgent` with a mocked `fetch` (45 s timeout clears the generating id and shows the
`reason`).

**Owns:** `useDeckAgent.ts`, `useDocumentTask.ts`, `PresentationComposerDock.tsx` (new),
`deckApi.ts`, `chat/composerModes.ts`.
**Conflicts:** `PresentationEditorPage.tsx` (WS3 owns; WS4 hands over a mount snippet),
`DocumentWorkbench.tsx` (WS1 owns; WS4 supplies the hook and a prop contract in
`useDocumentTask.ts`). Does not edit anything under `ui-components`.

---

## 5. Dependency summary

```
WS0 library foundation ─┬─▶ WS1 shell + explorer ─┐
                        ├─▶ WS2 page editor        ├─▶ WS4 composer + agent actions
                        └─▶ WS3 presentation surface┘
WS5 platform + rtm ─────────────────────────────────┘
```

WS0 and WS5 start now. WS1/WS2/WS3 start on WS0's SHA. WS4 starts on WS0 + WS5, and lands
after WS3's footer slot exists. Every stream is screenshot-verified in the real app
(Tilt, `tilt trigger frontend-dev` after each re-pin — see the four-step ship rule) and
runs `npm run typecheck` (never `tsc --noEmit`, `CLAUDE.md`).

---

## WS5 as built (2026-09-22)

Commits: platform-api `15925ac` (target, revise events, loop controls) + `3c77677` (a targeted
revise never deletes what it could not improve); realtime-modules **0.80.0** `02d90fda89959c5a05d96c37ed10c48b52d2c2cf`
(tag `realtime-modules-v0.80.0`, dist committed). The host is **not** re-pinned — WS4 does that.
The conditional revision save (§3.10) is the NFR loop's `0c32d20`, not WS5.

**`POST /api/deck/revise`** — request gains `target?`, `documentId?`, `requestId?`; response
gains `requestId` (everything else unchanged).

```ts
target?: { field: 'title'|'eyebrow'|'subtitle'|'bullets'|'columns'|'chart'|'quote'|'image'|'notes'; index?: number }
```

- `subtitle` is the deck's field (no `slideId` needed); every other field needs `slideId`.
- `index`: `bullets` = one existing bullet (0-based), `columns` = 0|1; not allowed elsewhere.
- `columns`/`chart`/`quote`/`image` only on their own layout; `title`/`eyebrow`/`bullets`/`notes` on any.
- Anything else → 400 with the reason (`validateReviseTarget` in `DeckSpec.ts` — WS3 mirrors
  `DeckReviseTarget` from there).
- The model answers only `{summary, value, sources?}`; the server splices `value` into the input,
  so nothing outside the target can change. `value: null` removes an optional part, but only when
  the instruction asks for a removal — otherwise the part is kept and `warnings` says so.
- Speaker notes: no schema change (§3.3); `target: {field:'notes'}` edits them.

**Revise progress events** — sent only when the request carries `documentId`. Published straight
onto the existing Redis pipeline relay (`dcore:topic:pipeline.events.deck.revise.*`), not the
platform EventBus. The gateway sends them unchanged as `pipeline:event` frames on
**`pipeline:run:deck-revise:<documentId>`** (subscribe with `{service:'pipeline', action:'subscribe', channel}`).

| `eventType` | `payload.phase` |
|---|---|
| `pipeline.deck.revise.started` | `started` |
| `pipeline.deck.revise.phase` | `reading-sources` → `asking-model` → `checking` |
| `pipeline.deck.revise.completed` | `completed` + `changedSlideIds` |
| `pipeline.deck.revise.failed` | `failed` + `status` (400/502/503/500) + `reason` (the plain error sentence) |

Every event's payload has `{runId:'deck-revise:<documentId>', documentId, requestId, userId,
scope:'slide'|'deck', slideId?, target?, phase, occurredAt}`. The payload never includes the
instruction, the summary or any slide text, because the pipeline channels have no per-document
authorization. `documentId` must match `[A-Za-z0-9][A-Za-z0-9_-]{0,63}` (it becomes part of a
channel name).

**Agent loops** — `GET /api/agent-loops/:runId` gains `controls: {stop, pause:false,
resume:false, pauseUnsupportedReason}` and `executorRunId` (the id live frames use).
`POST /:runId/pause|resume` → **501** `{error, supported:false, action, runId}` (404 if you
can't see the run). Pause is not feasible now: distributed-core holds a run only at breakpoints
set when it starts, and a devbox step is one model task with no suspend. §3.7's pause button
stays off, and Stop (unchanged) is the control.

**Hooks** (`@connorhoehn/realtime-modules/client`):

- `useAgentLoopRun(runId, {apiBaseUrl, idToken, transport?, pollMs?=5000})` →
  `{loop, phase, status, steps, currentStep, stepsDone, stepsTotal, percent?, startedAt,
  canStop, stopping, stop(), canPause:false, pauseUnsupportedReason, loading, notFound, error, refresh}`.
  Re-reads on frames from `pipeline:run:<executorRunId>` and polls only while the loop is running.
  `percent` is steps done out of total, not a time estimate.
- `useDeckReviseStatus(documentId, {transport?, staleMs?=60000})` →
  `{active, recent, latest, generatingSlideIds, isGenerating, get(requestId)}`; each activity has
  `{requestId, scope, slideId?, target?, phase, label, startedAt, updatedAt, changedSlideIds?,
  status?, reason?, stale?}`. Labels: Starting / Reading sources / Writing the edit / Checking the
  edit / Done / Failed. An activity with no terminal event for 60 s is marked `stale`.

**Verified live** (as frank, curl + a raw gateway socket as connor): a `bullets[1]` revise on
`documentId: audit-ws5-deck` produced exactly started → reading-sources → asking-model → checking
→ completed on `pipeline:run:deck-revise:audit-ws5-deck`, one frame each. A `bullets[2]` revise
grounded in the planning transcript changed only that bullet ("Frank Davis owns gateway
rollback"). Loop `29d3ae22…` reads `controls.stop:false` (it hit its budget) and
`executorRunId 4ff03bd4…`; `/pause` → 501. Tests: platform deck + routes 222 jest; rtm 1462
jest (+15 new).

**Deferred:**
- `presentation.revision.created` on save (NFR §12): this lives in `documentRevisions.ts`, which
  the NFR loop owns.
- Revise events are carried only on the Redis relay. A deployment that uses MQ without Redis gets
  no live progress, though the request itself still works.
- No per-document authorization on the channel. That is why payloads carry ids only.
- Real pause/resume.

---

## WS1 as built (2026-09-22)

Commits: `19af516b` (re-pin ui-components 2.362.0 `8ae0bf6a` + realtime-modules 0.80.0 `02d90fda`),
`1a764719` (binding + route), `537f701c` (explorer, workbench, list parity), `b2179331` (View details
opens a folded column).

**Binding** (`frontend/src/components/doc-editor/editorShellBinding.ts`). `DocumentEditorRoute` provides
`EditorShellBindingContext`. A page reads `useEditorShellBinding()`, spreads `binding.shell` onto
`<EditorShell>`, and adds its own slots: the toolbar, footer, head actions, save state, status pill, and
the content of each non-Editor tab. `shell` carries the breadcrumbs (All documents / type folder /
ancestors), the title, and `onTitleChange` (rename; for a deck, owner only). It also carries `kind`,
`participants` (document presence minus self), `meta` ("Owned by …" when the wire has the name), the four
tabs, and `activeTab` from `?tab=` (written with replace). `openWorkbench(tab?)` and `reportTask(task|null)`
reach the workbench through an external store that the explorer owns, so a page that reports on every
render never re-renders the route. Stop handlers stay out of the snapshot, and `store.stop(id)` always
calls the newest one. WS2 has adopted it (page shows crumbs + Editor/Comments 2/Versions/History). WS3 had
not adopted it at the time of the screenshots (the deck still shows its own title row).

**Explorer rows.** Each row has a `FileKindMark` and folders get the folder mark. `hoverMeta` shows `vN`
for decks, taken from the same capped revision read the table uses (`useDeckRowSummaries`, 12 decks);
other rows show "updated 3h ago". It appears only on hover or focus. The row menu is `TreeView.rowMenu`
(`role=menu`, ⋯ / right-click / Shift+F10). The hand-rolled `<span>` wrapper is gone. Items:
- Open, Open in new tab, Copy link.
- Versions, with a `vN` trailing label. It opens `?tab=versions`; pages also get `history=1` until WS2
  drops that drawer.
- Rename…, a `ConfirmDialog` + `Input` that calls `updateDocumentMeta {title}`.
- Move to ›, which lists the type folders plus "Out of <parent>". It uses the drag's pending/confirm path.
- View details, which sets the workbench to Details and opens the column.
- Share to ›.

**Workbench** (`explorer/DocumentWorkbench.tsx`). When a file is open, it is the first `ContextColumn`
panel. The column starts open unless the reader folded it, and it replaces the loose Activity panel.
- Task card: for pages, `reportTask` from WS4. For decks, `useDeckReviseStatus`, which shows phase only
  (Starting / Reading sources / Writing the edit / Checking / Done / Failed with reason; stale → Stopped),
  never a percentage, and keeps a settled revise for 5 min. Open run and Stop appear only when the reporter
  supplies them.
- Comments: for pages, `useDocumentComments` threads through `CommentThreadNode`, with Reply, Resolve and
  Unresolve wired. For decks, an `EmptyState` (§3.8).
- Activity: the app bus filtered to the document.
- Details (`DetailSection` + `MetaLine`): kind/folder/status, owner and created date, updated, "Lives
  under" (parent). For decks, one `GET /revisions` adds the count, newest label, slides, and "Built from"
  sources.

**List page parity.** `DocumentListPage` rows have the same Versions / Rename… / Move to › / View details
items, each wired only when the route passes the callback.

**Omitted (no backend or not WS1's):** comments on decks; a page agent-run source (a card appears only when
WS4 reports one); pause (501, §3.7); Details lineage for pages ("Built from" exists only on deck revisions).

**Verified live** as connor (`ws1-*.png|jpg` in the handoff dir):
- Hovering `audit-deck-2355` shows `v4 ⋯`.
- The ⋯ opens a menu with `menu`/`menuitem` roles.
- Shift+F10 on the focused row opens it with focus on Open. ↓×6 then Enter on View details opens the deck
  with the workbench on Details: 4 revisions, newest v4, 6 slides, built from "Call with Connor Hoehn &
  Frank Davis".
- Comments / Activity tabs render.
- Switching to Release plan keeps the column and its tab, and shows 2 threads.
- A rename of `audit-deck-2115` round-tripped through the gateway broadcast and was reverted.
- No console errors after a reload. Before the reload there was one "Invalid hook call": a mid-session
  Vite dep re-optimize left two dep hashes (two Reacts) in one page.
- Tests: 8 new (`explorer/__tests__/editorShellBinding.test.ts`), explorer and doc-editor suites green.

**Open items:**
- `EditorShell` title collapses to ~4px when the title row is crowded. The title is `min-w-0` and takes all
  the shrink. On the page, WS2 puts "Owned by <uuid>" in the title row; that belongs in `meta`. The library
  should give the title a floor (`min-w-[8rem]`) or make the siblings `shrink-0`.
- The explorer's `vN` covers only the first 12 decks (NFR #30).
- Shift+F10 followed immediately by arrow keys can land before the menu focuses its first item; a real
  user never sees this.

### Data layer and multi-node

| State | Lives in | Delivered by | With 2 gateway / 2 platform replicas |
| --- | --- | --- | --- |
| Document list, tree position, title (rename/move) | gateway `DocumentMetadataService` store (DDB) | `crdt` WS `documentList` + `documentMetaUpdated`; writes authorized by the `metadata` policy | Broadcast via `messageRouter.broadcastToAll` (cross-node); `createdByName` is a per-process sidecar, so owner names can vanish after a restart (falls back to the id) |
| Presence (shell participants, row avatars) | gateway document presence | `crdt` WS presence frames | As the existing document presence (unchanged by WS1) |
| Page comments | platform comments table | REST snapshot + `doc:comment_*` WS frames (document-events, subscribed by the page) | REST is replica-agnostic; frames follow the existing doc-events fan-out |
| Deck revise phase (task card) | platform, per request | Redis pipeline relay → `pipeline:run:deck-revise:<id>` | Relay-only; no replay on subscribe (NFR #24, #29) |
| Deck revisions / `vN` / sources | platform presentation row | REST `GET /revisions`, read once per selection / per deck set | Consistent (DDB); **not pushed**: another tab's save does not refresh `vN` or Details (NFR #30) |
| Activity | gateway activity service | the app's single `activity:broadcast` subscription | In-memory feed; a reload starts empty (NFR #31) |
| Shell tab, workbench tab, reported task | URL `?tab=` / per-tab store | none (local) | Per tab by design; the task a *deck* shows is shared through the relay, not the store |
| Column open/folded | `localStorage` | — | Per viewer convenience |

---

## Composer edits run as pipelines (2026-09-22)

**Rule:** every composer action that changes a document is a real pipeline run, and the pipeline — not
the browser — writes the change. The browser starts the run, watches it, and then reads the revision the
run wrote. It never applies a model's answer to its own state and saves it.

Status: **live** — platform-api `504ee33` + `e937f2f`; realtime-modules **0.81.0** `f0eb054d` (hook reads the
new fields). The host is not re-pinned. WS4 switches `useDeckAgent.ts` / `useDocumentTask.ts` / `PresentationComposerDock.tsx` to it.

### Start — `POST /api/deck/revise-run`

```ts
// request
{
  documentId: string;          // required; a presentation. [A-Za-z0-9][A-Za-z0-9_-]{0,63}
  instruction: string;         // required, ≤ 2000 chars
  slideId?: string;            // slide scope; absent = whole deck
  target?: { field, index? };  // field scope, same rules as /api/deck/revise (validateReviseTarget)
  sources?: Array<{ kind: 'document'|'transcript'|'recording'; id: string }>;
  requestId?: string;          // idempotency key; SEND ONE. [A-Za-z0-9][A-Za-z0-9_-]{0,63}
  baseRevisionId?: string|null;// the revision the editor is showing (null = none yet)
  spec?: DeckSpec;             // the editor's UNSAVED spec, if it has local edits; ≤ 128 KB (413 over)
}
// 202
{ runId, pipelineId: 'deck-revise', documentId, requestId, replay: boolean,
  channels: { document: 'pipeline:run:deck-revise:<documentId>', run: 'pipeline:run:<runId>' } }
```

- Answers immediately; nothing about the edit is in the response.
- **Idempotent by `requestId`** (per user + document, 24 h, shared across replicas through Redis): a
  retried POST with the same `requestId` answers the same `runId` with `replay: true` and starts nothing.
  A retry that arrives while the first POST is still starting the run waits up to 5 s for its `runId`.
- 400 = bad input (same messages as `/revise`); 404 = no such presentation; 503 = pipeline engine down.
- Without `spec`, the run edits the document's newest saved revision. With `spec`, it edits that spec and
  writes on top of `baseRevisionId` (so send `baseRevisionId` whenever you send `spec`).

### The run — pipeline `deck-revise` (a `document-edit` shaped pipeline)

`trigger → load ("Read the deck") → propose ("Write the edit") → write ("Save the new revision")`

- `load` (`deck:revise-load`): reads the presentation row; the input spec is `spec` or the head revision's
  spec; checks `baseRevisionId` is still the head; validates `slideId`/`target` against that spec.
- `propose` (`deck:revise`): `reviseDeck()` — reads the sources, asks the model, validates. Same grounding
  and refusal rules as `/revise` (no offline edit; an invalid answer fails the run with the reason).
- `write` (`deck:revise-write`): renders the .pptx + slide SVGs and appends a revision **conditioned on the
  base** (`expectedHead`, commit `0c32d20`). An answer that changes nothing writes nothing.
- Inspect: `GET /api/pipelines/deck-revise/runs/<runId>` (steps, outputs, status). The run shows in
  Active Now / the work graph like any other run (steps projected, the presentation declared as its artifact).

**Conflict rule (409 on a stale base).** A *slide- or field-scoped* edit rebases: if the revision that landed
in the meantime has the edited slide (or, for `target.field:'subtitle'`, the subtitle) exactly as the base
had it, the edit is re-applied to the new head and saved on top of it (up to 3 times; `rebasedOnto` says
so). Otherwise — and always for a *deck-scoped* edit — the run fails with `code:'revision-conflict'`
and writes nothing; the person re-asks on the new head. Nobody's save is ever overwritten.

**Retries.** Model step: 2 attempts (only transient errors retry). Write step: 3 attempts, transient only.
The write is idempotent: the revision records `producedBy: { runId, requestId }`, and a write step that
finds its `requestId` already in the row returns that revision instead of writing another.

### Events — how the editor learns the outcome

On **`pipeline:run:deck-revise:<documentId>`** (unchanged channel; `useDeckReviseStatus` already listens):

| `eventType` | `payload` adds |
|---|---|
| `pipeline.deck.revise.started` | `phase:'started'` |
| `pipeline.deck.revise.phase` | `phase: 'reading-sources' → 'asking-model' → 'checking' → 'saving'` |
| `pipeline.deck.revise.completed` | `changedSlideIds`, `revisionId` (null when nothing changed), `rebasedOnto?` |
| `pipeline.deck.revise.failed` | `status` (400/404/409/502/503/500), `code?` (`revision-conflict`), `reason` |

Every payload now also carries **`pipelineRunId`** (the real run id) besides the existing
`{runId:'deck-revise:<documentId>', documentId, requestId, userId, scope, slideId?, target?, occurredAt}`.
Still ids only — no instruction, summary or slide text on the wire.

A run whose owning pod dies mid-edit may never send its terminal event; `useDeckReviseStatus` marks it
stale after 60 s. Treat `stale` as "check the run": `GET /api/pipelines/deck-revise/runs/<pipelineRunId>`.

On **`pipeline:run:<runId>`**: the engine's own step/run frames (`pipeline.step.started|completed|failed`,
`pipeline.run.completed|failed`), as for every run.

**After `completed`:** read `GET /api/documents/<documentId>/revisions` (or the run's `write` step output:
`revisionId`, `summary`, `warnings`, `changedSlideIds`) and load the new head. It becomes the editor's
new `baseRevisionId`. The summary line and warnings come from the run output, not the event.

### `POST /api/deck/revise` (the old path)

Kept for back-compat and marked **internal**: it still returns an edited spec without saving (a preview),
and answers with `Deprecation: true` + `Link: </api/deck/revise-run>; rel="successor-version"`. Composer
edits must not use it.

### Page editor and Excalidraw

`document-edit` is the shared shape (`load → propose → write`, one step kind each, conflict + idempotency
rules as above); `deck-revise` is its first instance. The page editor and Excalidraw register their own
three kinds later — deferred.

---

## WS2 as built (2026-09-22)

Commits: ui-components **2.363.0** `b6b1e515` (header `variant="actions"`, `WorkspaceDocumentHeaderNotices`,
`DocumentLifecyclePill`, `CanvasDocumentView fitHeight="parent"`), frontend pin `5de591bf`, host commit
listed in the git log after this doc (`feat(documents): page editor inside EditorShell …`).

**What the page is now.** Inside the Documents route `DocumentEditorPage` renders in `EditorShell` from
WS1's binding: crumbs, title (rename writes both the list title and the Y meta), `DocumentLifecyclePill`,
a byline "Owned by <name> · Last edited …", and the Editor / Comments / Versions / History tabs (URL
`?tab=`). Head actions are Share plus the existing header's action cluster (`variant="actions"`: mode
pill, My Items, lifecycle actions, room pill, ⋯ menu with its dialogs). The header's Conversation button
is gone in the explorer (the side column's Conversation tab is the one way in); comment count moved to
the Comments tab badge. Embedded beside a chat, or with no route, the page keeps its old header.

- **Editor** — `DocumentToolbar`, ruler and white page on grey unchanged (still inside
  `CanvasDocumentView`). The canvas now fills the pane (`fitHeight="parent"`) instead of measuring to
  the window, so the workspace and its status bar end above the dock; the page scrolls inside it and
  the dock never moves (verified at 1280×720 and 1729×878).
- **Comments** — every thread grouped by section (`Card` + `CardHeader` + `SectionComments`), open
  count on the tab; empty state points back to the page.
- **Versions** — `VersionHistoryPanel docked` (new prop; inline `Drawer docked`). `?history=1` and the ⋯
  "Version history" item now open this tab.
- **History** — `ActivityFeed` filtered to this document's `activity:broadcast` events.

**Composer** (`DocumentComposerDock.tsx`, new): `FloatingComposerDock` + `TaskStrip` +
`RichChatComposer modeControl="compact" modeShortcuts modeTriggers`, copy from WS4's
`chat/composerModes.ts`.

| Mode | Does | Off when |
|---|---|---|
| Chat ⌥1 | posts into the page's conversation through the conversation panel's own send (`DocumentChatPanel registerSend`, once joined) — one `useChat` per channel; with the panel closed it opens it and sends on join | no conversation — "This file has no conversation to post to …" |
| Agent ⌥2 (`/run `) | `POST /api/documents/:id/agent-edit` (the `/doc` pipeline, `document-agent-edit`); **Page actions ▾ → Make a deck from this page** = `createPresentationFrom({from:'document'})`, then opens the deck | — |
| Terminal ⌥3 (`>`) | — | always on a page: nothing attaches an agent loop to a page yet — "Start an agent task first …" |

The strip shows the run's **phase only** (`Starting` → the run's step label → `Edited the page` /
`Suggested — review it on the page` / the failure sentence); no bar, no percentage, no Stop (there is no
cancel route for a pipeline run), Open run → `/pipelines/:pipelineId/runs/:runId`. The same report goes
to the workbench task card through `binding.reportTask`.

**Acceptance (live, connor, `a3d00891-…?type=page`):** toolbar/ruler/page as before; dock visible at load
and pinned while the page scrolls; mode label "Agent · ⌥2" (Chat off, no room); ⌥1 shows the chat reason;
typing `>` shows the Terminal reason and leaves the `>` in the draft; Comments tab empty state; Versions
tab inline; History tab. No console errors. Send was not pressed (no messages, no agent run started).
Vitest: `DocumentComposerDock.test.tsx` (10), `VersionHistoryPanel` docked (+1), library
`DocumentHeaderActions.test.tsx` (5) + `CanvasDocumentView` fitHeight (+2); doc-editor suite green.
Screenshots: `ws2-page-editor-shell-wide.png`, `ws2-page-editor-with-workbench.png`,
`ws2-composer-compact-agent.png`, `ws2-1280x720-dock-at-bottom.png`, `ws2-1280x720-after-scroll.png`,
`ws2-1280x720-comments-tab.png`, `ws2-1280x720-workbench-stacked.png` (handoff dir).

**Data layer and multi-node.** The page's agent task is a platform pipeline run (`document-agent-edit`);
its state lives in platform-api's run store and its progress is published as `pipeline.*` events on the
Redis pipeline relay, which every gateway replica consumes and forwards as `pipeline:event` frames on
`pipeline:run:<runId>` to whichever replica holds the browser's socket. The dock reads it only through
realtime-modules' `usePipelineRunStatus` (via `useAgentRunStatus`): the frames, plus a snapshot
`GET /api/pipelines/:pipelineId/runs/:runId` to start from and as the hook's own fallback poll while the
run is live — no new poll was added. With 2 gateway replicas the frames still arrive (relay fan-out); with
2 platform replicas the run executes on one and the snapshot must come from the shared store, not process
memory. Chat mode rides the gateway chat service's channel (already multi-node). Gaps: the runId is held
only by the tab that started it (NFR **#32**), and "Make a deck from this page" is a bare request chain
with no events (NFR **#33**); #28 (pipeline subscriptions not reference-counted) also applies.

**Open items.**
- Below `2xl` the workbench (and even its collapsed strip) stacks **under** the editor pane
  (`ExplorerLayout`), so at 1280×720 the dock sits at the bottom of the pane, not of the window
  (`ws2-1280x720-workbench-stacked.png`). The column needs to overlay or sit beside the pane at `xl` —
  WS1 / `ExplorerLayout`. The page body has a 14rem floor so a squeezed pane scrolls rather than
  collapsing under the dock.
- The follow / jump-to-user avatars (`ParticipantAvatars`) are not in the shell header; the byline's
  `PresenceAvatars` shows who is here without follow. Follow needs a `PresenceAvatars` action or a
  shell slot.
- Chat mode with a live room was not exercised (the test page has no room, and messages were not sent).
- Legacy sectioned documents are not targeted (deprecated); they render in the shell without the dock.

## Sectioned documents deprecated (2026-09-22)

The legacy sectioned editor is deprecated (UI only, backend kept): no new sectioned documents, existing ones open under a Convert to page notice. See [DEPRECATION-sectioned-documents.md](./DEPRECATION-sectioned-documents.md).

### WS1 addendum: the pinned composer and layout fixes (2026-09-22, late)

Library: 2.365.0 `43d0b534`, 2.367.0 `07b37f56` (+ changelog `5b02d75e`), 2.367.1 `a9a4776a`. Host:
`165003d2`, `c1d64592` (pin 2.367.1), `734fe797`.

- **The composer is the editor column's last row.** `EditorShell` renders `footer` in normal flow after
  the only scroller (`editor-shell-dock`, `shrink-0`). A `FloatingComposerDock` inside a shell is pinned
  (`ComposerDockPlacementContext`), with no absolute positioning or fade. The scroller's box ends at the
  dock's top edge, so no content, and no inline popover, can sit under or over it, and nothing renders
  below it. Toasts are fixed top-right and cannot cover it.
- **The workbench never stacks under the editor.** Before this, `ExplorerLayout` put the aside below the
  pane under 2xl, which is what the user saw as "the workbench inside the editor column". The explorer
  now passes `asidePlacement="beside"`. The column is open by default from xl and a strip below that,
  and the reader's choice is remembered. `EditorShell`'s own frame mode puts the workbench beside the
  pane from lg and above it below lg, never below.
- **Header.** The title row wraps instead of collapsing the title. The title takes the remaining width
  (basis 0, 10rem floor), so the mark and title share a line and pills wrap. Presence jump/follow is back
  through `EditorShell` `onParticipantClick` / `onFollowParticipant` / `followingParticipantId`; the page
  still has to pass its handlers (WS2).
- **Explorer.** Hidden `hoverMeta` is `sr-only`, not `opacity-0`, so it takes no width and titles use
  the full row. Rows are `relative`: without that, the `sr-only` span escaped the rail's scroller and a
  long tree scrolled the whole window. Meta is shortened to "3h ago".
- **Kind.** `binding.reportFileKind({kind, label})` lets the page say what the file is once its body loads
  (legacy sectioned, Excalidraw). Details shows it with "Type: <folder>". A record typed "Diagram" draws
  the diagram mark.

**Verified at 1280x720 and 1600x900 (viewport 577/757)** as connor, `ws1-1280-*`/`ws1-1600-*`:
- Page `a3d00891`: dock flush at the bottom (433–577 / 613–757); the window never scrolls.
- Deck `audit-deck-2355`: dock at 411–577; content scrolled 498px and the dock did not move.
- New `audit-ws1-diagram` (Excalidraw): document height equals the viewport with every folder expanded.
- Workbench open beside the page at 1600 (x 1280, width 320, full height).
- No console errors.

**Not WS1's, still open:**
- The diagram surface mounts no composer (WS2).
- The page must pass `onParticipantClick`/`onFollowParticipant` and call `reportFileKind` for legacy
  sectioned and Excalidraw docs (WS2).
- The floating "Contents" TOC on the legacy sectioned page, and the duplicate Conversation affordance
  (header button + column tab), are WS2's.
- Coordination: at 22:41 a local ui-components build from the shared checkout (WIP `Banner action`,
  versioned 2.364.0) was copied into `frontend/node_modules` over the pinned install. I restored the
  pinned bytes. Anything unreleased needs a real release on top of `a9a4776a`.

### As built — verified live (2026-09-22, frank via curl, connor on a raw gateway socket)

- Run `5a68f791…`: slide-scoped "Tighten the bullets" on `audit-deck-2355` (`decisions-owners`, base `v5`).
  202 in ~40 ms; a second POST with the same `requestId` → same `runId`, `replay:true` (and again after a
  platform process restart). Steps load → propose → write all `completed`; `GET /api/pipelines/deck-revise/runs/5a68f791…`
  shows them with outputs. The run wrote **v6** (`createdBy: dev-frank`, `producedBy {pipelineId, runId, requestId}`
  on `GET /revisions`). Channel `pipeline:run:deck-revise:6cdfcbaf-…` carried exactly started → reading-sources
  → asking-model → checking → saving → completed `{revisionId:'v6', changedSlideIds:['decisions-owners']}`, each
  with `pipelineRunId`. 5.8 s end to end.
- Run `c1caab64…`: `target:{field:'title'}` with stale base `v5` (head `v6`) → failed at `load` in 1.4 s, no model
  call, event `failed {status:409, code:'revision-conflict', reason:'v6 was saved after the one this edit started from…'}`.
- Run `ee808930…`: field-scoped title edit on `transcript`, base `v6` → **v7** ("Release risks need owners and
  mitigations"), `completed {revisionId:'v7'}`. (A first attempt, `b097f000…`, failed honestly with 503 while
  the model credentials were stale.)
- Outcome events drained from the outbox to MQ: `pipeline.deck.revise.completed` ×1, `.failed` ×2.
- Work graph (`/api/work-graph/people/dev-frank/graph?day=2026-09-23&timezone=UTC`): each run is a `run` node
  ("Edit audit-deck-2355 · Make the title name what the transcript decided", completed) with its three step
  nodes. Step nodes of fast runs can show a stale `waiting`/`running` — a run-persistence projection race, NFR #34.
- Tests: platform `deckRevisePipeline.test.ts` (12, real `PipelineExecutor`: steps, revision written,
  events + durable outcome, stale base, rebase, same-slide conflict, idempotent write, no-op edit, model refusal,
  wrong document type), `deckReviseRun.test.ts` (4: 202 + payload + work-graph plan, requestId replay, refusals,
  claim released on engine failure), `deckReviseRequests.test.ts` (3: cross-replica wait, in-flight, scoping).

**For WS4** (`useDeckAgent.ts`): POST `/api/deck/revise-run` with a fresh `requestId`, `baseRevisionId` = the
revision on screen, and `spec` only if there are unsaved local edits; mark `generatingSlideIds` from
`useDeckReviseStatus(documentId).get(requestId)`; on `completed` with a `revisionId`, reload
`/revisions/<revisionId>/spec` and make it the base (never re-save the model's answer); read `summary` and
`warnings` from `GET /api/pipelines/deck-revise/runs/<pipelineRunId>` → `steps.write.output`; on
`code:'revision-conflict'` offer "Reload and ask again". Undo = open the previous revision (saving it creates
a new head), not a local spec swap.

**Deferred:** page editor and Excalidraw adoption of `document-edit` (their `load/propose/write` kinds and a
start route); per-document authorization on the revise channel (NFR #24); live progress on the MQ path (NFR #35);
work-graph step status race (NFR #34); "create a slide" / "generate from files" as runs (they still use
`/api/deck/fixture`, NFR #33).

---

## WS3 as built (2026-09-22)

Commits: ui-components **2.364.0** `a73a008b` (surface + slots) and **2.368.0** `350a6a07`
(composer pinned as the editor column's last row, opaque dock card, polish); host `23b8b4a5`
(shell adoption, pin 2.368.0). Tags `ui-components-v2.364.0`, `ui-components-v2.368.0`.

**Library** (`doc-editor/presentation/`, exported from `./doc-editor`):

- `Filmstrip` / `FilmstripThumb`: numbered 16:9 thumbs from the platform-rendered SVGs (the same
  `/api/deck/preview` answer the stage uses, no second renderer), `aria-current` selection, ↑/↓
  moves the selection, Alt+↑/↓ moves the slide, drag through the existing lazy `SortableSlideList`
  (`rowComponent` prop), a hover/focus ⋯ `DropdownMenu` (Move up/down, Duplicate, Delete slide),
  dashed "Add slide". `generatingSlideIds` dims a thumb under `Generating…` + `aria-busy`; an id not
  in the deck becomes a placeholder card at the end. "No source" / "Edited by agent" markers kept.
- `SlideStage` (centred 16:9 frame, `Generating…` line over the last render), `SpeakerNotes`
  (`DeckSlide.notes`, 2000 cap + counter, emptied → `undefined`), `SlidesToolbar` (New slide, Layout,
  Insert chart/quote/image/two-column slide, Theme, Bar/Line on a chart slide, Undo/Redo, Present;
  no B/I/font — "Text style comes from the theme", §3.4).
- `PresentationEditor` recomposed around them. Back-compat: every existing prop works; the list
  rail's up/down/duplicate/delete moved into the thumb menu (same test ids), Theme moved to the
  toolbar, `SlideForm` gained `showNotes`. Save gating on uncited slides and the "Edit slide details"
  disclosure are unchanged. The agent summary wraps (README item 57). The recap-slide repeat warning
  is platform text (`restatedBullets`), not library — left as is.
- Undo/Redo over the editor's own edits (⌘Z/⇧⌘Z outside text fields; 800 ms fold; an outside spec
  drops the history).

**Footer slot API (for WS4):**

```ts
footer?: ReactNode | ((ctx: PresentationFooterContext) => ReactNode);
// ctx = { selectedSlide, selectedIndex, slideCount, selectSlide(id), markChanged(ids) }
renderFrame?: (parts: { toolbar; actions; surface; footer }) => ReactNode;
generatingSlideIds?: readonly string[];
onSelectedSlideChange?: (slideId: string, index: number) => void;
```

Pass a `FloatingComposerDock` as `footer`; it replaces the built-in `onInstruct` agent box and is
placed as the column's last row in normal flow (`ComposerDockPlacementContext = 'pinned'`, in
`EditorShell`'s footer slot or the editor's own root). Mount it in `PresentationEditorPage.tsx`
next to `generatingSlideIds={…}`; when `useDeckAgent` is mounted there, pass
`agent.generatingSlideIds` and drop the page's own `useDeckReviseStatus` (NFR #37).

**Host:** `PresentationEditorPage` renders inside WS1's binding via `renderFrame` → `EditorShell`
(toolbar row; revision tabs / Save as vN / Download as head actions; save state "Saved as v4" /
"Unsaved changes — Save as v5…"; Comments = empty state for decks, Versions = revision list with
"Open in the editor", History → workbench Activity). Present shows the deck being edited from the
SVGs already in hand (0 requests, unsaved edits included); Back keeps the editor state. The
built-in revise sends `documentId` + `requestId`, and `useDeckReviseStatus(documentId)` feeds
`generatingSlideIds`. `PresentationDocumentPage`: reading view inside the shell, `?present=1` deep
link, `sources` = every revision's citations (was `[]`). Outside the route the editor keeps its own
chrome.

**Verified live** as connor on `audit-deck-2355` (1280-wide window): thumbs select, Alt+↓ and the
⋯ menu's Move up reorder (one preview render each), 16:9 stage (ratio 1.778), notes typed into
slide 2 (counter, "Unsaved changes", **0** preview requests), toolbar Layout/Theme/Insert present,
Present opened at slide 2 and Back returned to slide 2, the agent box ("Add one line of speaker
notes for this slide") showed `Generating…` on thumb + stage (`aria-busy`), then a wrapped summary
and "Edited by agent"; **Save as v5** landed (v5 tab appeared, "Saved as v5"). The composer stays at
the bottom while the column scrolls. No console errors. Screenshots in the handoff dir:
`ws3-01-editor-1280x720.jpg`, `ws3-02-filmstrip-menu.jpg`, `ws3-03-present.jpg`,
`ws3-04-generating.jpg`, `ws3-05-docked-agent-summary.jpg`, `ws3-06-released-2368-pinned-composer.jpg`.
Tests: lib 9079 vitest green (+16 surface), host doc-editor presentation suites green (+7
`PresentationEditorShell.test.tsx`), `npm run typecheck` clean.

**Data layer and multi-node.** Selecting a slide, opening the ⋯ menu or presenting from the editor
costs **0** requests: thumbs, stage and Present all read the SVGs of the last `/api/deck/preview`,
which renders the whole deck once per change to what the slides show (400 ms debounce). Notes are
excluded from that key (`deckRenderKey`), so typing notes costs no render. The per-image authorized
GETs (NFR #6, 180–430 ms each) remain only on the saved-revision reading view (viewers,
`?present=1`). Notes are part of the spec saved with every revision, so they grow the presentation
row (up to ~80 KB per revision; NFR #36, with #4). Notes and every other edit go through the same
conditional revision save (`0c32d20`): with two platform replicas two editors on the same base get
one vN and one 409 naming it; preview is stateless, so either replica can render. `Generating…`
reaches a second tab on either gateway replica through the Redis pipeline relay, but with no
last-state replay (#29) and not on the MQ-only path (#35); three hooks on one tab share the
channel only through the host's per-socket count (#37).

**Open:** drag-to-reorder not exercised live (the synthetic drag did not trigger `@dnd-kit`; Alt+↓
and the menu did); an open thumb ⋯ menu near the bottom can overlap the composer while open;
Present shows the shell tab row; no `usePresence` on decks yet (binding participants come from the
crdt presence, empty for decks).

## WS2 follow-up as built (2026-09-22, late)

Library: ui-components **2.368.1** `a1f5e1ec` (`ViewportFillRegion` re-measures on parent/body resize).
Host: `94428aa6` (pin 2.368.1; since superseded by the 2.369.0 pin, which contains it), `2b3364a1`
(the five items below).

1. **Diagram composer.** An Excalidraw document mounts `DocumentComposerDock` with `surface="diagram"`
   in the `EditorShell` footer: compact modes, ⌥1/2/3, `>` and `/run` triggers. Chat posts through the
   document's conversation (the same `registerSend` path as the page). **Agent is off with a reason**:
   "The agent can't edit diagrams yet — no pipeline changes a board." That is the truth today: the
   document agent (`document-agent-edit`) edits a page's blocks, and the only diagram pipeline
   (`diagram-generate`, the chat's `/diagram`) draws a new board without reading one. Nothing fakes an
   edit. Terminal is off, as on the page. With every mode off (no conversation), the composer is
   not `disabled`, because a disabled composer hides its placeholder. The placeholder shows the
   reason, and a send is refused with the same sentence. The Chat reason is diagram-specific, since the
   shared one points at Agent. The board ends above the dock: canvas 190–401 and dock 417–561 at a
   577px viewport, and the window does not scroll.
2. **Byline jump/follow.** The page passes `onParticipantClick` (jump to a section; left out on a
   diagram, which has no sections) and `onFollowParticipant`/`followingParticipantId`. The shell names
   people by the gateway presence id (`dev-frank`), and the page's awareness list uses a different id
   (a uuid). The mapping tries the ids first, then the display name. Checked live with frank in a
   second tab: Follow → "Following Frank Davis" bar on both the legacy doc and the diagram.
3. **File kind.** The page reports `{diagram, "Excalidraw diagram"}`, `{page, "Sectioned document
   (legacy)"}`, or `{page}` for a canvas page. The binding's shell `kind` (the `FileKindMark`), the
   explorer row, the workbench icon and Details all read it through `useReportedFileKinds`, which
   re-renders only when a kind changes. A canvas page filed under a "Diagram" type now shows as a page.
4. **Contents TOC.** It no longer renders inside the Documents shell. The format is deprecated, so the
   outline was not moved into the workbench. Outside the route (embeds) it is unchanged.
5. **Conversation affordance.** Inside the shell the head actions have no Conversation button (WS2's
   `variant="actions"` rule). Live check: the column tab is the only one on the page, the diagram and
   the legacy doc.

**Also fixed (found while verifying):** `ViewportFillRegion` (the explorer frame) measured itself only
on mount and window resize. The API-degraded banner mounts after a health fetch, so the frame
overflowed the window by 42px: the window scrolled and the dock sat below the fold. It now re-measures
when its parent or the body resizes.

**Verified live at 1280×720** (viewport 577) as connor. Screenshots `ws2b-*.jpg` in the handoff dir:
`ws2b-diagram-dock-1280x720`, `ws2b-diagram-dock-presence-1280x720`,
`ws2b-legacy-kind-no-toc-1280x720`, `ws2b-legacy-follow-frank`, `ws2b-page-dock-1280x720`. The page's
dock is unchanged (417–561, "Page composer"). No console errors. Send was never pressed. Tests: +2 dock
(diagram), +1 binding (reported kind in shell, row), +1 library (late banner). The doc-editor suite
has 1 failure, `ReviewModeIdentity.test.tsx`, which also fails without these changes.

**Data layer and multi-node.** Nothing new crosses the wire. The reported kind is a per-tab store
derived from the loaded Y.Doc, so each replica's client derives it for itself. Follow and jump read
the gateway document presence (the shell) and the CRDT awareness (the page). Both are already
multi-node: presence frames and y-websocket awareness go through the gateway's cross-node routing.
Diagram Chat rides the gateway chat channel. A diagram-edit pipeline would be the fourth
`document-edit` instance (`load → propose → write`), writing through the CRDT as a collaborator the
way `diagram:apply` does. Not built.

**Open items.**
- No diagram-edit pipeline, so Agent stays off on boards until one exists.
- Legacy sectioned documents still mount no dock (deprecated; Convert to page gives them one).
- The byline presence popover opens to the left and is clipped by the pane edge when the avatar sits
  at the pane's left (library `PresenceAvatars` placement inside `EditorShell`).
- With both Chat and Agent off, the mode label still reads "Agent" (the library falls back to it). The
  placeholder carries the reason.
- `audit-ws1-diagram` shows "Start as page" for its first second while the Y meta syncs (existing
  `isDiagramDoc` behaviour).

## Adaptive composer (ui-components 2.369.0 → 2.369.3, 2026-09-22)

`RichChatComposer` now fits whatever box it is dropped into, measured from its own width (a
ResizeObserver; `container-type` was rejected because it would capture the composer's
`position: fixed` emoji picker and link dialog). Wide (≥ 600px): full toolbar plus the hint row.
Medium (380–599px): hints fold into a `?` menu, and strikethrough/code/lists/quote into `⋯`. Narrow
(< 380px): the input and Send sit on one row, the toolbar is behind `Aa`, and modes use the
compact pill. The input grows to `maxInputHeight` (default `min(14rem, 40dvh)`). Radius is the
composer's own `var(--composer-radius, 12px)`, so a host whose radius tokens are 0 still gets
rounded corners; the `radius` prop overrides it. The console sky is `backdropTone` (default
`auto`): graphite on a light theme, night on a dark one. `ChatColumnBackdrop` takes the same
`tone`, so the host's `ChatColumnSurface` no longer forces night. It also uses the composer's
radius token instead of `rounded-lg`. A long placeholder, such as the diagram dock's disabled
reason, is now one ellipsised line with the full text as a tooltip, so it no longer draws over
the rows below.

Verified live as connor: the page editor is graphite in light and night in dark (it flips live),
the DM composer in Agent mode is graphite and wide, a 420px column is medium, 340px is narrow,
and the diagram dock at 1280×720 is medium with the ellipsised reason. No console errors.

**Open items.**
- `ChatColumnSurface` still paints its own sky around the composer's, so the DM compose block runs
  two GL fields. The composer should skip its sky inside an enclosing console surface (library).
- The column's `working` density has no composer-level equivalent yet.
- In a hidden or automated tab, ResizeObserver does not deliver, so the size class updates on the
  next render. Foreground tabs are unaffected.

## WS4 as built (2026-09-22 → 23)

Commits (host): `ab5056b4` (useDeckAgent, useDocumentTask, PresentationComposerDock, deckApi, composer
modes, pipeline-subscription refcount), `a50c1a8f` (draft-from-recording sources), `c59ae675` (scope
toggle + suggestion chips pinned in the dock), `b6245751` (run-based agent on `POST /api/deck/revise-run`,
rtm 0.81.0), `07123f21` + `a8b1c1f9` (dock mounted as the editor's `footer`), `359f6b9f` (host polish),
`8a9c95a5` (Undo derived from history), `f57fdb88` + `82b82a09` (deck presence, pins).
Library: ui-components 2.369.1 `66ebc0fb` (popover flip + submenu pointer fix), 2.371.0 `d9a6ce9b`
(`Filmstrip` `slideViewers`, `PresentationEditor` `selectSlideRequest`), 2.371.1 `a064e68c` (composer
placeholder follows its prop); realtime-modules 0.82.0 `61a1d50d` (one presence entry per socket).
Platform: `ec52c03` (`changedSlides` key-order-insensitive).

**The dock.** `PresentationComposerDock` is the editor's pinned `footer`: Agent (⌥2) edits the deck, Chat
(⌥1) talks in the deck's conversation, Terminal (⌥3) is off with a reason. The reference chip follows the
stage ("audit-deck-2355 · Slide 2"); **Deck actions → Revise one part** narrows it to a field
("Slide 2 · Bullet 2") and the placeholder says so. Every agent action is a `deck-revise` pipeline run:
the dock POSTs `{documentId, instruction, requestId, baseRevisionId, spec, slideId?, target?, sources}`,
follows the run's phases on `pipeline:run:deck-revise:<documentId>` (task strip "Revising slide 2 ·
bullet 2 · Writing the edit", thumb `Generating…`), reads the run's `write` output once, and opens the
revision the pipeline wrote. The browser never applies model output. **Open run** in the strip goes to
`/pipelines/deck-revise/runs/<id>` (the `DeckRevisionOutputCard`).

**Undo is derived from the revision history** (`8a9c95a5`). It used to live in tab state and a remount
during a platform pod swap dropped it. A revision a run wrote carries `producedBy {pipelineId, runId,
requestId}` in `GET …/revisions`; when the head is such a revision and is the one on screen, Undo restores
the revision before it (its base: the write is conditioned on the head, so the predecessor is exactly
what it was written on, after a rebase too). The restore is a new revision conditioned on the agent's
(`baseRevisionId = agent revision`), so a second Undo from another tab or a double click gets 409, not a
stacked restore; an in-flight guard stops the double click locally. With no notice in hand (reload,
another tab's run) the dock shows "v13 is the agent's edit. Undo restores v12 as a new revision."

**Presence on decks** (`f57fdb88`, `82b82a09`). `useDeckPresence` joins gateway presence on `doc:<id>`
through realtime-modules `usePresence(channel, { join: true })` and publishes the selected slide as
metadata `deckSlide {documentId, slideId}`. Editors and readers both publish. The shell byline shows
the other people (`EditorShell participants`, one per person; my other tabs dropped); clicking one
jumps to their slide, Follow keeps the stage on it (the editor shows the library `FollowModeBar`, which
unlocks on any interaction). The filmstrip marks each thumb with who is on it (`Filmstrip slideViewers`,
16px `PresenceAvatars`, named for screen readers). **Found while building it:** the gateway keeps ONE
presence entry per socket and every `set` replaces it whole, so the app's chat presence (`general`)
and the deck's presence removed each other on every frame; peers on a dropped channel were never told.
realtime-modules 0.82.0 makes the entry a shared, refcounted per-socket object (`presenceEntry.ts`), and
the host's chat presence hook now sends through it (NFR #44).

**Verified live** at 1280×720 (viewport 577) as connor on `audit-deck-2355`, own tab, with frank in a
second tab:
- Field-scoped run: Revise one part → Bullet 2 sent `target: {field:'bullets', index:1}` with
  `slideId:'transcript'`, `baseRevisionId:'v12'`; strip "Writing the edit", thumb `Generating…`; v13
  written. Spec diff v12→v13: only slide 2's `bullets`, only bullet 2. Second run (Bullet 3) → v15, spec
  diff v14→v15 only slide 2's bullet 3.
- Reload → the dock offered Undo from history; Undo POSTed `baseRevisionId: v13` → v14, whose spec is
  identical to v12's; the offer then disappeared (v14 has no `producedBy`).
- Thumb ⋯ on slide 5 with the trigger 50 px above the dock: the menu opened ABOVE the trigger
  (menu 125–241, dock top 312).
- Open run → `/pipelines/deck-revise/runs/a7eb07d5…`: "v15 written · from v14", summary, changed
  slides, Open presentation.
- A platform pod swap happened mid-run (another agent's deploy): the run shows "Resumed from a previous
  failure", wrote v15 once, and the dock settled on it. **Found:** its card said "5 slides changed of 6"
  for a one-bullet edit — `changedSlides` compared key-order-sensitive JSON; fixed `ec52c03` (NFR #46).
- Presence: frank (reader) saw connor in the byline; frank on slide 3 put an FD marker on connor's
  thumb 3 ("Frank Davis is on this slide"); clicking frank jumped connor's stage to slide 3; frank
  followed connor and his reader moved 4 → 5 as connor did.
- **Found:** the dock placeholder kept "…on slide 1" while slide 3 was on the stage — the composer only
  redecorated on a mode change; fixed in ui-components 2.371.1.
Screenshots `ws4-10…16-*.jpg` in the handoff dir (earlier `ws4-01…09`). Tests: host useDeckAgent 18,
dock 20, useDeckPresence 3, presence 25, doc-editor suite green except the known
`ReviewModeIdentity.test.tsx`; rtm client 662; ui-components doc-editor 1034 + social 1148;
`npm run typecheck` clean.

### Data layer and multi-node

- **Writes:** the pipeline writes the revision (conditional on the base, idempotent by `requestId`
  through `producedBy`); the browser's one write is Undo, conditional on the agent's revision. Nothing
  about Undo is stored in the tab, so any replica, reload or second tab derives the same answer from the
  revision list.
- **Events:** phases ride the Redis pipeline relay only (no last-state replay, #29; not on the MQ-only
  path, #35); the dock reads the run once at the terminal event or its deadline, so a lost frame or a pod
  swap costs a read, not a wrong state. Verified across one swap.
- **Presence:** live state only, nothing persisted. Snapshot on subscribe = the gateway node's map ∪ the
  cluster presence registry (per-client entry carrying `channels`, so a leave removes it); sets and
  leaves go over `presence:doc:<id>` on the Redis relay; a dead socket is announced `offline` by its
  node. **Confirmed in code, not live** — the dev cluster runs one gateway pod (NFR #45). One `set` per
  slide change (~200 B); no presence on the MQ path.
- **Preview cost:** unchanged — selecting slides, jump and follow cost 0 requests; a run's new revision
  costs one reload of the list + one spec read.

**Open items.**
- 2-replica presence not exercised live (#45).
- ~~At 1280×720 the editor surface between the toolbar and the dock is ~58 px tall~~ — fixed
  2026-09-23 (ui-components 2.372.0–2.372.4, host `260814bb`, `f3ffd0b1`); see "Deck stage at 720 px".
- ~~The reader view has no `FollowModeBar`~~ — fixed `260814bb`: the reader renders the library
  `FollowModeBar` ("Following Connor Hoehn · Stop") above the view; Stop ends it (verified live as frank).
- ~~The byline hover card is clipped at the pane edge~~ — fixed ui-components 2.372.0: the card
  shifts inside its nearest clipping ancestor (8 px) and flips above when there is no room below
  (live: shifted 51 px, card left 364 in a pane starting at 356).
- ~~A reader's slide index counts the revision's slides (6 with the Sources slide) while the editor's
  filmstrip has 5; follow maps by slide id, so it lands correctly, but the numbers differ~~ — closed
  2026-09-23 (ui-components 2.384.1 `4ebde27f`, README item 83): the Sources slide is a real slide of
  the deck, shown locked in the filmstrip and counted by the pager, Present, the footer and the reader
  alike; the Details panel's `slideCount` and the editor now say the same number.

### Backdrop fills its section (ui-components 2.377.0, 2026-09-23)

Report: "the activity page has that background effect but its not scaled across the whole
width and height of the section. its in the middle and looks off." The surface is the Active
Now panel's **Activity** tab (`WorkActivityCanvas` → `RippleGridBackground`, `ACTIVITY_RIPPLE_GRID`).
Measured live before the fix: the canvas rect already equalled its section (852×509 at
x877,y295; backing store 1704×1018 at DPR 2), so the box, ResizeObserver and DPR scaling were
all fine. What was centred was the *drawing*: the ReactBits shader measures its fade and
vignette on the short axis (radius 1 = the corners of a square, an oval two-thirds of the way
across a 3:2 panel), so the grid ended before the box did. Fixed in the library, not the host:
both are now measured against the section (0 centre, 1 corners, any aspect) and a new
`edgeFade` prop (default 1) scales the fade; the activity preset sets 0.35 so the grid reaches
every side. Pin `d9854439…`.

The full page (`/social/work-graph/:personId`) had a second, host-side cause: `.work-graph-page-content`
was a plain block, so the frame body's height never reached the canvas, and the CSS floor meant to
size it targeted a stale test id (`work-graph-canvas`; the canvas is `work-activity-canvas`) — the
canvas fell to its 160 px `min-h-40` floor, a strip across the middle of an otherwise empty page.
`workGraphFullPage.css` now makes the content a flex column at `min-height: 100%` of the frame body,
the view `flex: 1`, and the floor selector correct (`min-height: clamp(280px, 38vh, 420px)`).

Dark theme had a third defect the screenshots surfaced: the activity preset is `lightMode`, and
that shader branch paints an opaque white ground, so under `data-theme="dark"` the canvas was a
white rectangle on a dark page. ui-components 2.379.0 (`e17333dd…`, the pin now) adds
`ACTIVITY_RIPPLE_GRID_DARK` and `WorkActivityCanvas` picks it from the resolved backdrop tone
(`data-theme` up the tree), reporting `data-backdrop-ink="light" | "dark"`.

Verified with Playwright (light + dark, 1640×960 and 1280×720, plus a resize each way) and read
back: panel canvas 585×594 / 371×340 == section; full-page canvas 1267×365 / 907×280 == section
(was 1267×160 / 907×160); grid visible to every edge in both themes, no centred box, no white
box. Computer Lab and the chat column in agent mode drew no canvas during the pass (no loop
running today), so they are untouched and unverified here. Shots:
`scratchpad/backdrop-fill-final-*.png` in the 4f64… session.

### Deck stage at 720 px (2026-09-23)

The pinned dock carried a banner (Undo / notice / error), a scope row and a chips row on top of the
composer, and the header had a row of v1…v15 revision tabs that pushed "Saved as v15" into a column.
Now (library first — `RichChatComposer density="compact"`, `status`, `suggestions`, `modeRowEnd`):
the notice / error / Undo offer is ONE status line inside the composer; the scope switch rides the
composer's mode row next to the reference chip; suggestion chips show only while the input is empty
and focused, ABOVE the input; the pinned dock row is capped at `var(--dock-max-height, 50%)` of the
surface and the composer never shrinks. `PresentationEditor` (framed) fits the stage to its column
(`container-type: size`, `max-width: max(20rem, 100cqh·16/9)`); filmstrip and notes scroll in their
own columns; the slide nav rides the deck line; deck title/subtitle are inline; more than five
revisions are one `Select` (the reader's `PresentationView` too). `EditorShell` hides the breadcrumbs
under 640 px of window height.

Measured (Playwright, audit-deck-2355, workbench collapsed, a participant in the byline): viewport
1280×720 → stage 545×306, dock 146, composer pinned at the bottom (`ws4-17-stage-1280x720.png`);
viewport 1280×577 (a 1280×720 WINDOW) → stage 333×187 with the whole slide in view
(`ws4-18-stage-1280x577.png`), was 6–58 px of a clipped stage. 300 px at a 577 px viewport is not
reachable while the header, toolbar and a composer with a status line all stay; the next lever would
be a one-row composer while unfocused and empty.

**One-row idle composer (2026-09-23, ui-components 2.373.0 `feda03b4`, 2.373.1 `b9ab65b8`; host
`d96a4ed8`).** `RichChatComposer collapseWhenIdle`: empty, caret elsewhere, no status/process/staged
file/command/notice → one row (mode pill · input · Send, `data-collapsed="true"`). The caret entering the
INPUT brings back the toolbar, mode row, scope, reference chip, submit lead and `?`; a press on the pill or
Send does not re-lay the row out mid-click (the pill's click then focuses the input). One re-layout,
returning rows fade up with opacity/transform only (`composerReveal`, `motion-safe`); the editor element is
never remounted. On in the deck dock, the page/diagram dock and the chat/DM surface. `EditorShell` puts
the byline beside the title under 640 px of window height (−20 px). Measured in my own Chrome tab, 1280×720
WINDOW (577 px viewport), `audit-deck-1790063881` as frank, Documents rail open: idle stage **547×307**
(dock 52, composer 42) — was 333×187; focused 370×208 (dock 152); composer bottom fixed at 571 in both
(`ws4-19-stage-idle-1280x577.jpg`, `ws4-20-stage-focused-1280x577.jpg`). Spot checks: page composer 42 →
124 focused, DM 42 → 138, diagram 42 → 124 (`ws4-21-…`), bottom fixed in each. A status (the Undo offer)
keeps the full composer by design; its × collapses it. Measurement caveat: the automation tab is
`visibilityState: hidden`, so rAF/ResizeObserver do not run and `ViewportFillRegion` kept a stale 508 px
(16 px short) from boot — a `resize` event corrects it; a visible tab gets the observer callbacks.

**Side effect during the audit:** the first build put the chips below the input. Clicking the input
focused the window, the chips appeared under the pointer and the click ran "Tighten the bullets" as
connor on slide 1 (`deck-revise` run `683bd4d7…`, 05:31Z). The agent answered "Nothing to change" and
wrote no revision (head still v15). Fixed in 2.372.3 by putting the row above the input (a bottom-pinned
dock grows upward, so the input stays under the pointer).

### Docked composer card (ui-components 2.376.0 → 2.378.0, host pin `e17333dd`, 2026-09-23)

Report: the agent prompt box at the foot of the page editor "needs to naturally expand to the width
of the pane … it looks like an iframe drop-in". Measured before: `FloatingComposerDock` pinned
in the shell capped its keep-out at `max-w-3xl` and centred it, so in a 1333 px column the
composer was a 768 px pill (639..1407) on a drop shadow with 16 + 8 px of grey under it, while
the toolbar and status bar ran 372..1673; the idle row was the graphite console (Agent mode) and
its type mixed 12 px (pill, Send, status bar) with 14 px (placeholder).

**Rule (library, `FloatingComposerDock` pinned).** The dock spans the editor column's content
width inside the same gutter the host wraps its toolbar and status bar in — `--dock-inset`,
default `1rem` = the `p-4` around `CanvasDocumentView` — sideways and below, no cap, no centring.
The composer is a flat card on the surface: hairline `border-border`, its own
`--composer-radius` on all four corners, `--composer-shadow` zeroed. The alternative (align to the
white page canvas) was rejected: the page moves with zoom and the outline column, the chrome does
not. `maxWidth` now applies to the overlay placement only.

**The card (library `RichChatComposer modeControl="menu"`, per the user's light/dark mockups).**
Row 1: `✦ Agent ▾` (one dropdown; the other modes, their `⌥n` and any reason they are off inside)
with the current `⌥n` chip; the draft's references at the row's end (page/diagram: the document;
deck: `deck · Slide n` and the scope switch). Row 2: the input, placeholder at the input's size.
Row 3: the format toolbar, `/ commands` (muted, only when the host passes `commands`), `Page
actions ▾` / `Deck actions ▾`, `Run agent →`. Label, lead, Send and chip at the editor's type
(14 px / 12 px chip, the status bar is 12 px). Hints live in the `?` menu. The card is the themed
surface in both themes; the graphite/night console arrives only while a run is in progress
(`backdropTone={busy ? 'auto' : 'none'}` in `DocumentComposerDock` and `PresentationComposerDock`;
`collapseWhenIdle` dropped there, kept on the chat/DM surface). No `pt-2` on the host dock any more.

**Console ink (library).** `.uic-chat-console` now sets `color` / `caret-color` from its own
`--color-text-primary` and a selection is the console wash: typed text (`.chat-composer
.ProseMirror` inherits its colour), caret and any bare span used to take the PAGE's ink — on a light
app `rgb(15,23,42)` on the graphite sky. Graphite tertiary/disabled lifted (`#c4c6cb` / `#9ea0a7`);
`consoleContrast.test.ts` holds every console text token ≥ 4.5:1 (disabled ≥ 3:1) on both ends of
each sky, bare and under the inset glass.

**Measured (Playwright, `scratchpad/dock-native-*.png` in the 4f64… session, read back).**
Page / diagram, light and dark, 1640×960 and 1280×720: composer 372..1304 (1640) / 372..944 (1280)
== toolbar == status bar; dock 356..1320 == column; bottom 944 with 16 px to the window (704/720);
card 113 px idle and typing; `scrollWidth == clientWidth`; type 14 px label/placeholder/input/lead/
Send, 12 px chip; ink 17.9:1 light, 13.4:1 dark; placeholder 4.8:1 / 5.7:1. Deck (as frank, status
line + chip + scope): composer 372..1304, 140 px, no clipping at 720. DM (chat column): composer
572..1628 == column, 42 px idle / 138 px focused, bottom 948. DM in Agent mode, typed "abc dock"
(`dock-native-dm-agent-{light,dark}-1640-typed.png`): text `#ededef` on graphite 10.5:1, `#cdd6f4`
on night 12.8:1, caret the same; tabs, kbd, hints, `/ commands` all ≥ 6.5:1.

**Open.** (1) Under ~1250 px the app's top bar (nav + identity + Call/Transcribe/Sign out,
`shrink-0`) is what overflows the window — the only horizontal scrollbar found; not the dock.
(2) `bg-primary` + white on Send is 4.1:1 light / 2.8:1 dark — an app token, unchanged.
(3) The page's paper stays white in dark mode (host `.ProseMirror` paint), unlike the mockup.
(4) Clicking into the DM composer opened the reactions picker in both my live tab and headless —
pre-existing, not touched. (5) The red "server could not be reached" banner showed on the page doc
in headless runs only (transient platform restart), never in the live tab.

**Follow-up (ui-components 2.383.0, host pin `a9e3a773`, 2026-09-23).** Two visual follow-ups
against the same light/dark mockups. (a) The strip: `RichChatComposer toolbar="compact"` renders
B, I, link, bulleted list, attach (when the host enables attachments) and the muted `/ commands`
(when the host passes `commands`), no separators; strikethrough, code, numbered list and quote
move under `?` → Formatting. The page, diagram and deck docks pass it; the chat column keeps the
full strip (DM unchanged, checked). (b) Open item (3) closed: `--color-paper-*` flips in
`[data-theme="dark"]` — sheet `#1e293b`, ink `#f1f5f9`, muted `#cbd5e1`, subtle `#94a3b8`,
border `#334155`, hover `#293548` — the whole family together, and `@media print` puts the light
family back so a dark-mode Print to PDF is still white. The host's `.ProseMirror` rule and the
canvas sheet both read the tokens, so no host paint changed; `DocumentRuler`'s margins are
`bg-workspace`. This reverses the earlier "the doc body will always be white" call;
`darkTokens.test.ts` pins the new contract. Measured (`scratchpad/visual-audit/composer-strip`,
read back): page dark 1640 — sheet `#1e293b` on the `#0a1120` desk, light headings, ruler text
column the sheet's tone; strip B · I · link · • · ?; mode label 13:1, placeholder 5.6:1. Still
open: the page dock passes no `commands` and no attachments, so the mockup's `/ commands` and
paperclip do not appear until the host wires them; the deck's slide toolbar wraps to 58 px at
1280 (`toolbar-single-row` FAIL, presentation only — the deck toolbar, not the dock).

**Follow-up (host `82493fd1`; ui-components 2.383.2 = `27ec6f63`, host pin `64a16036` — 2.384.0, the newest SHA that includes it; the pin commit `494e386c` names 2.383.2 in its subject, 2026-09-23).** The two
items the paragraph above left open. (a) The page and diagram docks now pass `commands` and, where
files can land, `allowAttachments`, so the mockup's muted `/ commands` and paperclip render from
what the host has rather than invented rows. The list is the editor's registry
(`chat/commands/editorCommands.ts`, the one `/doc` the conversation panel already registered —
shared, so the two composers cannot disagree), scoped to the open document through the library's
`chatCommandsToComposer`. Chat mode routes `/doc …` through the panel's own router (the run's
card lands in the thread); Agent mode drops the prefix and runs it (the same agent); a diagram
lists it off with the diagram reason and refuses a typed one with it. Attachments follow the
contract, not the mockup: `POST /api/documents/:id/agent-edit` takes `instruction`,
`chatChannel`, `requestedByName` and the pipeline reads the page — no field a file could ride
in — so Agent mode has NO paperclip (the library's `allowAttachments` rule: an affordance for
what the product cannot do is worse than none), the `?` menu says files go to Chat (⌥1), and a
file that reaches Agent mode anyway is refused with that sentence. Chat mode with a conversation
shows the paperclip; files upload on the conversation's channel through
`useChatAttachmentUpload` — the DM composer's transfer-id-keyed, timeout-guarded, preview-free
path, extracted from `RichChatSurface` so both use one — and ride the message as
`metadata.attachments` through the panel's `registerSend`. The seeded audit pages have no
conversation, so the live shots (`scratchpad/visual-audit/dock-commands-3`, read back: page +
diagram, light + dark, idle + focused, 1640×960) show Agent mode — `B · I · link · • · / commands
· ?` — and the paperclip is pinned by the real-composer render test
(`DocumentComposerDock.strip.test.tsx`) rather than a screenshot; a page read inside a room is
the way to see it live. (b) `SlidesToolbar` keeps one row at every width (2.383.2): the bar
measures itself (`useMeasuredWidth`, lifted out of `DocumentToolbar`), `narrow < 600 ≤ medium
< 900 ≤ wide` px of BAR, and Insert, Theme and the style note fold behind `⋯` at medium,
Layout and the chart switch join them at narrow; New slide, Undo/Redo and Present never leave
the bar. Measured (`scratchpad/visual-audit/slides-toolbar`, read back): `toolbar-single-row`
PASS at 1280×720 light and dark, 28 px tall (572 px wide beside the open workbench — narrow —
`⋯` and Present on one row) and at 1640×960 (932 px, medium). Still open: the page-editor
surface reports two `504 Outdated Optimize Dep` console errors after the pin's `npm install`
(Vite re-optimising; the shots rendered), and `connected-pill` flickers absent while the
gateway pod is restarting — both environment, neither the dock.

## Visual audit (2026-09-23)

The coordinator and every loop pass can now see the UI instead of reading about it.
`scripts/dev/visual-audit.mjs` drives `frontend/`'s Playwright (its own headless Chromium,
never the user's Chrome) across the surfaces this handoff touches, in `data-theme` light and
dark at 1640×960 and 1280×720, and writes every shot plus one contact sheet and a PASS/FAIL
report with numbers. `/visual-audit` (`.claude/commands/visual-audit.md`) is the slash
command that runs it and says how to read it.

**Run.** `node scripts/dev/visual-audit.mjs --out <session scratchpad> [--run <name>]
[--surfaces a,b] [--themes light] [--viewports 1640x960]` from the repo root; :18080, :13001
and :15174 must answer 200. Output: `<out>/visual-audit/<run>/<surface>-<theme>-<w>x<h>[-focused].png`,
`contact-sheet.png`, `report.md` (FAIL list first), `report.json` (raw rects, fonts, colours).
A full pass is ~2 minutes. It never sends, runs or saves anything: the only clicks are into the
composer (for the focused shot), the DM mode tab (Agent mode) and the first Active Now node.

**Surfaces.** documents list · page editor (the "Audit Renderers" doc, found in the list, first
page doc otherwise) · presentation editor `beeca980-…` (connor; when connor only gets the reading
view it opens as frank and says so in `prepared`) · the first Diagram doc · DM `dev-frank` in Chat
and in Agent mode · frank's Active Now split view with the first node selected · the Social
Activity pane · the latest `deck-revise` run from platform-api.

**Checks, each PASS/FAIL with the numbers.** horizontal overflow (`scrollWidth` vs
`clientWidth`); page scroll (`scrollHeight` vs `innerHeight`; INFO on the run page); the
Connected pill; composer edges vs the editor's status bar (page, diagram) or slide toolbar
(presentation) within 2 px; dock inside the viewport (gap to the window bottom); any
`overflow` ancestor cutting the dock; dock/status-bar overlap; font size and weight of the dock
placeholder, mode label, primary button, status-bar text and toolbar select, with a FAIL when a
dock text size differs from the status bar's; contrast of the mode label, placeholder and
primary button measured from the screenshot's pixels (the computed-style ratio beside it — Agent
mode paints a gradient backdrop computed styles cannot see; a disabled button is INFO); canvases
smaller than their box; console errors minus WebSocket/fetch/429 noise. One retry per surface;
a failed surface is recorded and the pass goes on.

## Margin comments → agent: data layer and multi-node (NFR Loop 35 glance, 2026-09-24)

Landed since this review's last entry (2026-09-23) and not described above: a margin comment can be
handed to the page composer ("Ask agent" / ⌥2 / `/agent`, `ff5f0165`), the run's suggestion resolves
the thread on Accept rather than on suggest (`ea9f53d1`), and a margin verdict names one run and
survives the tab closing (`ad2937cb`, `c9d61b97`; platform-api `7993f2b`, `5168b0d`). The multi-node
side is tracked in the NFR doc (`docs/design/nfr/active-now-and-decks.md`), not here:

| Gap | Where it stands |
|---|---|
| One suggestion key per ten-minute bucket, so a verdict resolved other runs' marks | Fixed (NFR #213): per-run keys; verified on 1 and 2 platform replicas. |
| A verdict whose tab closed before it reported left the suggestion `suggested` | Fixed (NFR #214): outbox + `keepalive` + server-side resolve, one resolve run per run across replicas. |
| The verdict outbox is per browser: if its keepalive POST also fails, it is replayed only when that browser reopens the page | Open (NFR #214 "Left"). |
| Marks written under a legacy shared key (before #213) are refused a server-side resolve (409) and settle in the page only when one run holds the key | Open by design (NFR #213); old pages can keep marks nobody can resolve server-side. |
| Closed-tab accept/reject and the linked comment's verdict reply | Fixed (NFR #201): exactly one verdict reply, 10/10 on 2 replicas. |

## One type scale on the Documents surface (2026-09-29)

Reported 07:19 with a screenshot: "there is inconsistent type too". The Workspace rail (`NavRail`)
drew the `railType` scale (2.398.0 — the smaller one the user preferred) while the DOCUMENTS rail
beside it drew 15px, and the editor head mixed 15px tabs with 14px crumbs that asked for 13px.
Fixed in ui-components 2.407.13 (`0aaa4beb`) and realtime-examples `a26da055`: the explorer's quick
views, trees and Manage list use the new `ConversationShelf` / `TreeView size="rail"`,
`WorkspaceRail heading="label"` is the rail group label, `EditorShell` tabs are `Tabs md` (the
section band's `NavTabs` size) and its folder path is `Breadcrumbs size="sm"` (the "Saved …"
line's step). The title stays on the mockup's 20px bold (documents-detail PLAN §Head).

Measured live (Playwright computed style, `/documents/cffb0961…?type=page` — "audit-file-menu
renamed" under Sprint planning / Meetings — at 1640×960; `scripts/dev/visual-audit.mjs --surfaces
documents-list,documents-folders` shot light/dark at 1640×960 and 1280×720, same sizes):

| Element | Before | After | Step |
|---|---|---|---|
| Workspace rail items (Documents, Inbox…) | 13px/500, 36px rows | 13px/500, 36px rows | `RAIL_ITEM_TEXT` |
| Workspace rail labels (WORKSPACE, WORK) | 11px/600 caps | 11px/600 caps | `RAIL_GROUP_LABEL` |
| DOCUMENTS rail heading | 15px/600 caps | 11px/600 caps | `RAIL_GROUP_LABEL` |
| DOCUMENTS count (180) | 11px chip | 11px/500 plain | `RAIL_GROUP_COUNT` |
| All documents / Recent / Shared with me | 15px/400–500, 36px | 13px/500, 36px | `RAIL_ITEM_TEXT` |
| FOLDERS / MANAGE / TRASH labels | 11px/600 caps | 11px/600 caps | `RAIL_GROUP_LABEL` |
| Folder tree rows | 15px/400, 32px rows | 13px/500, 36px rows | `RAIL_ITEM_TEXT` + 36px pitch |
| Tree counts / ages (10, 4d) | 13px | 12px/500 | `RAIL_ITEM_COUNT` |
| Templates / Data types | 15px/400, 36px | 13px/500, 36px | `RAIL_ITEM_TEXT` |
| Document title | 20px/700 | 20px/700 | EditorShell `md` (mockup) |
| Tabs (Editor, Comments, Versions, History) | 15px/500 | 14px/500 | `Tabs md` = `NavTabs` |
| Folder path (Sprint planning / Meetings) | 14px/400 | 13px/400 | `Breadcrumbs sm` |
| "Saved 4 days ago", Draft pill | 13px | 13px | meta step |

Same pass, the red "The document status could not be loaded. Document not found" banner: platform-api
answers 404 on `GET /api/documents/:id/lifecycle` when the caller may not read the document under
`document:read` (the document is dev-connor's with no editors/viewers; the screenshot session was a
random example identity). The dev gateway lets example identities open any CRDT
(`authorizeDocumentOperation` falls back to the channel rule outside production), so the editor
worked under an error. Every gateway-created document has its `crdt-documents` row and a missing
lifecycle row reads as implicit draft, so there is no unregistered-record path. `ef13fa53`: a 404 is
the quiet default — no pill, no banner, More › Review › "Submit for review" disabled with the reason
(`lifecycleUnavailableReason`, ui-components 2.407.13). Verified live: the screenshot's document
as another identity (no banner, disabled row), a fresh page as its creator (200, Draft pill) and the
same page as someone else (no banner, disabled row). The visual audit's remaining FAILs on these
surfaces are unrelated: a 400 console error and the composer dock's 12px Send beside 15px toolbar
controls.

## The Documents rail becomes the Org app's stacked rail (ui-components 2.407.30, 2026-09-29)

Cross-app rail parity: the explorer's second column (`DocumentExplorer.tsx`) no longer draws a
`TreeView size="rail"` with kind icons, per-row avatars and a `ConversationShelf`; it is one
`StackedRail` — the concise stacked rail the Org app's /iq/library uses — with Views, one group
per root folder (or per type in Types view), Trash and Manage. Measured on `/documents?as=connor`
(Folders view) at 1280×720 and 1640×960, light and dark (the numbers are the same at both sizes):

| Element | Before | After |
|---|---|---|
| Rail width | 300px (`railWidth="md"`) | 264px (`ms`, the Org catalog rail) |
| Document / nested-folder row | 36px, 13px/500, kind icon | 32px, 13px/500, no icon (`RAIL_NAV_ITEM_CLASS`) |
| Row age / count (4d, 5) | 12px | 12px (`RAIL_ITEM_COUNT`) |
| Root folder (Sprint planning 10) | 36px tree row, 13px/500, folder icon | 32px group heading, 11px/600 caps, plain count (`RAIL_GROUP_LABEL`) |
| All documents / Recent / Shared with me | shelf rows, no caption | 32px rows under a 28px VIEWS caption (11px/600 caps) |
| FOLDERS caption + `+` | 11px/600 caps | gone — each root folder is its own caption; New folder is in the rail ⋯ and each folder's ⋯ |
| Templates / Data types | pinned footer, folder icons | last group (MANAGE), words only |
| Rail heading (DOCUMENTS 186, +, ⋯, ‹) | 11px/600 caps | unchanged |
| Presence | avatars on each document row | avatars on the folder's heading (everyone in any document under it) |

Screenshots: `stacked-rail-{before,after}-documents-{light,dark}-{1280x720,1640x960}.png` and
`stacked-rail-{before,after}-page-*.png` (Auth architecture open, its row tinted current).

Behaviour kept and checked live: drag a document before/after a sibling (the reorder wrote a new
`positionBetween` position and the row came back when dragged again), drop a document on a folder
heading (moved Auth migration → Observability and back; counts followed), the row ⋯ (Open, Versions,
Rename, Move to, View details, Share to), keyboard (one tab stop, Up/Down across captions and rows,
Left folds a folder), the current-row tint, Trash collapsed by default with its count. Drag is
StackedRail's pass-through; the rules are the explorer's (`dropPositionIn`, `planDrop`,
`canDropFolderNode`, `planFolderMove`, `planMove`), and the drop cue is two data attributes
(`data-drop`, `data-status`) styled from the rail's class list.

### The Org rail's geometry and presence back on rows (ui-components 2.407.33, 2026-09-29)

ui-components pinned to `a1291afc` (2.407.33): StackedRail rows are the Org rail's SubNavLayout row
(36px pitch, 3px edge + 14px inset, primary edge on the current row over the tint) and
`StackedRailRow.trailing` exists. The explorer now sets `railWidth="xs"` (220px; one `ExplorerLayout`
serves `/documents` and `/documents/:id`), drops its own `px-2` on the rail (the rows carry the inset
and span the rail edge to edge), and draws presence through `railPresenceFor` (`folderTreeModel.ts`):
a document row shows who is in it (`PresenceAvatars size={20} maxVisible={3}`, the pre-swap source
and component) in its `trailing` slot; a folder (root group heading or nested folder row) shows
everyone under it only while folded, so nothing is shown twice when open and nothing is lost when
folded.

Measured live on :15174 as alice (Playwright, light and dark; bob in Auth architecture, carol in
Migration brief), the same at 1280×720 and 1640×960 on `/documents` and on Auth architecture open.
x values are from the rail's left edge.

| Element | Before (2.407.32) | After (2.407.33) |
|---|---|---|
| Rail width | 264px (`ms`) | 220px (`xs`) |
| Row / heading pitch | 32px | 36px (row 36, heading 36) |
| Level-0 row text x | 18 | 17 (3px edge + 14px) |
| Folder caption caret x / label x | 18 / 36 | 17 / 35 |
| Level-1 text x | 36 | 35 |
| Level-2 text x | n/a | 53 (temporary folders Meetings › rail33 probe L1 › L2, created and deleted for the measurement; level-1 folder caret at 35) |
| Font weight: non-current rows / current row / captions | 500 / 600 / 600 | 500 / 500 (tint + primary edge) / 600 |
| Presence, Auth migration open | on the heading (BM, CJ), none on rows | on Auth architecture's row (BM, 20px, 14px from the row's right edge) and Migration brief's (CJ); none on the heading |
| Presence, Auth migration collapsed | on the heading | on the heading (BM, CJ) |

Frame (the Org reference: second rail flush, full height, trail in the pane header): the rail frame
(`document-explorer-frame-rail`) is at x=0, top 53 (the app header's bottom, `app-shell-content`'s
top) and bottom = the viewport bottom (720 / 960), before and after; no padded ancestor between the
rail and `<main>` (all 0px); no breadcrumb row above the rail — on an open page the folder trail
(`editor-shell-path-crumbs`, "Auth migration") sits in the pane header at x=539, y=71. Already 1:1,
nothing changed.

Checks: `type-audit.mjs` 17 paths, V1–V5 all 0; `visual-audit.mjs --surfaces
documents-list,documents-folders` light/dark at 1640×960 and 1280×720 — 12 FAIL, none from the rail:
the known 400 console error on every shot, and a horizontal overflow at 1280×720 (`<main>` 1587px on
the list, 1463px on a page, driven by the composer's input line; it was 44px wider before this
change, so it predates it); `chat-call-shelf` 14/14.

Not 1:1 at 220px: the rail heading reads "DOCUM… 187" (the ExplorerLayout heading's label truncates
beside its count and three 28px actions), and a folded group with presence plus its always-visible ⋯
truncates its caption ("AUTH MIGRA…"). The second is queued in ui-components (reveal group actions on
hover/focus like the row menu).

Screenshots: `stacked-rail-33-{before,after}-{documents,page}-{light,dark}-{1280x720,1640x960}.png`,
`stacked-rail-33-{before,after}-collapsed-light-1640x960.png` (Auth migration folded) and
`stacked-rail-33-after-levels-light-1640x960.png`.

## Documents: no horizontal overflow, no 400 on load (ui-components 2.407.35, realtime-modules 0.98.8, 2026-09-29)

The two classes the visual audit had reported on every Documents shot since the stacked-rail entry above.

**Horizontal overflow at 1280×720 (list 1587px, open page 1463px).** Not the composer. Measured with
Playwright: every element past the window was an ancestor chain up to `<main>`; with `main { min-width: 0 }`
injected, `scrollWidth` fell to 1280 on both surfaces and the only content wider than its box was the
list's truncated snippet lines (min-content up to 1049px) and, on a page, the `DocumentToolbar` (it
measures its own room, and the widened box told it everything fit). Root: ui-components
`AppShell.tsx:180` — `<main>` is a `flex-1` item of the body row with the automatic minimum width, i.e.
its content's min-content, so any nowrap line widened the page. Fix: `min-w-0` on `<main>`
(ui-components **2.407.35**, `84fbc7cb`; pinned here in `6e476d1c`, now carried by 2.407.36). After it the
toolbar measures 978px of room at 1280 and folds into ⋯; the docked composer fits its column on both
surfaces. `scripts/dev/composer-live-check.mjs` now asserts `scrollWidth === clientWidth` on All
documents and a page, idle and focused, light/dark × 1280×720/1640×960 (16 checks).

**The 400 on every load.** CDP network log: `GET :13001/api/video/sessions/document/` (empty id) on
`/documents` and the inbox (`/social/chat`), none on an open page. Caller: `DocumentCallController`
(`frontend/src/components/doc-editor/call/DocumentCallController.tsx:84`) is mounted app-wide and passes
`documentId: ''` until a document has been opened; realtime-modules `useDocumentCall` read the document
listing and sent `call` `status` with an empty `lobbyName` regardless
(`src/client/video/useDocumentCall.ts` — `readPlatformSession`, `sendStatus`, the discovery poll, the
reconnect re-announce). Fix in the hook: `''` means no document yet — no listing read, no call read
without a lobby, no `status` until an id arrives (realtime-modules **0.98.8**, `84904fd`, tag
`realtime-modules-v0.98.8`; test: no PA read and no `status` with `''`, including after `refresh()`,
both sent once the id arrives). Frontend pin only; the gateway's pin is unchanged (client-only fix).

**Checks.** Live (:15174, both viewports): `/documents`, an open page and `/social/chat` — 0 console
errors, 0 4xx, 0 empty-id requests or empty-lobby `status` frames, `scrollWidth === clientWidth`.
`visual-audit.mjs --surfaces documents-list,documents-folders`: **12 FAIL → 0** (4 overflow + 8 console
400). Full audit: 7 FAIL, none overflow or console — the presentation dock's type step (4) and the
pipelines composer's placeholder contrast/type (3); `active-now-split` timed out waiting for its node.
`composer-live-check.mjs` (ONLY=alldocs,doc): 0 failures. `npm run typecheck`, `npm run build` clean;
vitest `src/components/doc-editor` 846/846 (the MessagesPage suites fail on unchanged main too — their
`realtime-modules/client` mock lacks `useYjsDoc`). `type-audit.mjs` 17 paths, V1–V5 0.
`chat-call-shelf` 13/14 on the full run, A15 (SFU-down hang-up) failed once and passed alone.

### Agent mode by default, answered as a proposed edit (ui-components 2.407.34 → pinned 2.407.36, 2026-09-29)

The page composer (document and work-item contexts) now arrives in Agent mode; Chat is ⌥1 or the
mode menu. A diagram, whose preset turns Agent off (`DIAGRAM_AGENT_UNAVAILABLE`), still falls back
to Chat with the reason. An instruction goes to `POST /api/documents/:id/agent-edit` as before; the
run's answer is now drawn in `EditorShell.proposal` (between the page and the dock) as
`ProposedEditStrip`:

- In flight (received / running / awaiting approval): one `streaming` item, summary = the instruction.
  Its Cancel only hides it — there is no cancel route for a pipeline run.
- Completed: one `ready` item per change. A change is a suggestion mark the run wrote
  (`agent:haiku~<runId>[.n]@…`, one per section editor, the same rows the Suggestions tab lists):
  `kind` insert for an insertion, replace for a replace / delete / format change; `anchor` = the
  marks' `{from, to}`; `content.text` = the inserted blocks (a pure deletion previews
  `Removes “…”`); `summary` = the instruction (the run's own detail is "Done").
- Apply / Discard call the suggestion registry's `acceptOne` / `rejectOne` — the function the
  Suggestions tab's Accept / Reject call — and a verdict in the tab settles the same item (the
  registry's `onResolved`). Apply all / Discard all for more than one. An applied item shows
  "Applied" for 4 s.
- A failed, rejected or no-op run proposes nothing; the task strip under the strip says why.
- No Revise: the agent-edit route takes an instruction only (no selection, no prior proposal).

Live on :15174 as alice, real model (platform-api `/health` model check ok), scratch page
`179abff3-…` ("Proposed-edit probe (scratch)"), light/dark × 1280×720/1640×960:
`ONLY=proposal PROPOSE_DOC=… composer-live-check.mjs` 16/16 — arrives in Agent (mode control
"Agent"), a `streaming` item in `editor-shell-proposal` within 15 s, a `ready` item in ~3 s, Apply
resolves the run's mark in the page (marks 4 → 3) and the item reads Applied. `ONLY=doc` 0 failures
(Agent on arrival at all four). Screenshots: `proposed-edit-{streaming,ready,applied}-{light,dark}-{1280x720,1640x960}.png`.

Found on the way, not fixed here (ui-components): typing into the composer in Agent mode with
zero-delay synthetic keystrokes throws "Maximum update depth exceeded" from RichChatComposer's
`onUpdate`; reproduced on 6e476d1c (before this change) with Agent picked by hand, gone at 15 ms a
key. The live check types at 20 ms. The task strip still reads "Suggested — review it on the page"
after the proposal is applied.

Checks: `npm run typecheck`, `npm run build` clean; vitest `src/components/doc-editor` +
`src/editor/suggestions` 941/944 (deckApi and presentationDocumentPaging fail the same on unchanged
main); `type-audit.mjs` 17 paths, V1–V5 0; `chat-call-shelf` 6/7 on the full run, A15 (SFU-down
hang-up) failed once and passed alone.

## 2026-09-29 — a reader is not offered Agent mode (67ae2984)

/agent-edit needs document:edit, so the page composer now asks the page's one access answer
(`documentAccess.ts` `accessRoleOf` → `roleCanEdit`, the same role that sets Read mode and locks
the canvas): owner (`createdBy`, by socket or person id), the documents list's `editors`, and a 404
on the lifecycle read. A reader opens in Chat; Agent is listed off with "You can read this page —
ask an editor to run the agent."; `/doc` is off with the same reason; no proposed-edit strip. Live
on :15174, "Composer verify page": alice (owner, lifecycle 200) → Agent, canvas editable; bob
(lifecycle 404) → Chat, Agent disabled with the reason, canvas read-only. Screenshots:
`reader-mode-{composer,menu}-{alice,bob}-light-1280x720.png`.
