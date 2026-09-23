# Deprecation: sectioned documents (2026-09-22)

## What

The **sectioned** document editor is deprecated. That is the one with section cards (Executive Summary, Action Items, and so on), a formatting toolbar on every section, "+ Add item", and priority and status pills. New documents are **pages** (the canvas editor), **diagrams** (Excalidraw) or **presentations**.

Only the **interface** is deprecated. The backend plumbing stays exactly as it is (see "What still reads it").

## Why

The page, diagram and presentation editors cover what sections were used for. Keeping a fourth authoring surface splits every editor feature four ways.

## Identifiers

- **Shape.** A document is sectioned when its Y.Doc `meta.schemaVersion` is missing or less than 2 and `ydoc.getArray('sections')` has entries. A page has `schemaVersion` 2 and keeps its content in the `body` XmlFragment. A diagram adds `meta.docShape = 'diagram'`.
- **Client shape name.** `DocumentShape = 'sections'` in ui-components' `NewDocumentModal.tsx`. It stays in the type union so code that reads existing documents keeps compiling.
- **Section types.** `summary | tasks | decisions | notes | custom`, defined in ui-components `src/types/document.ts`. The server never validates these.
- **Row `type` values.** These are labels, not the shape. `custom` is the gateway default, and there are template names such as `Meeting Notes`. "Audit Renderers" is a user document, not a type.

## Creation paths closed

| Where | Before | Now |
|---|---|---|
| ui-components `NewDocumentModal` | "Sections" card; a picked type could create sections | Card removed; a type or cookbook creates a page (2.366.0, `35d2105c`) |
| host `useDocuments.createDocument` | `shape` defaulted to `sections` | An omitted shape or `'sections'` becomes `page` (`effectiveShape`) |
| host Templates page "Use" (`App.tsx`, `DocumentTypesRoute`) | `shape: 'sections'` | `shape: 'page'` |
| Empty document offer (`DocumentEditorPage`) | "Load Demo Document" wrote sections | "Start as page" (`startAsPage` in `legacyBodyOffer.ts`) |
| `scripts/seed-documents-via-ws.mjs`, `seed-active-work.mjs` | Created the document with no schema; active-work also clicked Load Demo | Seed the new Y.Doc as a page over `crdt:seedDocument` (`scripts/seed/pageSnapshot.mjs`) |
| `scripts/seed-active-now-scenario.mjs` (Release plan) | Row only, which opened in the legacy editor | Writes a page snapshot **only when the document has none** |

Chat commands were already safe. `/create`, `/summarize` and `/transform` make pages, `/diagram` makes diagrams, `/deck` makes presentations, and `/doc` only edits. Platform-api's agenda step and document-agent apply step already stamp pages (`ensureCanvasMeta`).

Commits: ui-components `35d2105c` and realtime-examples `2f581151`. There are no platform-api or realtime-modules changes.

## How existing documents behave

- They open as before, under a library `Banner` that says: "This document format is deprecated. Convert to page to keep editing." (`SectionedDocumentNotice.tsx`).
- The existing **Convert to page** button (`CanvasDocumentPane` → `migrateLegacyDocument`) is portalled into that banner. Converting turns sections into headings and deletes nothing. The frozen `sections` array stays in the CRDT.
- Readers, and anyone who can't edit, see the notice without the button.
- Editing still works until the document is converted. No data was made read-only.

Library pieces marked `@deprecated` (not deleted): `SectionBlock`, `SectionList`, `SectionComments`, `ReaderSectionCard` (`KeyDecisionsCard`, `ActionItemsCard`, `SectionSummariesCard`), `TableOfContents`, `AckMode`, `ReaderMode`, `ReviewMode`, and the section renderer registry (`registerRenderer`, `getRenderer`, `listRegisteredRenderers`), both in the library and in the host copy. The **field-type** registry is not deprecated, because document types and page field macros use it.

## What still reads it (do NOT delete)

- **Gateway `crdt:*` (realtime-modules `CRDTService`).**
  - `createDocument` writes only the `crdt-documents` row. Every shape, pages and presentations included, is created through it.
  - `seedDocument` is how seeds create pages.
  - Snapshots and versions serve every shape.
- **`ydoc.getArray('sections')`.**
  - It is the source for `migrateLegacyDocument` (Convert to page), and it survives conversion frozen.
  - The version history (`useVersionHistory`) and field proposals (`applyFieldChange`) read it.
- **platform-api.**
  - The document-type routes (`routes/documentTypes.ts`) feed page field macros.
  - The relational section tables and importer (`DocumentSectionRepository`, `document-importer`, `routes/documentImportExport.ts`).
  - `sectionType` in agent prompts (`builtinChatCommands`, `documentAgentEdit`).
  - `ensureCanvasMeta`.
- **ui-components `useSectionList`, `Section` and `TaskItem` types, and the renderers.** Existing documents render through them.
- **`BulkMigrationDialog` / `DocumentMigrationWorker`.** These are the existing bulk-conversion tools.

## Existing documents and the migration decision (yours)

Local DynamoDB on 2026-09-22 held 38 document rows: 31 presentations, 4 pages, 0 diagrams, and **3 sectioned**. An audit copy was created and converted after that; see below.

- `active-now-2026-09-21-release-plan` and `active-now-2026-09-22-release-plan` (`custom`, 4 sections each). These are seeded rows whose sections came from a client, not from the seed.
- `96038664-eb4f-43a5-b4cd-9469996f2b33`, "Audit Renderers" (`Meeting Notes`, 11 sections).

Nothing was converted or deleted. There are three options:

1. Leave them. They keep working under the notice.
2. Convert each one with its button.
3. Run the existing bulk migration.

Removing the sectioned UI code only makes sense after the count reaches zero everywhere.

## Still open

- ui-components' own `useDocuments` hook (not the host's) still sends `createDocument` with no shape. The host doesn't use it.
- If platform-api's agenda step can't write a body, it still completes `row-only`. That leaves an empty row, which now offers "Start as page".
- A row with no Y.Doc, created by any external caller, still opens in the legacy branch as an empty document. The server default is unchanged by design.

Live check: the audit copy `audit-legacy-sectioned-1790131831161` (`f7794566-7cc9-4b1a-ac83-8bffd3143087`) opened with the notice and converted to a page. `audit-legacy-seedcheck-1790131831161` (`c6faf344-e911-4de2-aaaa-a1cd3088de07`) confirmed the `seedDocument` page path.
