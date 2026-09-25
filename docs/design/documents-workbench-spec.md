# Documents — find documents and use them together in one prompt (target)

**Open `docs/design/documents-workbench-mockup.png` with the Read tool first.**
The image is the target (user, 2026-09-24); this file is a checklist, not a
substitute. Where they disagree, the image wins.

## Panes (1672×941)
### Top bar (app chrome)
"WebSocket Gateway" · Previews · Social · **Documents** (selected pill) ·
Pipelines · Media. Right: green dot "Connected", Call, Transcribe, theme
toggle, Sign Out, avatar "CH Connor ▾".

### Workspace rail (~220px)
Header "WORKSPACE" + collapse «. Groups (caps, chevron):
WORK — **Documents** (selected: fill + left bar), Inbox, Pipelines, Runs ·
SOCIAL — Chat, Calls, Contacts, Recordings · MEDIA — Media, Previews ·
YOU — Profile.

### Documents explorer (~300px)
Header "DOCUMENTS 137" with +, ⋯, collapse ‹. Views: **All documents**
(selected), Recent, Shared with me. "FOLDERS" + : a tree with chevrons,
folder icons and right-aligned counts — Sprint planning 5 (expanded: Meetings 2,
Release assets 3), Auth migration 2, Audit Renderers 29 (expanded: Archive 26),
Research 6. Bottom-pinned "MANAGE": Templates, Data types.

### Main
- Title **"All documents"** + count pill **137**; right: **Upload** (secondary,
  upload icon) and **New ▾** (primary, +).
- Full-width search with value "release", clear ×, and a separate filter/
  settings icon button.
- "6 results · Relevance ▾" (sort menu).
- Result rows (≈85px): doc-type icon (PowerPoint icon for a deck), **title**,
  one-line description, folder icon + folder name · relative time. Right side:
  **"✓ Added"** pale-indigo pill for documents already in the prompt, or an
  outlined **"⊕ Add"** button. The first row (Release plan) is the current row
  (pale indigo fill + left bar). Rows: Release plan / Planning sync transcript /
  Sprint notes (Added) · Launch checklist (Add) · Sprint review (pptx, no
  button shown) · Migration brief.
- Helper line: "Open a document to read it. Drag documents into the prompt to
  use them together."

### Prompt composer (bottom of main, ≈160px, indigo focus outline)
- Row of attached-document chips (doc icon, name, ×): Release plan, Planning
  sync transcript, Sprint notes, then a **+** chip-button to add more.
- Text with an inline **slash-command token** `/workflow presentation-deck`
  (indigo tinted) followed by "Create a 6-slide sprint review from these
  documents. Include progress, risks, owners, and next steps."
- Toolbar: B, I, code, link, attach · **Workflow ▾** · "/ commands"; right:
  **Send →** primary.

## Behaviour implied
- Add/Added on a row toggles that document as a prompt attachment; the chip
  row mirrors it (× removes, row flips back to Add). Drag a row onto the
  composer also attaches it.
- Clicking a row opens the document (reading), not attach.
- Sending with `/workflow presentation-deck` starts that pipeline/workflow
  with the attached documents as inputs (existing pipelines/workflow runtime).
- Counts (137, folder counts, 6 results) are live data, never literals.

## Rules (user, non-negotiable)
No hand-rolled UI: everything from ui-components (and hooks from
realtime-modules); missing primitives are added to the library first,
released, pinned. Backend in platform-api / gateway as appropriate. No
shortcuts.
