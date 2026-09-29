# Conversation calls dock above the composer — plan (2026-09-28)

Companion to `SPEC.md` / `PLAN.md` (document calls). Same abbreviations: **UI** = ui-components,
**RM** = realtime-modules, **RE** = this repo (`frontend/`).

## What changes, in one paragraph

A hangout you are on, opened from a conversation (DM, group, room), today re-parents into the chat column as
`EmbeddedCallPanel` — a stage above the transcript (`MessagesPage.tsx` "The call, in the conversation it belongs
to", `CHAT_DOCK_ID = 'chat-canvas'`). It now renders as the mockup-02 **shelf** — UI `CallDock`, the same
component the document editor's `CallDockBinding` renders — pinned directly **above the chat composer**, with the
composer keeping the bottom edge, exactly as `docs/design/document-calls/mockups/02-in-call-dock.png` shows.
Off the conversation the call floats as before. Nothing about the call itself (LVS session, signalling, side-panel
tabs, reactions, recording, effects, captions) changes; only the chrome the chat column gives it.

## Why this shape (read before touching code)

1. **Reuse the overlay's dock machinery; do not build a second call system for chat.** `HangoutOverlay` already
   has one permanent `portalHost` that is re-parented (never re-created) into whichever `VideoDockTarget` is
   active, so `<video>` nodes and their `srcObject` bindings survive a dock. It already draws two embedded shapes
   by `VideoDockTarget.layout`: `'panel'` (`EmbeddedCallPanel`) and `'row'` (`CallTileRow` + `MediaControlsBar`,
   the pre-CallDock document bottom edge). The shelf is a **third layout, `'shelf'`**, on the same branch
   (`if (embedded) { … }` around `HangoutOverlay.tsx:2361`). Document calls (`DocumentCallController`, RM
   `useDocumentCall`) are a different signalling path; unifying the two is a separate project and is out of scope.
2. **The chrome is UI `CallDock`, unchanged in look.** It was built to mockup 02 and pixel-compared for the document
   page (`compare/02-in-call-dock-*`). Chat gets the identical component, so both surfaces match and later dock
   changes land once. The app maps overlay state → `CallDockProps` the way `CallDockBinding` maps document-call
   state; that mapping is app code in RE.
3. **`ChatPanel` gets a `dock` slot in UI.** Its only slots are `canvas` (above the transcript, via
   `WrappedConversationSurface`) and `composer`. The mockup pins the shelf to the composer's top edge, inside the
   panel's bottom stack, so the slot is rendered between the message list / typing row and the
   `chat-panel-composer-slot`. Per the global rule, the primitive goes into UI first; no wrapper `<div>` hack in the
   page.
4. **Small `CallDock` API additions in UI, no visual change for the document page:**
   - `documents` and `onOpenDocuments` become optional; with no documents the chips and the `Documents` button are
     not rendered (a conversation call has no review documents).
   - `extras?: ReactNode` rendered in the controls row before the gear, so the shelf can carry what the panel and
     row chromes already offer: the reactions trigger, the `RecordingChip`, and `CallSidePanelToggles` (Chat /
     People / Effects / Devices / Captions). Docking to the shelf must not lose a destination the floating widget
     has.
5. **The side panel lives in the chat column's existing right pane, and the shelf stays put when it opens.**
   Today `showChatCanvas = callIsThisConversation && !sidePanel` undocks the call when a document or panel opens
   beside the chat, because a stage plus two panes is three things in one column. A shelf is ~132 px tall and
   coexists with a side pane, so that rule goes: the shelf stays docked while a side panel is open. `People`,
   `Settings` and the `CallSidePanelToggles` open the overlay's existing `CallSidePanel` (same `sidePanelTabs` /
   `activeSidePanelTab` state) hosted as a new chat side-panel kind (`ChatSidePanelRef` → `{ kind: 'call', tab }`),
   the same docked non-modal right column the document page uses for its call drawers (SPEC §2.6). If
   `ChatSidePanelRef` turns out too coupled to fit a call kind in this pass, fall back to `CallSidePanel` in a UI
   `Drawer` (`docked`, `modal={false}`, `backdrop={false}`, `width=400`) rendered by the page beside the chat
   column — but say so in the commit message.
6. **The drop target survives.** `VideoDockSlot` (UI `doc-editor`) today wraps the chat canvas with the label,
   the "Drop the call here" hint and the undock affordance. Above the composer: while the call is in flight for
   this conversation but floating, render the slot's compact drop hint; while docked, render the portal host
   bare — `CallDock` has its own pop-out (`onPopOut` → `dockTo(null)`), so a second undock control would be a
   duplicate.
