# One composer — live check (2026-09-29)

Stack: frontend `:15174` on realtime-examples `f4258130` (ui-components **2.407.7**, `2e5e3100`), gateway `:18080`,
platform-api `:13001`, LVS `:3901`. Identity `?as=alice`. Page under test: "Composer verify page"
(`910e232e-0a60-4c69-ad41-bee1181fccac`, created as alice through Documents → New → Page).

How to re-run:

- No call: `DOC=<page id> node scripts/dev/composer-live-check.mjs` (48 checks, light/dark × 1280×720/1640×960).
- With a call docked: `COMPOSER_VERIFY_SHOTS=1 COMPOSER_VERIFY_DOC=<page id> npx playwright test tests/calls/composer-under-shelf.spec.ts` in `e2e/`
  (DM alice ↔ bob call from `dm-thread-video-call`, bob accepts; document call started from the page's Call drawer).

Screenshots are in `verify/` (clipped to the composer and what sits above it), named `<surface>-<state>-<theme>-<w>x<h>.png`.

## Verdict

The DM and the page render the same component (`ContextComposer` → `RichChatComposer`, `data-collapsed`, `data-mode`
and the console element are the same on both). Both arrive as one collapsed row, expand to the same `Chat ⌄` card on
focus, fold back when empty and blurred, and crossfade to the console in Agent mode. The document keeps its context
chip, Workflow menu and Make a deck; the DM shows none of them. The call shelf sits flush (0 px) on top of the
composer on both and is the same DOM node through expand and collapse.

Two things do not hold, both in ui-components (not patched locally):

1. **Send is two sizes, so the idle rows are 42 px (DM) vs 50 px (page).**
2. **At 1280×720 with a document call docked, the expanded page composer's toolbar is clipped.**

Details are in the table and under "Library gaps" below.

## Checks

| # | Check | Where | Result | Shots |
|---|---|---|---|---|
| a1 | Idle composer is one collapsed row (mode pill "Chat", placeholder, Send) | DM, all 4 looks | matches: `data-collapsed="true"`, 42 px | `dm-idle-*` |
| a2 | Focus expands to the card with the toolbar | DM | matches: 119 px, format toolbar, `Chat ⌄ ⌥1`, `/ commands`, Share a document | `dm-focus-*` |
| a3 | Typing keeps it expanded | DM | matches | — |
| a4 | Blur when empty collapses | DM | matches (back to 42 px) | — |
| a5 | Reply expands (quote above the card) | DM | matches | `dm-reply-*` |
| a6 | Agent mode crossfades to the dark console | DM | matches: console `data-active=true` (tone graphite in light, night in dark); placeholder "Tell the agent what to do…" | `dm-agent-*` |
| b1 | Same idle row | page | matches: same structure, and since ui-components 2.407.9 the same height — 42 px on both the DM and the page in every look (re-measured 2026-09-29 with `scripts/dev/composer-live-check.mjs`) | `doc-idle-*` |
| b2 | Same expanded card | page | matches: 126 px card, `Chat ⌄ ⌥1`, same format toolbar | `doc-focus-*` |
| b3 | Context chip with the page title | page | matches: "Composer verify page" chip (removable), idle and expanded | `doc-idle-*`, `doc-focus-*` |
| b4 | Workflow menu | page | matches: `page-composer-dock-workflow` in the expanded toolbar; absent on the DM | `doc-focus-*` |
| b5 | Make a deck | page | matches: `page-action-make-deck` under "This page" in the `Chat ⌄` menu; absent on the DM | `doc-modemenu-light-1280x720` |
| b6 | Terminal offered only with a shell | page | matches the plan: listed with its reason ("Start an agent task first — Terminal sends lines to a running agent loop."); choosing it leaves the mode on Chat. Note: the item has no `aria-disabled` and full-strength text, so it reads as enabled until clicked (library, minor) | `doc-modemenu-light-1280x720` |
| b7 | Blur folds, Agent crossfades | page | matches (126 → 50 px; console `data-active=true`) | `doc-agent-*` |
| c1 | DM call docked: shelf directly above the composer | DM | matches: gap 0 px at every look; shelf 143 px (1280) / 157 px (1640) | `call-dm-*-idle` |
| c2 | DM: composer keeps its behaviour under the shelf | DM | matches: idle 42 → focused 119 → blurred 42, shelf top moves with it, same node (not remounted) | `call-dm-*-expanded` |
| c3 | Document call docked: call dock directly above the composer | page | matches: gap 0 px at every look | `call-doc-*-idle` |
| c4 | Page: composer keeps its behaviour under the call dock | page | matches at both viewports since ui-components 2.407.8 (the pinned dock floors the footer at call dock + card, so the editor shrinks instead of the composer); `composer-under-shelf.spec.ts` green on the 2.407.9 pin | `call-doc-light-1280x720-expanded` |

## Library gaps (found on ui-components 2.407.7 — both closed: 2.407.8 `ecf17037` footer floor + one Send size, 2.407.9 `c5dd7c91` the compact size on every context; pinned here 2026-09-29)

1. **Split Send ignores the docked size.** `RichChatComposer.tsx:3120–3153`: when `sendOptions` + `onSendOption` are
   passed (a conversation context always passes them), Send renders `px-2.5 py-1 text-xs` (50×24) with a ▾ caret,
   whatever `docked` says; without them the docked branch (`:3160–3180`) renders `h-9 px-4 text-[15px]` with an arrow
   (93×36). So the conversation's idle row is 42 px and the document's 50 px, and the expanded cards' Send buttons
   differ. Fix in the library: size the split button from `docked` like the single button (or pick the small one for
   both — the user prefers "small").
2. **EditorShell's footer cannot hold a call dock plus an expanded composer at 720 px.** `EditorShell.tsx:418` caps the
   footer row at `var(--dock-max-height, 50%)` (272 px of a 543 px surface at 1280×720). The host footer is
   `<>{callDock}{composer}</>` (`DocumentEditorPage.tsx:2569`); `CallDock` keeps its 175 px, and `FloatingComposerDock`'s
   pinned root is `shrink` + `max-h-full` while its composer wrapper is `shrink-0`
   (`FloatingComposerDock.tsx:137, 161`), so the dock shrinks to 97 px and the card's bottom (toolbar, Send) overflows
   into `editor-shell`'s `overflow-hidden`. The comment at `FloatingComposerDock.tsx:129–134` promises "what is above
   the composer scrolls; the composer itself never shrinks", which only holds for content passed as `above`, not for
   a sibling in the footer. `ContextComposer`'s own `dock` slot (`ContextComposer.tsx:651`, `shrink-0` inside the
   composer wrapper) would overflow the same way. Fix in the library: give the footer a call-dock slot that yields
   (`min-h-0 shrink overflow-y-auto`, or a compact CallDock) while the composer stays `shrink-0`.

