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

## R1 as built (2026-09-23)

Gateway `2acce49a`, realtime-modules 0.91.0 `5131cf4b` (the frontend is not re-pinned yet).

**Store.** New table `crdt-document-folders` (pk `orgId` S, sk `itemId` S; no GSI), owned by the document
metadata store: `DdbMetadataStore.folders` (`src/realtime-fanout/crdt/adapters/DdbDocumentFolders.ts`), same DynamoDB
client as `crdt-documents`. Items: `folder#<id>` = the folder record (`folderId, name, parentFolderId?, position,
createdBy, createdAt, updatedAt, version, lastRequestId`); `doc#<documentId>` = the document's placement
(`folderId?` — absent means Unfiled, `position, version, updatedAt, updatedBy, lastRequestId`). One Query on the org
partition returns the tree and every placement. Deviation from R1.1's wording, on purpose: `folderId` is not an
attribute on the `crdt-documents` row, because realtime-modules' `handleUpdateDocumentMeta` rewrites that row whole
(PutItem) on every rename/retype/tree move — a `folderId` there would be erased by the next rename — and platform-api
scans that table. `parentId` (page-under-page) is unchanged. In the manifest (`infra/dynamodb-schemas.json`) and both
`init-dynamodb.sh` copies; Tilt's `dynamodb-setup` creates it. Backfill (R1.4): no placement = Unfiled; nothing migrated.

**Writes (R1.2).** Every write is conditional on `version` (moves: the placement version the caller saw, 0 = never
filed). A stale write returns `conflict` with the current record. A retry of a write that landed hits the same
condition, finds its own `lastRequestId` and is answered as a replay — on any replica; the service also keeps a 10-min
in-memory reply cache per `org|user|requestId`. Folder ids are `fld_` + sha256(org|user|requestId), so a retried create
lands on the same item. Delete is empty-folders-only (no child folders, no existing documents).

**Socket API** — service `document-folders` (`src/realtime-fanout/document-folders/DocumentFolderService.ts`):

| action | body | answer |
|---|---|---|
| `subscribe` | `requestId?` | joins `doc-folders:<orgId>`, then `document-folders:list` |
| `list` | `requestId?` | `{type:'document-folders:list', requestId, orgId, channel, folders:[{id,name,parentFolderId,position,createdBy,createdAt,updatedAt,version,count,directCount}], documents:[{documentId,folderId,position,version}], unfiledCount, totalCount}` |
| `createFolder` | `requestId, name, parentFolderId?, position?` | `document-folders:result {ok, folder}` |
| `renameFolder` | `requestId, folderId, name, expectedVersion` | `{ok, folder}` |
| `moveFolder` | `requestId, folderId, parentFolderId, position?, expectedVersion` | `{ok, folder}` (cycle → `invalid`) |
| `deleteFolder` | `requestId, folderId, expectedVersion` | `{ok, folderId}` (`not_empty`) |
| `moveDocuments` | `requestId, moves:[{documentId, folderId\|null, position?, expectedVersion?}]` (≤100) | `{ok, placements, results:[{documentId, ok, placement \| code, current}]}` |

Failure: `{ok:false, code: conflict\|forbidden\|not_found\|not_empty\|invalid\|unauthenticated\|unavailable\|internal, message,
current?}`. Reorder = `moveDocuments` / `moveFolder` with a new `position` (fractional between neighbours).

**Access (R1.5).** Documents: the document policy's `read` on `doc:<id>` (`authorizeDocumentOperation`) decides
visibility; moving needs `update` (edit rights). Folders: visible when a visible document is in it or under it, or the
viewer created it (ancestors of a visible folder are shown); rename/move/delete need the folder visible. Org =
`userContext.orgId` (`default` when absent). Document-grant (single-document) sessions cannot reach the service (the
gateway refuses non-crdt services for them). (Former gap — a folder's name in a `folderUpserted` hub event reached org
members who could not see it — closed; see "Privacy fix: id-only folder signals" below.)

**Counts (R1.3).** Derived server-side on every list from the store, per viewer, including sub-folders (`count` =
subtree, `directCount` = own). Between lists the hook re-derives them from placements kept current by events.

**Events (R1.5).** On `doc-folders:<orgId>` (not owner-routed; router Redis fan-out), `type:'document-folders:event'`,
`{channel, orgId, requestId, actorId, at, kind}` with `kind: folderUpserted {folderId, version}` / `folderDeleted {folderId}` /
`documentsMoved {documentIds, versions}` — ids only since the privacy fix below; clients re-read with `read`. The existing `crdt documentCreated /
documentDeleted` broadcasts cover new/removed documents (new = Unfiled).

