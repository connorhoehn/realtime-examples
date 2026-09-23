# Documents: Work view and Folders view

The Documents surface now follows two mockups. The **Work view** is the rail grouped by Status: a scope header,
a work list, the detail column with its Brief tab, and the Run draft pane. The **Folders view** is the rail
grouped by real folders, with the page editor as the detail.

- Plan and as-built notes for each workstream: [`PLAN.md`](PLAN.md). WS-G, the last pass, is at the end.
- Folder requirements (R1–R7): [`../documents-folders/REQUIREMENTS.md`](../documents-folders/REQUIREMENTS.md).
- Mockups: `~/.codex/generated_images/01a0bcc7-6b6b-7843-9c8f-28fa8a5eba68/exec-6c77c428-8528-4b58-8d78-4dc7ca85d294.png`
  (Work) and `…/exec-b10409b0-3ff9-4f2f-a542-ec6efafd7cd2.png` (Folders).

## Seed

Run both seeds, folders first. Both are idempotent, go through public routes only (the gateway sockets and
platform-api REST), touch only seed-owned documents, and delete nothing.

```sh
node scripts/seed-documents-folders.mjs          # folders + filing (Sprint planning, Auth migration, …)
node scripts/seed-work-scope.mjs                 # the Work scope, the Archive move, the Release plan content
node scripts/seed-work-scope.mjs --dispatch      # also dispatches the one audit-rollup-probe draft (once)
```

`seed-work-scope.mjs` does four things:

- **The Work scope.** It creates "Observability Platform" (type `initiative`) and 11 child items. Each item's
  `parentId` is the scope, so opening any item scopes the Status view to it. The items have owners (Connor,
  Frank, Carol, Alice), points (18 of 52 done), priorities, statuses across Next up 4 / In progress 2 /
  In review 1 / Done 4, a `bug` item for the red Bug chip, acceptance criteria, and depends-on / decided-by
  links. "Cost-aware retention" is submitted for review, so its row reads "Awaiting review".
- **Run drafts.** "Decommission legacy StatsD bridge" gets a saved draft that is never dispatched, which is
  the mockup's "Not started" pane. "Span-metrics connector" gets a draft that `--dispatch` sends once to
  `audit-rollup-probe`.
- **Readable folders.** The Active Now seed writes a dated "Sprint review" and "Release plan" every day, so each
  folder listed three identical titles. The older copies move to **Sprint planning › Archive**, which starts
  folded. Moving was chosen over date-stamping the titles because it is reversible, keeps the mockup's
  titles, and does not rewrite the document row the way a rename does. The folder seed leaves anything already
  in Archive where it is.
- **Today's Release plan** (`active-now-<today>-release-plan`) gets the Folders mockup's content: the H1, the
  byline, Outcome, the Release checklist, the Risks & owners table, and "Sources:" links to "Planning sync
  transcript" and "Auth architecture". The script creates both of those pages. It only replaces a body that
  still holds the Active Now placeholder, so nobody's edits are overwritten.

The gateway always generates document ids, so the script finds its own documents on later runs by exact title,
creator and type. For the lifecycle transition it first claims ownership of its own document
(`POST …/lifecycle/ownership`), because documents created over the gateway have no lifecycle owner.

## Open it

- Folders: <http://localhost:15174/documents/active-now-2026-09-23-release-plan?as=connor> (use today's date).
- Work: open "Decommission legacy StatsD bridge" from the Observability folder, choose **Status** in the rail,
  then open **Run draft** on the right strip. The URL cannot choose the rail view: it is remembered in
  `localStorage` under `documents:rail:groupBy`.
- A folder link: `/documents?folder=<folderId>` switches the rail to Folders, opens the folder and its parents,
  and selects it. The folder path in the editor head links here.

## Verify

```sh
node scripts/dev/visual-audit.mjs --out <dir> --surfaces documents-list,documents-folders,documents-work \
  --viewports 1672x941,1640x960,1280x720
```

`documents-folders` opens today's Release plan in the Folders view. `documents-work` opens the StatsD item in
the Status view with the Run draft pane open (`--work-doc <id>` overrides the item). Each shot checks for
horizontal overflow, page scroll, the Connected pill and console errors. Read `contact-sheet.png` and the
individual PNGs; a passing report does not mean it looks right.

After changing ui-components, follow the four pin steps in the repo `CLAUDE.md`: commit `dist/`, re-pin and
grep the pin, compare shasums, and restart `frontend-dev` through Tilt.

## Current state against the mockups (2026-09-23)

**Folders mockup.** These now match:

- The explorer header "Documents N", `+`, `⋯` and collapse. Search, Recent, Shared with me, nested folders with
  counts and relative times, and the open document marked.
- The editor head: a 32 px kind mark, the title, the "Draft" pill right after it, the folder path, "Saved …",
  Share, (i), ⋯, and the Editor / Comments / Versions / History tabs. A plain file no longer shows its type's
  description as a subtitle.
- The toolbar on one row, with every group that fits.
- The page's type scale: the H1 near the top, the muted byline under it, and compact sections.
- The composer strip: B, I, code, link, list, quote, attach, Workflow ▾, / commands, and Send →. Page actions
  are under the ⋯ before Send. Picking a workflow shows only the chip, and the instruction goes on the line
  after it.
- The folded right strip shows only parts that have content.

**Work mockup.** These now match:

- The scope header with 18 / 52 points delivered, the Work · Decisions · Agents tabs, and the owner.
- The grouped list with checkboxes, points, owner names (offline owners now show their names), the Bug chip,
  and "Awaiting review".
- The detail head with the meta bar, and the Brief tab with outcome, criteria, links and their status chips.
- The Run draft pane: agent, model, estimate, duration, confidence, token budget, Save draft and Dispatch.
  Model is selectable for workflows that have agent steps.

## Known gaps

- **Below the fold at 1672×941.** The second table row and the "Sources:" line sit about 45 px below the fold.
  Two things cause it: the status bar (word count and zoom), which the mockup doesn't have, and the table's
  16 px cells, where the mockup's are about 14 px. Removing the status bar would also remove zoom, so that
  needs a decision.
- **Workflow chip placement.** The chip sits on a row above the instruction. The mockup puts it inline before
  the text.
- **Toolbar menus.** The mockup's list buttons have dropdowns; ours are plain buttons.
- **"Agent running".** The probe pipeline finishes in under a second, so no seeded row stays running. The row
  shows "Agent running" only while a real draft run is live; nothing fakes it.
- **Left out on purpose** (PLAN §4 risk 1): the dollar allocation, SMEs, the repo link, "Sprint access", the
  role label, the Budget tab, and a `⌘K` search trigger (no library primitive yet).
- **Fixed to the Work scope.** The Status view needs a parent scope for type chips. Type scopes still list
  documents tracked elsewhere as "Not planned" (WS-D open item 4).
