# Type audit — first pass, before and after

`REPORT.md` is regenerated on every run; this file keeps the first pass's record. Before = the run on
ui-components 2.407.9–2.407.13 (realtime-examples ee1d019b); after = ui-components 2.407.18
(realtime-examples 7c517fa5), both on :15174 as alice (the deck as frank): 0 open violations
after, from V1 6 · V2 20 · V3 13 · V4 8 · V5 4 before (V3 counted per size-and-region).

Distinct chrome (non-content) font sizes, px, all four combos (content — the page canvas, slides — is
judged on its own scale). 16px is the app brand ("WebSocket Gateway") and the menu trigger's glyph step.
`/social/calls` did not render within the gate on the "before" run.

| path | title before → after | chrome sizes before | chrome sizes after |
|---|---|---|---|
| `/` | none → 20 | 10 11 12 13 14 16 | 10 11 12 13 14 16 20 |
| `/social/chat/c/general` | 15 → 20 | 10 11 12 13 14 15 16 | 10 11 12 13 14 16 20 |
| `/social/chat/dm/dev-hank` | 15 → 20 | 10 11 12 13 14 15 16 | 10 11 12 13 14 16 20 |
| `/social/calls` | none → 20 | — | 10 11 12 14 16 20 |
| `/social/contacts` | 20 → 20 | 10 11 12 14 16 20 | 10 11 12 14 16 20 |
| `/social/recordings` | 20 → 20 | 10 11 12 14 16 20 | 10 11 12 14 16 20 |
| `/documents` | 20 → 20 | 10 11 12 13 14 14.5 15 16 20 | 10 11 12 13 14 16 20 |
| `/documents/910e232e-0a60-4c69-ad41-bee1181fccac?type=page` | 20 → 20 | 9 10 11 12 13 14 15 16 20 | 10 11 12 13 14 16 20 |
| `/documents/beeca980-0155-4fdf-99ec-618dbf26c337?as=frank` | 20 → 20 | 10 11 12 13 14 15 16 20 | 10 11 12 13 14 16 20 |
| `/pipelines` | 28 → 20 | 10 11 12 14 16 28 | 10 11 12 14 16 20 |
| `/media` | 20 → 20 | 10 11 12 13 14 16 17 20 | 10 11 12 13 14 16 18 20 |
| `/previews` | none → 20 | 10 11 12 13 14 16 | 10 11 12 13 14 16 20 |
| `/social/chat` | 15 → 20 | 10 11 12 13 14 15 16 | 10 11 12 13 14 16 20 |
| `/social/profile` | 20 → 20 | 10 11 12 13 14 16 17 20 | 10 11 12 13 14 16 18 20 |
| `/documents/inbox` | 20 → 20 | 10 11 12 13 14 15 16 20 | 10 11 12 13 14 16 20 |
| `/pipelines/runs` | 20 → 20 | 10 11 12 13 14 16 17 20 | 10 11 12 13 14 16 18 20 |
| `/pipelines/approvals` | 20 → 20 | 10 11 12 13 14 16 17 20 | 10 11 12 13 14 16 18 20 |

## What was fixed

- **V1** chat, DM and Activity titles were 15px, under the 16px brand and 16px rows: `ChannelHeader`
  name → 20px (2.407.14); Activity's hand-rolled 15px h2 → `PageHeader`. `/` (Previews) had no title →
  `PageHeader`. Document pages' titles are 20px buttons with no heading role (found by `*-title`).
- **V2** library `Button`s grew from padding + content: sm drew 24/26/30px (borderless / bordered / with
  an icon) — header Call/Transcribe 30 vs Sign Out 26, Save 24 vs New slide 26, Download 26 vs Present 28.
  Now one box per size (26/36/40) with `data-variant`/`data-size` (2.407.14). `DropdownMenu` default
  trigger = the sm box (menus beside toolbar buttons, 2.407.18). `AttachToggle md` px 12 → 14 to match
  `FilePickerButton`/`DropdownMenu` header actions.
- **V3** 15px header actions, search, document toolbar and the docked composer strip → 14px (36px
  controls) / 12px (composer strip, the compact Send's step); EmptyState 17/19/15 → 18/20/14;
  result-list 14.5 → 14; ruler 9 → 10.
- **V4** page titles 15/20/28 → all 20 (Pipelines `PageHeader lg` → md); caps labels 10/11 → 11
  (`SectionLabel`); tab rows 12/14/15 → 14 (conversation tabs `md`; EditorShell tabs by the Documents lane).
- **V5** Workspace rail 13px vs DOCUMENTS rail 15px — fixed by the Documents lane (2.407.13); reported only.

## Open, not violations

- ~~`Button`'s `font-semibold` is dropped by `cn` (`font-[inherit]` merges it away)~~ — **closed 2026-09-29,
  ui-components 2.407.24 (`f7500393`)**: `cn` now files `font-[inherit]` as a font-family class (Tailwind v4
  compiles it to `font-family`, tailwind-merge had filed it as a weight), so `font-semibold` survives on every
  Button variant × size (`BUTTON_WEIGHT`), and the hand-rolled controls (composer Send/caret, Commands and
  Context triggers, Workflow trigger, menu triggers, CallDock device toggles) use the same weight. One weight
  for every button in every consumer; pinned here in the same commit.
- ui-components `src/__tests__/packaging.test.ts` fails on origin/main (doc-editor's tiptap/cmdk peers
  moved from dynamic to static) — predates this audit.
