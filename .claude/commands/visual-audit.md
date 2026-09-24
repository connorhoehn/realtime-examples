---
description: Screenshot + measure the live UI (documents list, page/presentation/diagram editors, DM chat + agent mode, Active Now split, Activity, a pipeline run, the Pipelines directory + its docked composer) in light/dark at two viewports, then LOOK at the contact sheet. Use before trusting any "it looks fine" report.
argument-hint: "[--surfaces a,b] [--themes light] [--viewports 1640x960] [--run name]"
---

Run the visual audit against the live app and read the result yourself. It
exists because a report saying "the dock is aligned" is not evidence; a
screenshot and a number are.

## Run

```sh
# from the repo root; :18080, :13001 and :15174 must answer 200 first
node scripts/dev/visual-audit.mjs --out <session scratchpad> [--run <name>] $ARGUMENTS
```

- Output lands in `<out>/visual-audit/<run>/` (`--run` defaults to a
  timestamp). Pass the session scratchpad as `--out` so nothing is written
  into the repo.
- `--surfaces documents-list,page-editor,presentation-editor,diagram-editor,dm-chat,dm-agent,active-now-split,social-activity,pipeline-run,pipelines-list,pipelines-composer`
  narrows the pass; `--themes light` / `--viewports 1640x960` cut it further.
  A full pass is ~2 minutes; the budget stops new surfaces at ~170 s.
- If a port is dead: `tilt trigger port-gateway --port=11350` /
  `tilt trigger port-platform-api --port=11350`.
- It uses `frontend/`'s Playwright with its own headless Chromium. It never
  touches the user's Chrome, never sends a message, never runs an agent,
  never saves a revision. The one input it clicks is the composer (to show
  the focused state) and the DM mode tab (to show Agent mode).

## Read

1. **Open `contact-sheet.png` with the Read tool first.** Every shot is on it,
   labelled `<surface>-<theme>-<w>x<h>[-focused]`. Look for: a dock that is
   narrower than the bar above it, wrapped toolbars, a cut-off right edge,
   text you cannot read on its background, an empty pane, a canvas that does
   not fill its section, two shots that should differ but do not (theme did
   not land, mode did not switch).
2. Then read the `## FAIL list` at the top of `report.md`. Each line carries
   the numbers: `dock-aligned-with-status-bar left +4px, right -4px`,
   `horizontal-overflow 1720 vs 1640`, `contrast-placeholder 1.1:1`.
3. Open the individual PNG for anything you want to confirm at full size.
   `report.json` has the raw rects, fonts and colours per shot.

## What it checks (per surface × theme × viewport)

| check | PASS when |
|---|---|
| `horizontal-overflow` | `documentElement.scrollWidth <= clientWidth` |
| `page-scroll` | `documentElement.scrollHeight <= innerHeight` (INFO on the run page, which may scroll) |
| `connected-pill` | the `Connected` pill is on the page |
| `dock-aligned-with-status-bar` / `-toolbar` | composer left/right edges within 2 px of the editor's status bar (page, diagram) or slide toolbar (presentation) |
| `dock-bottom` | dock fully inside the viewport; value is the gap above the window bottom |
| `dock-clipped` | no ancestor with `overflow` other than visible cuts the dock box |
| `dock-status-gap` | dock top is not above the status bar bottom (they do not overlap) |
| `dock-fonts` | INFO — size/weight of placeholder, mode label, primary button, status-bar text, toolbar select and first toolbar button |
| `dock-text-matches-toolbar-size` | every dock text size is within one type-scale step (2px) of the toolbar's control text (14px dock vs 12px `size="sm"` controls is the design) |
| `meta-sizes` | INFO — the status bar and toolbar selects, which are smaller by design |
| `toolbar-single-row` | the editor toolbar holds one row of controls (counted from the controls' tops, not its height) |
| `contrast-*` | ≥ 4.5:1 measured from the screenshot's pixels (the computed-style ratio is shown beside it). A disabled primary button is judged on its computed ENABLED colours — the fill and ink it will have once there is a draft |
| `canvas-fills-section` | no `<canvas>` more than 4 px smaller than the box it sits in |
| `console-errors` | no console errors after dropping WebSocket / fetch / 429 noise |

Surfaces: documents list; page editor (the "Audit Renderers" doc, found in
the list); presentation editor `beeca980-…` (as connor, or as frank when
connor only gets the reading view — `prepared` in the report says which);
the first Diagram doc; DM `dev-frank` in Chat and in Agent mode; frank's
Active Now split view with the first node selected; the Social Activity pane;
the latest `deck-revise` run.

## After

State what looked broken in one line each with the shot name and the number,
then fix or file. Expect the composer dock to look off while it is
mid-change — record it anyway; that is the point.