7. **The shelf names the conversation.** `VideoDockTarget` gains an optional `title` (e.g. `#general`, `Alice
   Chen`, `Alice, Bob and Carol`), which the page knows and the overlay does not; the overlay falls back to
   `isRoom ? roomSlug : ringingLabel` when absent. `participantCount` = remotes + 1; `elapsedMs` from the
   overlay's `duration` clock; `phase` from `callWidgetStateForPhase` / the hangout machine phase
   (`connecting` / `active` / `reconnecting` / `ended` / `error`, as `CallDockBinding.PHASE`); tiles from
   `layoutLocal` / `layoutRemotes` (the same lists the row chrome feeds `CallTileRow`) via `StreamVideo`;
   `mic` / `camera` from `useDevicePreferences` (device lists, current ids, on/off, toggles), as
   `DeviceToggleSelect` expects; `screenShare` from `isScreenSharing` / `handleToggleScreenShare`; `onLeave` →
   `handleEnd`; `canEndForEveryone` when this browser started the call and others are present, if the overlay
   already knows that (otherwise leave it off).

## Lanes and order

**Lane 1 — UI (worktree: `git worktree add ../ui-components-wt-chat-shelf main`; another live session may build
from the main checkout).**
1. `ChatPanel` `dock?: ReactNode` — between the typing indicator and the composer slot, `shrink-0`,
   `data-testid="chat-panel-dock-slot"`. Story + a vitest that the slot renders above the composer slot.
2. `CallDock`: optional `documents` / `onOpenDocuments`; `extras`. A story `Conversation` (no documents, extras
   with a reactions button and side-panel toggles). Existing CallDock tests keep passing; add one for "no
   documents → no chips, no Documents button" and one for extras placement.
3. `npm run lint`, `npm test` (the `packaging.test.ts` failure is pre-existing — see 2.399.0), `npm run build`.
   Release **2.400.0** as one commit in the repo's convention (`release 2.400.0: …; dist`, CHANGELOG entry,
   package.json bump, rebuilt dist). Push `origin main` (github.com/connorhoehnslalom/ui-components — that is the
   remote `frontend/package.json` pins). Remove the worktree when done.

**Lane 2 — RE frontend (main checkout).**
1. `contexts/activeSession.ts`: `VideoDockTarget.layout: 'panel' | 'row' | 'shelf'`, optional `title`.
2. `HangoutOverlay.tsx`: the `'shelf'` chrome on the embedded branch, through `portalHost` like the others,
   `data-testid="hangout-overlay" data-chrome="shelf"`. Mapping per "Why" §7. Extras per §4.
3. `MessagesPage.tsx`: the chat dock target registers with `layout: 'shelf'` and the conversation `title`; the
   slot moves from `WrappedConversationSurface`'s `canvas` to `ChatPanel`'s `dock`; `showChatCanvas` no longer
   depends on `!sidePanel`; the `VideoDockSlot` per §6; side panel per §5.
4. Pin `@connorhoehn/ui-components` in `frontend/package.json` to the 2.400.0 commit hash, `npm install` in
   `frontend/`.
5. Tests (vitest, `frontend/`): `HangoutOverlay.shelf-dock.test.tsx` (shape of the existing
   `HangoutOverlay.*.test.tsx` suites: with a `'shelf'` dock target the overlay renders `CallDock` in the portal
   host with the title, `N people`, tiles for local + remotes, no Documents button, extras present; Leave calls
   the end path; pop-out calls `onDockTo(null)`; switching the target's layout to `'panel'` keeps the same
   `<video>` nodes — the re-parent guarantee); a MessagesPage test that the dock slot holds the call above the
   composer and stays while a side panel is open (mirror whichever MessagesPage suite already stubs the hangout
   domain; if none does, a focused render of the conversation surface is enough).
6. `npm run typecheck` (never `tsc --noEmit` — see repo CLAUDE.md), `npx vitest run` on the touched suites and
   the hangout/messages suites, `npm run build`.
7. Live check only if the stack is up (`http://localhost:15174` frontend, `:13001` platform, `:18080` gateway; at
   plan time only the gateway answered). If it is up: two browser contexts, start a call from a DM, open that DM
   in the callee, screenshot light + dark at 1280×720 and compare the bottom band with mockup 02. If it is not
   up, do not spend time bringing it up; say so in the report.