## The last three composers (2026-09-29)

Stack: frontend `:15174` on realtime-examples `24bb68e1` (ui-components **2.407.12**, `45318d0d`; the host slots came in
2.407.11 `5e604296`). Identity `?as=alice`. Deck under test: "Composer verify deck"
(`0cd3f628-dd6e-475f-a5a5-5c32f4c104c7`, created as alice through Documents → New → Presentation). Re-run:
`DOC=<page id> DECK=<presentation id> node scripts/dev/composer-live-check.mjs` (108 checks; `ONLY=alldocs,deck,pipelines`
runs just these three). All 108 passed, the DM and page rows above included (still 42 px idle in every look).

The All documents list, the presentation editor and `/pipelines` no longer render `RichChatComposer` themselves: each is
`ContextComposer` + an app hook (`useAllDocumentsComposer`, `usePresentationComposer`, `usePipelinesComposer`), the
pattern of `useDocumentComposer`.

| # | Check | Where | Result | Shots |
|---|---|---|---|---|
| d1 | Idle is one collapsed row | /documents (`search` context) | matches: `data-collapsed="true"`, 42 px in all 4 looks; static "Agent" label (one mode), gathered documents as chips on the row | `alldocs-idle-*` |
| d2 | Focus expands with the page's own controls | /documents | matches: 131 px card, "+" document picker (`referencesAction`), `Workflow ⌄` (`alldocs-composer-dock-workflow`), console `data-active=true` | `alldocs-focus-*` |
| d3 | Blur when empty folds | /documents | matches (back to 42 px) | — |
| e1 | Idle is one collapsed row | presentation (`document` context, own slide chip) | matches: 42 px in all 4 looks, "Deck · Slide 1" chip on the row | `deck-idle-*` |
| e2 | Focus expands with scope + suggestions | presentation | matches: 158 px card, This slide / Whole deck (`modeRowEnd`), the three suggestion chips, "Run agent", console `data-active=true` | `deck-focus-*` |
| e3 | Deck actions under `Agent ⌄` | presentation | matches: `deck-action-create-slide`, `deck-action-whole-deck` in the mode menu (where the page keeps Make a deck) | `deck-modemenu-light-1280x720` |
| e4 | Blur when empty folds | presentation | matches (158 → 42 px) | — |
| f1 | Idle is one collapsed row | /pipelines (`initiative` context) | matches: 42 px in all 4 looks, "All pipelines" chip, Send reads "Create draft" | `pipelines-idle-*` |
| f2 | Focus expands with the send option | /pipelines | matches: 126 px card, "Draft only ▾" beside Send (`submitLead`), "+" template/blank, `Agent ⌄ ⌥2` with Chat/Terminal off and their reasons, console `data-active=true` | `pipelines-focus-*` |
| f3 | Blur when empty folds | /pipelines | matches (back to 42 px) | — |

Not 1:1 with the old docks (deliberate):

- **All documents:** the always-on hint line above the card ("Open a document to read it. Drag documents into the
  prompt…") is gone — anything in `above` holds the card open, so the idle row could never be 42 px. Its words are the
  empty placeholder now ("Drag documents here to use them together, then /workflow to build from them…"). The
  `Workflow ⌄` trigger/row test ids are the composite's (`alldocs-composer-dock-workflow[-<id>]`), and the menu has no
  "Build from these documents" section label.
- **Presentation:** "Deck actions ▾" beside Send moved under `Agent ⌄` (the page composer's place for page actions);
  the old `presentation-composer-actions` trigger id is gone, every `deck-action-*` item id is kept. Agent now paints
  the console on focus (the old dock kept the plain surface unless a run was in progress). A deck whose head revision is
  the agent's edit shows the Undo offer as the status line, and a status line holds the card open — so such a deck idles
  as the expanded card until the offer is dismissed (the page composer behaves the same with its status/notices).
- **Pipelines:** Agent paints the console on focus (was plain).
