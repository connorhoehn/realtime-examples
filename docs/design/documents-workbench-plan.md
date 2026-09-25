# Documents workbench — build plan (2026-09-24)

Target: `docs/design/documents-workbench-mockup.png` (1672×941) + `documents-workbench-spec.md`. Base: worktree `realtime-examples-wt-docs`, branch `feat/documents-prompt-workbench` @ `a1f8613e`. Frontend pins: `frontend/package.json:28` realtime-modules `3975c7c` (0.95.7), `:29` ui-components `github:connorhoehnslalom/ui-components#9bfd2f73` (2.388.4). Library origin/main is `ba017365` (2.389.1). 2.389.2 is being released from `../ui-components-wt-guide2`, which edits `ExplorerLayout`, `RailSectionHeader`, `Banner` and `ScopeHeader`.

## 0. Gate: this surface is already in flight elsewhere
- `realtime-examples` main checkout (uncommitted, do not touch) has a PLAN.md section "WS-K (All documents mockup)". It sets up lanes L1 (rails + Documents panel), L2 (header, search, results) and L3 (composer + multi-source deck run), and a shared `usePromptContext` contract.
- The same session's uncommitted frontend diff already makes these changes:
  - Removes the rail search (`DocumentExplorer.tsx:1228`).
  - Changes folder counts from `badge` to `meta` (`:631`, `:639`).
  - Adds "All documents" to the views (`:900-903`).
  - Adds `Folders +` (`:947`).
  - Changes `railHeading` to `'label'` and `railWidth` to `'md'`.
  - Removes icons from the Workspace rail and opens it by default from 1440px (`AppLayout.tsx:476-531`, `sidebarPreference.ts:53-82`).
- Library worktree `.../scratchpad/uic-l1-alldocs` (uncommitted) touches `ExplorerLayout.tsx`, `WorkspaceRail.tsx`, `NavRail.tsx` and `ConversationShelf.tsx`, and its doc comments say "Since 2.390.0".
- Empty `l2-docsearch` branches exist for `re/`, `uic/`, `pa/` and `rm/` under `.../scratchpad/l2/`.
- **Action:** the parent confirms with the user whether this plan replaces WS-K L2/L3 or merges into it. Either way:
  - (a) L1 files and the four L1 library files belong to WS-K, so this plan doesn't edit them.
  - (b) This plan uses the WS-K `usePromptContext` contract exactly as written.
  - (c) The library release number is "the next minor on origin/main at release time" (2.390.0 or 2.391.0), never hardcoded.

## 1. Element by element

"Existing" means verified in library source at origin/main `ba017365` and, where noted, in the dist installed in the main checkout (2.388.4) before it was emptied during my read.