8. Commit on `main` (solo project, no PRs), subject in the repo's style, e.g.
   `feat(chat): the call you are on docks as the mockup-02 shelf above the composer (ui-components 2.400.0)`;
   push.

## Out of scope (do not start these)

- Porting the shelf into the Org / aws-agentcore portal (the Sep 27 Codex mockups); that follows once this lands.
- Unifying document calls with hangouts.
- The Sep 27 note about ≥ 4-level breadcrumb cards and a social pane indicator in the left rail.
- Any change to how a call starts, rings, or ends.

## Done means

- A DM or room call you are on shows, in that conversation, as `CallDock` directly above the composer, reading the
  conversation's name, the people count and the clock, with the tiles, mic/camera menus, Share, People, settings,
  pop-out and Leave — and no Documents control.
- Opening a document or panel beside the chat leaves the shelf where it is.
- Popping out returns the floating widget with the same `<video>` nodes (no re-mount).
- ui-components 2.400.0 released and pinned; typecheck, tests and build green in both repos; both pushed.

## Status — landed 2026-09-28

- **ui-components** `854d9919` release 2.400.0 (ChatPanel `dock` slot; CallDock optional `documents`, `extras`) and
  `d8848c82` release 2.401.0 (surface-tone `CallSidePanelToggles` / `ReactionPickerButton` for the shelf's light
  header; compact `VideoDockSlot` drop hint). Both on origin main. Lint and build green; tests 9915 passed, 1 failed
  (`packaging.test.ts`, pre-existing since 2.398.0).
- **realtime-examples** `8db17b0a` — lane 2 as planned, pinned to 2.401.0 (`d8848c82…`). `npm run typecheck` and
  `npm run build` green. New suites: `HangoutOverlay.shelf-dock` (5) and `MessagesPage.callShelf` (5), green. Full
  vitest 4024 passed; the 7 failures are `runCompare.test.tsx` / `pipelineStats.test.tsx`, which time out on
  `Failed to parse URL from /api/v2/pipelines/…` (a relative fetch under node's `fetch`), untouched by this change
  and failing on the previous pin too.
- **Side panel** took the preferred route (§5): a `call` `ChatSidePanelRef` kind (`?panel=call:<tab>`); the overlay
  renders `CallSidePanel` into the pane the page provides, tab synced both ways.
- **Deviation from "Done means" §3:** moving between dock spots re-parents the same host and keeps the `<video>`
  nodes; switching chrome (shelf ↔ panel ↔ floating) rebuilds the tiles, as the panel and row chromes already did.
  The tests pin what holds: same host node, same `MediaStream`, nodes survive a side-panel open. A node pool across
  chromes would be its own project (`AutoplayGate` owns the remote element).
- **Fixed on the way:** a pop-out was re-docked at once by the arrival effect (now docks once per arrival); the dock
  registry undocked on every re-registration of the same id (now only when the target is gone).
- **Live check — done 2026-09-28/29** (platform-api back up), judged by `scripts/dev/validate-chat-call-shelf.sh`,
  row by row in [`SHELF-AUDIT-LEDGER.md`](SHELF-AUDIT-LEDGER.md) with evidence under `audit/<id>/`. The shelf held
  where it was built right (A1 shelf 218 ms after `accepted`, flush on the composer; A2, A5, A7, A9, A13, A17, B1,
  B2, B6, B7, C1, C5, C6 match) and was wrong in 16 rows, each fixed and re-checked live: re-docking and the
  hidden-panel dock (A3, A4), the 1280×720 header (A8, A12), the caller's ring read as a call (A11 — dock phase
  `calling`), a group card left Live (A6), SFU outage / 401 read as a hang-up (A14, B8), LIVE and the card after a
  failed `/end` or a reload (A15, A16), leaked recording transports (B3), a screen share no shelf tile drew (B4),
  full-resolution video into 132×74 tiles (B5 — simulcast, the shelf takes the low layer), 24 idle frames a minute
  per client (C2 → 8), shelf renders and the speaker detector's rebuilds (C4 → once a second), and a DM drop across
  two gateway replicas (C3 — realtime-modules 0.98.1–0.98.3). The first mockup comparison (the bottom band of
  `mockups/02-in-call-dock.png`, light + dark, 1280×720 and 1640×960) is A8. Still open, recorded in the ledger:
  the clock re-renders the dock tiles and four people talking flip the speaker ring every 200 ms (ui-components
  `DockTile` / `useActiveSpeaker`, C4); a DM whose only message is the call card leaves the rail when you open
  another conversation (C5).
