# Documents: folders view and editor chrome (requirements)

Source mockup (2026-09-23): `~/.codex/generated_images/01a0bcc7-6b6b-7843-9c8f-28fa8a5eba68/exec-b10409b0-3ff9-4f2f-a542-ec6efafd7cd2.png`.
This is the Documents *file* view: the explorer organises work in user folders and the page editor is the
detail. It complements `docs/design/documents-detail/PLAN.md` (the status-grouped Work view): PLAN §1 already
keeps a Folders/Status switch; this document defines the Folders side and the editor chrome both views share.

Rules that apply: ui-components for every surface (primitives ship to the library first), realtime-modules hooks
for realtime, no hand-rolled UI or inline styles, drive changes to the data layer (distributed-core, multi-node,
message queue), Playwright screenshots read against the mockup before anything is called done, real data or an
honest empty state.

## What exists today (checked 2026-09-23)

- Explorer folders are virtual TYPE groups (`custom`, `Diagram`, `Meeting Notes`, `page`, `presentation`);
  "Move to" re-types a document (`frontend/src/components/doc-editor/explorer/DocumentExplorer.tsx:590-608`).
- Nesting exists only as page-under-page via `parentId` + `position` (same file, header comment lines 23-34).
- There is no folder record, no "Recent" or "Shared with me" view, no per-row relative time.

## Requirements

### R1 Folders are real records (data model)
- R1.1 A folder has `id`, `name`, `parentFolderId` (nullable; nesting to any depth, UI shows 3 levels), `position`,
  `orgId`, `createdBy`, `createdAt`, `updatedAt`. Documents gain `folderId` (nullable) and keep `parentId` for
  page-under-page.
- R1.2 Stored where document metadata already lives (the same store and service that own `parentId`), so a
  document and its folder change in one authority. Moves are conditional writes (no lost update when two people
  move the same item), idempotent by request id.
- R1.3 Counts per folder ("Sprint planning 12") are derived from the store, not counted in the browser from a
  partial page, and include nested folders' documents (the mockup: Sprint planning 12 = Meetings 8 + Release
  assets 4). Kept current by an event, not by polling.
- R1.4 Backfill: existing documents keep working with `folderId = null`; they appear under "Unfiled" (not a
  fake folder). Type groups remain available as a view option, not as folders. Nothing is migrated destructively.
- R1.5 Changes publish over the existing document channel family so every open explorer updates live (two
  gateway replicas: a move on pod A appears on pod B). Access: a folder is visible when at least one of its
  documents is visible to the viewer, or the viewer created it; moving requires edit rights on the document.

### R2 Explorer column (ui-components TreeView / GroupedList)
- R2.1 Header "Documents 49" (count of documents the viewer can see), new (+), a "⋯" menu (New folder,
  Import…, Sort), collapse. Search "Search all files…".
- R2.2 Quick views above the tree: "Recent" (documents the viewer opened or edited, newest first) and "Shared with
  me" (documents owned by others and shared with the viewer). Real data, from existing activity and sharing records.
- R2.3 "FOLDERS" section: nested folders with chevrons and counts; documents under their folder with the
  file-kind mark (page, presentation/chart, diagram) and a right-aligned relative time ("6h", "1d", "3h") from
  `updatedAt`; the open document highlighted with the accent bar.
- R2.4 Drag a document onto a folder moves it (R1.2); drag reorders within a folder; keyboard equivalents via the
  existing row menu ("Move to" lists real folders).
- R2.5 "MANAGE" footer unchanged (Templates, Data types).

### R3 Editor header
- R3.1 File-kind mark, title, status pill ("Draft"), and the folder path inline ("Sprint planning / Release
  assets", each segment navigates to the folder in the explorer).
- R3.2 Under the title: save state ("Saved 3 hours ago" / "Saving…" / "Unsaved changes"), from the existing
  save-state source.
- R3.3 Right: "Share" (icon + label), an info (i) button that toggles the right workbench, "⋯". The owner line,
  "Editing" badge and "My Items" button move into the workbench Details / the ⋯ menu.
- R3.4 Tabs: Editor, Comments with count, Versions, History.

### R4 Toolbar (one row, adaptive — existing DocumentToolbar)
- Undo, redo, block style, font, size, B, I, U, S, code, link, image, bulleted/numbered/indent list menus,
  checklist, text colour menu, highlight, "⋯" overflow. Stays one row at every width (2.382.0 behaviour).

### R5 Page content (renderer support, not seeded prose)
- Tables render with a header row and bordered cells (Risks & owners), checklists render as checkboxes, and a
  "Sources:" line lists links to other documents by title (document references, clickable, open in the
  explorer). Any of these the page renderer lacks is added to the library editor.

### R6 Docked composer
- "✦ Agent ▾" with "⌥2", the context chip "Release plan ×" (the open document; removable).
- An inline workflow chip in the draft ("/workflow presentation-deck") inserted by the `/workflow` command, which
  lists real pipelines (the Pipelines catalog) — the chip is a reference, not free text.
- Strip: B, I, code, link, list, quote, attach; "Workflow ▾" (choose the pipeline without typing); "/ commands";
  primary "Send →". In Agent mode with a workflow chosen, Send starts that pipeline for this document through the
  existing run routes (a draft first if the pipeline needs approval), with the task strip showing real phases.

### R7 Chrome
- Left global rail: documents (active) and graph icons, as today (folded rail `75fe4d54`).
- Right workbench folded to icons (comments, graph) as today (2.384.1).
- Top bar: the call button reads "In call" while the viewer is in a call (from the existing call state), "Call"
  otherwise.

## Acceptance
- Playwright at 1640×960 and 1280×720, light and dark: the explorer shows real nested folders with counts and
  relative times, Recent and Shared with me work, the header/toolbar/composer match the mockup, no page scroll,
  no horizontal overflow; screenshots read and compared.
- Two gateway replicas: a folder create/move on one pod appears in an explorer on the other within 1 s.
- `visual-audit.mjs` gains a "documents-folders" surface; 0 FAIL.
- Seed: `scripts/seed-documents-folders.mjs` creates the mockup's folders (Sprint planning › Meetings, Release
  assets; Auth migration; Audit Renderers; Research) and files the existing seeded documents into them, idempotent,
  touching only `audit-`/seed documents.