| Mockup element | Today (file:line) | Renders with |
|---|---|---|
| Top bar brand + tabs, Documents selected | `AppLayout.tsx:627` AppShell, `NavTabs` subheader `:776-788` | Existing `AppShell`, `NavTabs`. No change. |
| Connected, Call, Transcribe, theme, Sign Out | `AppLayout.tsx:702-765` | Existing `ConnectionPill`, `CallToolbarControls`, `Button`. No change. |
| "CH Connor ▾" avatar menu | `AppMenu` hamburger `AppLayout.tsx:767` | Existing `UserMenu` (`shared/UserMenu.tsx:34`, avatar only). **New prop** `showName?: boolean` draws initials, first name and a chevron. Optional slice S9; needs the user's OK (it replaces the hamburger on every page). |
| Workspace rail (groups, Documents selected) | `sidebarPreference.ts:103-115`, `NavRail` `AppLayout.tsx:805-830` | Existing `NavRail`, plus WS-K's `size="md"`. Owned by L1. |
| "DOCUMENTS 137" + + ⋯ ‹ | `DocumentExplorer.tsx:1249-1274`, count `:1023-1025` | Existing `ExplorerLayout` railTitle/railCount/railActions, plus WS-K's `railHeading="label"`. L1. |
| Views: All documents / Recent / Shared with me | `DocumentExplorer.tsx:898-913`, `:986` (quickView swaps the rail's contents) | Existing `ConversationShelf` (plus WS-K's `plain`). **Behaviour change (S4):** a view filters the MAIN list through `?view=`; it no longer swaps the rail. |
| FOLDERS + and tree with counts | `:945-955`, `folderTreeModel.ts:92-132` (includes document rows) | Existing `TreeView` (`TreeNode.meta`, `TreeView.tsx:49`), `FileKindMark kind="folder"`. **App change (S5):** `folderTreeNodes({ leaves:false })` so the tree shows folders only. Selecting a folder sets `?folder=`, and the link-handling code at `:659-670` already exists. |
| MANAGE (bottom-pinned): Templates, Data types | `DocumentExplorer.tsx:1232-1240` | Existing `ExplorerLayout.railFooter`, `RailSectionHeader`, `ConversationShelf`. Already matches. |
| "All documents" + 137 pill | `DocumentListPage.tsx:680-693` (Breadcrumbs + description + "+ New document") | Existing `PageHeader size="lg" badge={<Chip tone="neutral">{count}</Chip>}`. Title follows the view or folder: "All documents", "Recent", "Shared with me", or the folder name. |
| Upload (secondary, upload icon) | none | **NEW** `FilePickerButton` + **NEW** `UploadIcon`. |
| New ▾ (primary, +) | `DocumentListPage.tsx:687` button + `NewDocumentModal` `:1145` | Existing `DropdownMenu` + **NEW** `triggerVariant:'primary'`. Items: Page / Presentation / Diagram (open the existing `NewDocumentModal`), New folder. |
| Full-width search, ×, filter button | `DocumentListPage.tsx:709-715` (w-64, title only) | Existing `SearchInput size="md"` + `IconButton` + **NEW** `SlidersIcon`. The filter button opens a `DropdownMenu`: Type (Page/Presentation/Diagram), Owner (Me), Layout (List/Table). |
| "6 results · Relevance ▾" | `:717-721` ("N of M" in a SectionLabel) | Existing `Text` + `DropdownMenu` + **NEW** `triggerVariant:'link'`. Options: Relevance (only while there's a query), Recently updated, Name. |
| Result rows (icon, title, description, folder · age, Added/Add, current row) | `Table` `:840-1140` | **NEW** `DocumentResultList` + **NEW** `AttachToggle`. Marks come from existing `FileKindMark` (+ **NEW** kind `'pptx'`, **NEW** `PptxIcon`). Age from existing `formatSourceAge` (`SourceCard.tsx:51`). |
| Helper line | none | Existing `Text` (tone tertiary) in the new pane's `footnote` slot. |
| Composer card, indigo focus outline | page dock only: `DocumentComposerDock.tsx:572-640` | Existing `FloatingComposerDock` + `RichChatComposer` with **NEW** `toolbar="prompt"`: the docked-card layout without a mode menu. |
| Attachment chips (doc icon, name, ×) | the dock's single context chip `:598-605` | Existing `ComposerReferences` (`references` / `onRemoveReference`) + **NEW** `ComposerReference.kind` (FileKindMark glyph) + **NEW** `appearance:'outline'` (bordered 36px box). |
| + chip | none | **NEW** `referenceAdd` on `RichChatComposer` / `add` on `ComposerReferences`. It draws a + button that opens the existing `WorkSearchPicker` (`work/WorkItemMetaBar.tsx:136`). |
| `/workflow presentation-deck` inline token | existing: `RichChatComposer` `inlineCommand` (source ~2471-2495; only when `docked`, ~1883/1933) | Existing. S1d makes `toolbar="prompt"` count as docked. |
| Toolbar B I code link attach · Workflow ▾ · / commands · Send → | `toolbar="editor"` (also list/quote); Workflow via `triggerClassName` workaround `DocumentComposerDock.tsx:609-625` | **NEW** preset `prompt`: B, I, code, link, attach, then a divider, `toolbarExtras`, `/ commands`. Workflow ▾ = `DropdownMenu triggerVariant="secondary"`. **NEW** `attachAction` so the paperclip opens the same document picker instead of the file picker. |
| Drag a row onto the composer | none | **NEW** `DocumentResultList` rows are draggable and call `writePromptContextDrag`. **NEW** `RichChatComposer.referenceDrop` gives the drop highlight and calls `readPromptContextDrag`. |

## 2. Data and wire

- **Document list.** Keep the existing `useDocuments` (`frontend/src/hooks/useDocuments.ts:178`), which rides the CRDT `listDocuments` → `documentList` frame (realtime-modules `src/server/CRDTService.ts:481-491`). That frame is already read-authorized per document and already carries `description` (`DocumentMetadataService.ts:118`). Counts (137, the view counts) are `documents.length` / `folderStore.totalCount`, exactly as `DocumentExplorer.tsx:1023-1025` computes them today. Never hardcode them.
- **Search (no new endpoint).** A new pure `rankDocumentSearch(docs, query, { order })` in realtime-modules `src/client/documents/search.ts`, plus `useDocumentSearch({documents, query, sort, order})`.
  - Relevance tiers: exact title, then title prefix, then title word, then title substring, then description word, then description substring.
  - Ties break on folder-tree order (depth-first folder `position`, then document `position`). That reproduces the mockup order: the title hit "Release plan" first, then Meetings, Release assets, Auth migration.
  - Other sorts: `updated` (newest first), `name`.
  - Empty query: the default sort is `updated` and "Relevance" is hidden.
  - Server-side full-text search is out of scope; note it as follow-up.
- **Folders and counts.** Existing `useDocumentFolders` (realtime-modules `src/client/documents/folders.ts:214`; gateway `src/realtime-fanout/document-folders/DocumentFolderService.ts`). Counts are derived by the server and client (`folders.ts:178-200`).
  - **Don't subscribe twice.** `DocumentExplorer` (`:594`) exposes `{folders, placements, folderOf, totalCount}` through a new `DocumentsExplorerDataContext` (file `explorer/explorerData.ts`) that the Outlet pane reads.
  - A row's folder label is `folders.find(f => f.id === placements[id]?.folderId)?.name ?? 'Unfiled'`.
- **Views.** URL state on `/documents`: `?view=all|recent|shared&folder=<id>&q=<text>&sort=relevance|updated|name`. Recent and Shared use the existing `recentDocuments` / `sharedWithMe` (`folderTreeModel.ts:214`, `:244`). A new pure module `explorer/documentWorkbenchModel.ts` does `resultsFor(...)` → `DocumentResultItem[]`.
- **Attached documents (the "prompt context").** Per WS-K: ui-components `usePromptContext(scope='documents')`.
  - A module-level store read through `useSyncExternalStore`.
  - Persisted in `sessionStorage['uic:prompt-context:documents']`.
  - Capped at 10 documents.
  - Items `{id,title,kind}`.
  - It isn't server state and it isn't a realtime-modules hook: nothing goes over the network, and it has to survive opening a document and coming back.
  - The server re-authorizes every id when the run starts.
- **Drag to attach.** HTML5 drag and drop with MIME `application/x-uic-prompt-context` (a JSON array), plus a `text/plain` title fallback. The keyboard and screen-reader equivalent is the Add toggle.
- **`/workflow <name>` resolution.**
  - Reuse `frontend/src/chat/commands/workflowCommand.ts` (`workflowChoices`, `parseWorkflowDraft`, `withWorkflowLine`) over `usePipelineCatalog` (realtime-modules `pipelines/usePipelineCatalog.ts:197`).
  - On this page, filter to entries whose `tags` include `sources:documents`. That tag is **new**, and the catalog summary already has `tags` (`catalog.ts:259`).
  - A name that doesn't match gets the existing error text (`DocumentComposerDock.tsx:385`).
- **How attached documents become run inputs.**
  - **New** realtime-modules `useWorkflowLaunch({apiBaseUrl,idToken})`. `launch({pipelineId, instruction, sources, target?, requestId})` calls `POST /api/pipelines/:pipelineId/runs` (existing, `platform-api/src/routes/pipelineTriggers.ts:214`, idempotency scope `pipeline-trigger` at `:219`) with header `Idempotency-Key: <requestId>` and body `{ triggerPayload: { instruction, sources:[{kind:'document',id}], documentId?: target } }`.
  - The server pins `requestedBy` (`:296`).
  - Run progress uses the existing `usePipelineRunStatus`.
  - For a pipeline whose `kind === 'presentation'`, the frontend first creates the deck row through the existing `createDocument({type:'presentation', title})` (the diagram-generate pattern, `platform-api/src/documents/diagramGeneratePipeline.ts:1-5`) and passes its id as `documentId`.
- **Platform: new pipeline `presentation-deck`.** Registered in `platform-api/src/pipeline/systemPipelines.ts:30`; tags `['sources:documents']`, kind `presentation`, workType `documents`.
  - Steps: read sources → draft → write v1 → publish.
    - Read sources: up to 10, each checked for `document:read` as the requester.
    - Draft: `buildDeckFixture` with `DeckFixtureFrom.documentIds?: string[]` (extend `deckFixture.ts:37`, `readFixtureMaterial` `:187`), honouring slide counts in the instruction via `deckConstraints`.
    - Write v1: the same revision write as `deck-revise`, with `expectedHead` null and `requestId` idempotent. Requires `canEditDocument` on the target.
  - Refusals name the document that can't be read.
- **Platform: trigger hardening.** `POST /api/pipelines/:id/runs` with `triggerPayload.sources` must run the same readability check as run drafts. Pull `assertSourcesReadable` out of `runDrafts.ts:225` into `src/routes/runSourceAccess.ts` and call it from both routes.
- **Upload.** `FilePickerButton accept=".md,.txt,.json"` → `createDocument({type:'page', title:<file name>})` → existing `POST /api/documents/:id/import {format:'markdown'|'json', content}` (`documentImportExport.ts:105`). Other file types get a toast explaining what's supported; .pptx import isn't supported.
- **New.** The existing `NewDocumentModal` path (`App.tsx:975-1010` `onCreateDocument` / `onCreateFromFixture`), plus "New folder" through `folderStore.createFolder`.

## 3. Slices, in dependency order

**S0 Coordination (gate, not code).** Resolve §0. Create fresh worktrees; never touch the main checkouts:
- `~/Projects/ui-components-wt-workbench` (from origin/main after 2.389.2 lands)
- `~/Projects/realtime-modules-wt-workbench`
- `~/Projects/platform-api-wt-workbench`

Run `npm ci` in the worktrees, including `realtime-examples-wt-docs/frontend`, which has no `node_modules` of its own.

**S1 ui-components: one batched release (sub-slices S1a/S1c/S1e can run in parallel; S1b and S1d come after S1a+S1c; one release commit).**
- **S1a** `src/components/ui/Icons.tsx` + root export at `src/index.ts:109`: `UploadIcon`, `SlidersIcon`, `CheckIcon`, `PlusCircleIcon`, `PptxIcon`. `FileKindMark.tsx:24` gets `FileKind | 'pptx'`: a red-orange "P" tile in the `tinted`/`plain` variants. Tests: each kind renders and has an aria label.
- **S1b** `src/components/documents/AttachToggle.tsx`:
  ```ts
  { attached: boolean; onToggle(): void;
    labels?: { add: string; added: string }; size?: 'sm'|'md';
    'aria-label'?: string }
  ```
  `aria-pressed`. Attached: pale indigo, check icon, "Added". Not attached: outlined, plus-circle icon, "Add".

  `src/components/documents/DocumentResultList.tsx`:
  ```ts
  { items: DocumentResultItem[]; currentId?: string|null;
    onOpen(id): void; onToggleAttach?(item): void;
    draggable?: boolean;                   // uses writePromptContextDrag
    rowMenu?(item): DropdownMenuSection[]|null;
    emptyState?: ReactNode; 'data-testid'?: string }
  DocumentResultItem { id; title; description?; kind: FileKind;
    folder?: string|null; updatedAt: string|number|Date;
    attached?: boolean }
  ```
  - Rows are about 85px, with a 40px mark.
  - The title is the row button. The toggle and ⋯ sit outside the button.
  - "Added" is always visible. "Add" appears on hover, focus-within or the current row.
  - The current row has a pale indigo fill and a 3px left bar.
  - Roving tab stop, as in `GroupedList`.

  Tests: open vs toggle don't cross-fire; drag writes the MIME payload; keyboard up/down/Enter; the hover-reveal class. Also a story.
- **S1c** `src/hooks/usePromptContext.ts`: exactly the WS-K API (`items, add, remove, has, toggle, clear`, cap 10, sessionStorage, blocked storage falls back to memory) + `PROMPT_CONTEXT_DRAG_TYPE`, `writePromptContextDrag`, `readPromptContextDrag`. Root export. Tests: two hook instances stay in sync; the cap; storage throws.
- **S1d** `src/components/social/RichChatComposer.tsx` and `ComposerReferences.tsx`:
  - `toolbar: 'prompt'`: docked card without modes. The docked condition (around line 1883) becomes `(menuModeRow && toolbar==='editor') || toolbar==='prompt'`. References sit on a full-width top row; the inline command token stays; no list or quote buttons.
  - `referenceAdd?: { label: string; search(q): Promise<ComposerReferenceCandidate[]>|ComposerReferenceCandidate[]; onPick(c): void }`.
  - `referenceDrop?: { accepts(dt: DataTransfer): boolean; onDrop(dt: DataTransfer): void; hint?: string }`.
  - `attachAction?: () => void`.
  - `ComposerReference.kind?: FileKind`.
  - `ComposerReferences.appearance?: 'tint'|'outline'`.
  - `ComposerReferences.add` (the + chip with `WorkSearchPicker`). The row renders while `add` is set, even with no references.

  Tests: prompt preset buttons; the token is inline with `toolbar="prompt"`; drop calls `onDrop` only when `accepts` is true; the × and + controls have accessible names. Regression: `toolbar="editor"` snapshots unchanged.
- **S1e**
  - `DropdownMenu.triggerVariant?: 'default'|'primary'|'secondary'|'link'`.
  - `src/components/shared/FilePickerButton.tsx`: `{ accept?; multiple?; onFiles(files: File[]); variant?; size?; icon?; children }`.
  - `src/components/layout/PaneWithDock.tsx`: `{ header; toolbar?; children; footnote?; dock?; 'data-testid'? }`. The header is pinned, children scroll, the footnote sits above the dock, and the dock is pinned to the bottom with the same gutter as `FloatingComposerDock`.
  - Optional: `UserMenu.showName`.
- **Release.** Bump `package.json` to the next minor; run `npm test`, `npm run lint`, `npm run build`, `npm run snapshot:exports`; add a CHANGELOG entry; commit including `dist/` in ONE release commit, following the repo's CLAUDE.md rule; push to origin/main.
- **Acceptance:** `git show <sha>:dist/index.d.ts | grep -c "DocumentResultList\|usePromptContext\|FilePickerButton\|PaneWithDock"` returns ≥4. `grep "'pptx'" dist/shared.d.ts` matches.

**S2 realtime-modules (parallel with S1).** Add `src/client/documents/search.ts` (`rankDocumentSearch`, `useDocumentSearch`, `DocumentSearchSort`) and `src/client/pipelines/useWorkflowLaunch.ts` (`launch`, `busy`, `error`, `runId`; a 409/4xx surfaces the server message), exported from `src/client/index.ts`. Release 0.96.0.
- Tests: the mockup fixture ("release" over the 6 seeded docs plus distractors) ranks in mockup order; launch sends the `Idempotency-Key` and replays the same key on retry.
- Acceptance: `npm test` passes; the export snapshot includes both.

**S3 platform-api (parallel with S1 and S2).**
- Files: `src/deck/presentationDeckPipeline.ts` + `presentationDeckDefinition.ts`, `systemPipelines.ts:30`, `deckFixture.ts:37,187` (`documentIds`), `src/routes/runSourceAccess.ts`, `pipelineTriggers.ts` (check sources), `runDrafts.ts:225` (use the shared helper).
- Tests: an unreadable source → 403 naming it; target not editable → 403; the same requestId replays; the lint in `assertSystemPipelinesLint` passes.
- Acceptance (read-only against the live pod): `curl -s :13001/api/pipelines/defs | jq '.pipelines[]|select(.id=="presentation-deck")|.tags'` shows `["sources:documents"]`.

**S4 frontend: pin bump + data model (after S1 and S2).**
- Bump `frontend/package.json:28-29`, then run the four checks in the repo's CLAUDE.md: SHA still pinned, `shasum` of the dist matches, dev server restarted.
- Add `explorer/explorerData.ts` (context), `explorer/documentWorkbenchModel.ts` (+ tests), and URL-driven views in `DocumentExplorer.tsx:896-913`.
- Acceptance: `npm run typecheck` (never `tsc --noEmit`) and `npx vitest run src/components/doc-editor`.

**S5 frontend rail (L1 / WS-K; parallel with S6 and S7).** `folderTreeModel.ts:92` gets a `leaves:false` option and `DocumentExplorer.tsx:617-641` uses it. Everything else is in the WS-K diff.

**S6 frontend main pane (after S4; parallel with S7).**
- Rewrite the render of `DocumentListPage.tsx:666-1145` into `PaneWithDock`: header, search row, results bar, `DocumentResultList`, footnote, dock.
- Keep the table behind `?layout=table`, so bulk selection, the ⋯ row menu and the tests `__tests__/DocumentListPageBrowse|RowAdmin|Layout.test.tsx` still have a home. Update the tests.
- `App.tsx:931-1010` passes `idToken` and `createDocument` through.

**S7 frontend composer (after S3, S4; parallel with S6).**
- New `components/doc-editor/explorer/DocumentsPromptComposer.tsx`: bindings only, no markup of its own. It uses `FloatingComposerDock` + `RichChatComposer toolbar="prompt"`, `usePromptContext`, `useWorkflowLaunch`, `usePipelineCatalog`, the workflow command, and a `TaskStrip` for the run. When the run finishes, it offers "Open deck".
- Change the wording in `workflowCommand.ts:66-68` to "Run a pipeline on the attached documents" when the command is used on this page.
- Tests: Send with no workflow → error; Send with a workflow and 3 chips → `launch` gets 3 sources and a deck target; × on a chip flips the row back to Add.

**S8 seed + visual audit (after S6 and S7).**
- `scripts/seed-documents-workbench.mjs` sets the six mockup descriptions through the gateway's `updateDocumentMeta` (`DocumentMetadataService.ts:233` allows `description`) and never deletes anything. Run it after `seed-documents-folders.mjs`.
- Add a surface `documents-workbench` to `scripts/dev/visual-audit.mjs`: `?q=release`, with sessionStorage pre-filled with 3 items; it never presses Send.
- Serve the worktree on its own port: `cd frontend && npx vite --port 15184 --strictPort`.
- Run: `node scripts/dev/visual-audit.mjs --out <scratch> --base http://localhost:15184 --surfaces documents-workbench --viewports 1672x941 --themes light`.

**S9 shell (optional, needs the user's OK).** `UserMenu showName` replaces the `AppMenu` hamburger (`AppLayout.tsx:767`); the dev-tools items move into the menu.

## 4. Visual acceptance (1672×941, light, `?q=release`, 3 attached)

For each row: the component in the screenshot, then the test id to measure or check.

1. Brand, tabs, and Documents active: `NavTabs`.
2. Connected, Call, Transcribe, theme, Sign Out: unchanged.
3. "CH Connor ▾": `UserMenu` (S9, else a known difference).
4. Workspace rail is 224px wide and expanded, with Documents highlighted: `NavRail size=md`.
5. "DOCUMENTS 137" header with + ⋯ ‹: `WorkspaceRail` label heading; the count equals `documents.length`.
6. All documents is selected: `ConversationShelf` `explorer-views`.
7. "FOLDERS +" and a folders-only tree with counts on the right (5/2/3/2/29/26/6), no document rows: `TreeView` `explorer-folders`.
8. MANAGE sits at the rail's bottom edge: `railFooter` `explorer-manage`.
9. Title "All documents" + pill 137: `PageHeader` + `Chip`.
10. Upload (secondary) and New ▾ (primary): `FilePickerButton` and `DropdownMenu` with `triggerVariant=primary`.
11. Search box with the value "release" and ×, then the sliders button: `SearchInput` and `IconButton`.
12. "6 results · Relevance ▾": `Text` and a `link` `DropdownMenu`; 6 equals the rendered row count.
13. Rows in order Release plan, Planning sync transcript, Sprint notes, Launch checklist, Sprint review (pptx mark), Migration brief: `DocumentResultList`.
14. Rows 1-3 show "✓ Added"; the hovered row shows "⊕ Add": `AttachToggle` with `aria-pressed`.
15. Row 1 is the current row (tint + 3px bar).
16. Helper line text matches exactly.
17. Composer: 3 outline chips with ×, then the + chip: `ComposerReferences appearance=outline`.
18. The inline token `/workflow presentation-deck` precedes the instruction on the same line: `[data-command-chip="inline"]`.
19. Toolbar B I code link attach | Workflow ▾ | "/ commands", and Send → on the right: `toolbar=prompt`.
20. The composer's bottom edge is inside the viewport (the existing `dock-bottom` check); no page scrollbar.

## 5. Risks
- **Duplicate work with WS-K** (§0). Both sessions claim "2.390.0". The files under S1 are chosen not to overlap with L1 or with guide2, which touches `ExplorerLayout`, `RailSectionHeader`, `Banner` and `ScopeHeader`.
- **Shared `node_modules` in the main checkout.** `frontend/node_modules/@connorhoehn/ui-components` was empty during this read: a reinstall was in progress. Builders use the worktree's own `node_modules` and port, and never `npm install` in the main checkout.
- **Two package scopes.** The app's key is `@connorhoehn/ui-components`, but the package is published from `github:connorhoehnslalom/ui-components`, whose own `package.json` names it `@connorhoehnslalom/ui-components`. realtime-modules stays `@connorhoehn`. Don't "fix" either one (ui-components CLAUDE.md). After `npm install`, re-check the SHA pinned in `package.json:29`, because npm can quietly substitute the previous HEAD.
- **Two composers that behave differently.** The page dock's `/workflow` → "Prepare run" saves a draft and never runs anything (`DocumentComposerDock.tsx:255-259`, `useRunDraft`). This page's Send starts the run, because the spec says "starts". Run drafts are tied to a single document (`/api/documents/:id/run-drafts`), so they don't fit a set of documents. Keep the difference and name it in the placeholder and the TaskStrip.
- **Empty decks on failure.** Creating the deck row before the run can leave an empty deck if the run fails. This is the opposite of `useCreatePresentation.ts:15-21`. Mitigation: the run's failure is written to the deck (the "Model unavailable — reason" state), and the TaskStrip offers "Delete empty deck".
- **Losing the table.** It carries bulk select, sorting by owner, and share/delete. Keep it behind `?layout=table`.
- **Mockup quirk.** "Archive 26" is drawn with a page icon. The data says it's a folder; render it as a folder.
- **Search is title + description only**, not the body. Fine for the mockup; flag it for a later server-side index.
- **Live reloads.** Editing `platform-api/src` while Tilt `live_update` is on restarts the shared pod for everyone. Test S3 with unit tests first and deploy once.

### Critical Files for Implementation
- /Users/dev/Projects/realtime-examples-wt-docs/frontend/src/components/doc-editor/DocumentListPage.tsx
- /Users/dev/Projects/realtime-examples-wt-docs/frontend/src/components/doc-editor/explorer/DocumentExplorer.tsx
- /Users/dev/Projects/realtime-examples-wt-docs/frontend/src/components/doc-editor/DocumentComposerDock.tsx (the pattern to copy for the new `DocumentsPromptComposer.tsx`)
- /Users/dev/Projects/ui-components/src/components/social/RichChatComposer.tsx (+ `ComposerReferences.tsx`, new `documents/DocumentResultList.tsx`)
- /Users/dev/Projects/platform-api/src/pipeline/systemPipelines.ts (+ `src/routes/pipelineTriggers.ts`, `src/deck/deckFixture.ts`)