**Two replicas (live, 2026-09-23).** Gateway scaled 1 → 2 → restored to 1; mover on pod `…-9g9fs`, watcher on pod
`…-r5zrv` (separate port-forwards, distinct node ids): a move and its restore, three runs — cross-replica
`documentsMoved` delivery 26.2 / 25.0, 31.4 / 33.1, 28.1 / 28.6 ms (ack 25–33 ms); all < 1 s. Concurrent move of the
same document from both pods at the same version: pod A won, pod B got `conflict` with A's placement (version 8);
restored. Harness: `scripts/dev/folders-two-replica-check.mjs`.

**Hook** — `useDocumentFolders(opts?)` from `@connorhoehn/realtime-modules/client` (`src/client/documents/folders.ts`).
Options `{transport?, sessionEpoch?, enabled?, currentUserId?, timeoutMs?}`. Returns `{folders, tree (nodes carry depth,
children, documentIds), placements, folderOf(docId), pathOf(folderId), unfiled, unfiledCount, totalCount, loading,
error, createFolder({name, parentFolderId?, position?}), renameFolder(id, name), moveFolder(id, parentId, position?),
deleteFolder(id), moveDocuments(moves), moveDocument(docId, folderId, position?), refresh()}`; every mutation resolves
to `{ok, requestId, code?, …}`. Subscribes once per session epoch, merges events by version, no polling; moves are
optimistic (`pending`) and settle on the answer (a conflict shows the server's placement). Also exported:
`positionBetween`, `deriveDocumentFolders`, `mergeDocumentFolderEvent`.

**Seed.** `node scripts/seed-documents-folders.mjs [--owner dev-connor] [--dry-run]` — through the service, idempotent
(re-run: 6 folders reused, 22 already filed). Live result as dev-connor: Sprint planning 6 (Meetings 3 = Sprint review
×3; Release assets 3 = Release plan ×3), Auth migration 4 (audit-nfr* decks), Audit Renderers 10, Research 2
(audit-legacy-*), Unfiled 27, Documents 49. There is no "Planning sync transcript" document in the store today; the
seed files one into Meetings when it exists.

**Tests.** Gateway: `test/document-folder-service.test.ts` (nested counts, visibility, edit rights, concurrent move
conflict, cross-replica replay, cycle/not-empty, 2-replica hub fan-out), `test/integration/ddb-document-folders.localstack.test.ts`
(conditions against real DynamoDB Local: create replay/conflict, concurrent move — exactly one wins, versions, delete).
realtime-modules: `test/client/documentFolders.test.tsx`.

**Privacy fix: id-only folder signals (2026-09-23).** R1.5 held for `list` but not for the hub: `folderUpserted`
carried the folder record (name) and `documentsMoved` carried every placement to the whole `doc-folders:<orgId>`
channel. Now the channel carries ids and versions only — `folderUpserted {folderId, version}`, `folderDeleted
{folderId}` (unchanged), `documentsMoved {documentIds, versions}` — and a new socket action `read {folderIds?,
documentIds?}` (≤200 each) answers `document-folders:read {requestId, orgId, folders, hiddenFolderIds, documents}`
from the same per-viewer view as `list` (`buildView`): the named folders plus the folders the named visible documents
now sit in, with every visible ancestor and counts; the named folders this viewer may not see as bare ids; the
placements of the named documents it can read. Chosen over per-pod filtered delivery because the hub fan-out stays
exactly as it was (one Redis publish, no per-socket work on the publishing pod) and the re-read runs on the pod that
holds the viewer's socket against consistent DynamoDB reads, so it sees a write made on the other replica; no
polling. Hook: realtime-modules 0.91.2 `c706f1bb` — on a signal newer than what it holds, `useDocumentFolders`
sends one coalesced `read` (with the local parent chain of what moved, so an old parent it no longer has a reason to
see comes back hidden) and merges the answer (`documentFolderSignalReads`, `mergeDocumentFolderRead`). Legacy
full events still merge. Frontend not re-pinned. Evidence, live, gateway scaled 1 → 2 → restored to 1, mover on pod
`…-fv4vn`, watcher on pod `…-j7hgw`: a new folder by `dev-privacy-probe` on A reached `dev-alice` on B as
`{kind:'folderUpserted', folderId, version:1}` in 35.5 ms; her re-read answered `folders: [], hiddenFolderIds:
[that id]`; 0 of her 6 frames contained the name (the empty probe folder stays, visible only to its creator).
`scripts/dev/folders-two-replica-check.mjs` (now asserts the signal is id-only and times B's re-read): warm runs,
signal 24–51 ms, re-read showing the new placement and the named folder 43–74 ms (8 moves); the first run on
cold pods took 1007.7 ms to the re-read (ack itself 590 ms), the next 908 ms, then warm. Tests:
`test/document-folder-service.test.ts` 10/10 (a viewer with no visible document gets no name in signal or re-read;
a viewer with one gets it from the re-read; moved folder hides its old parent); realtime-modules
`test/client/documentFolders.test.tsx` 11/11, client suite 740/740.

**Not done here (R2+):** the explorer still groups by type; wiring `useDocumentFolders` into `DocumentExplorer` needs the
frontend pin bump and the ui-components tree work.
