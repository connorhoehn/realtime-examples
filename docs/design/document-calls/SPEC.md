# In-document calls — specification (2026-09-24)

A call that belongs to a document review: started from the document, ringing the collaborators, docked under the
editor, with a shared list of "review documents", a presenter that others can follow, and per-person device and
effect settings. Eight mockups in `docs/design/document-calls/mockups/` are the source of truth for the UI; this
document names every element in them, the ui-components primitive that renders it, the data behind it, where that
data lives with two gateway replicas, and the wire contracts.

Abbreviations: **UI** = `@connorhoehn/ui-components` (checkout `/Users/dev/Projects/ui-components`, `src/…`),
**RM** = `@connorhoehn/realtime-modules` (checkout `/Users/dev/Projects/realtime-modules`, `src/…`), **PA** =
platform-api (`/Users/dev/Projects/platform-api`), **RE** = this repo (`frontend/` or `src/` = gateway),
**LVS** = the live-video-streaming SFU (`@connorhoehn/lvs-react`, `file:../../live-video-streaming/packages/lvs-react`).
Line numbers are from the checkouts as read on 2026-09-24; the UI checkout is at 2.390.0 and RM at 0.95.4 while
`frontend/package.json` pins 2.390.5 (`fedd36aa`) and 0.95.11 (`9f034158`), so both library checkouts are behind
`origin/main` and must be pulled before any lane starts.

Rules this spec is held to (global `~/.claude/CLAUDE.md`, `CLAUDE.md`): every pixel comes from a UI primitive; a
missing primitive is added to UI first; every live read goes through an RM hook; no `style={{…}}`; the chat composer
stays pinned to the bottom of its column with nothing below or over it (memory: composer-pinned-bottom).

---

## 0. What exists today (so nothing is invented twice)

**Media transport is the LVS SFU over WHIP (publish) / WHEP (one subscription per remote publisher).** It is not IVS
and not a mesh. PA mints the stage token (`POST /api/video/sessions`, `/sessions/:id/join`, `/end`,
`/refresh-token`, `GET /sessions/document/:documentId`; `platform-api/src/routes/videoSessions.ts:233-838`) and
stores the session row in DynamoDB (`VideoSessionRepository.ts`, with `documentId`, lobby, recording decision). The
browser joins with `LVSHangoutSessionProvider` + `useLVSHangoutShared` from `@connorhoehn/lvs-react`, exactly as
`frontend/src/components/doc-editor/VideoCallPanel.tsx` and `components/hangout/HangoutOverlay.tsx` do. **This spec
reuses that path unchanged.** No new media stack.

**Call signalling is RM's `call` service** (`realtime-modules/src/call/`, re-exported by the gateway at
`src/realtime-fanout/call/types.ts`). Frames: client → server `{ service:'call', action, …data }`; server → client
`{ type:'call', action, data, timestamp }`; errors `{ type:'error', service:'call', message }`. Actions
(`types.ts:26`): `invite | accepted | declined | cancelled | ended | participant-state | user-status | status |
active-call | forget | forgotten`. `CallInvite` (`types.ts:66`) is `{ callId?, lobbyName?, targetUserIds?,
callerId?, [k]: unknown }` — extra keys ride through verbatim. `ParticipantStateBroadcast` (`types.ts:90`) carries
`cameraOn / audioOn / screenSharing / status ('in-call'|'left'|'on-hold') / displayName`. Invites expire after
`INVITE_TTL_MS = 60_000` (`CallService.ts:102`), duplicates within 5 s are dropped, the sweep runs only on the
`__leader:call-sweep` sentinel holder, and a disconnect that leaves ≤1 person starts a 30 s rejoin grace
(`CallService.ts:203`). Cross-node pubsub is one topic, `call:client-departed` (`CallService.ts:68`). State store:
`RedisCallStateStore` (`CallStateStore.ts:515`; keys `call:active:<id>`, `call:invites:user:<uid>`,
`call:user:<uid>`, `call:lobby:<name>`, `call:accepted:<id>`, `call:recent-invite:<id>`; TTL 60 s invites, 4 h
accepted). The gateway-side wiring is in §4.

**The app already has** a global hangout domain (`frontend/src/providers/HangoutDomainProvider.tsx`:
`openHangout`, `callUsers`, `inCallUserCalls`, `activeSession`, dock targets), an incoming-call listener
(`hooks/useIncomingCalls.ts` → `components/hangout/IncomingCallToast.tsx`, rendered with UI `CallStartedBanner`),
a document-scoped call (`VideoCallPanel.tsx` + `hooks/useVideoCall.ts`, which stores `activeCallSessionId` in the
Y.Doc meta and uses the documentId as the LVS lobby name), device preferences in localStorage
(`hooks/useDevicePreferences.ts`, edited by UI `DeviceSettingsPanel`), media effects (RM `useMediaEffects` +
UI `WrappedMediaEffectsTray` / `WrappedMediaEffectsPreviewPanel`), live captions (`src/caption-relay.ts` →
`captions:<sha1(arn)[:24]>` subscribe channel, UI `TranscriptOverlay`), recording decisions
(`src/call/recording-decision.ts`), a call log (PA `/api/calls/log/*`), follow mode in the editor
(`DocumentEditorPage.tsx:728-1220`, `FollowModeBar`), and a `Call` toolbar button with a popover
(`components/call/CallToolbarControls.tsx`, `CallPickerPopover.tsx` on UI `InlinePopover`).

**What does not exist:** a durable call entity with a title and a review-document list; a "presenting" state shared
across the call; ringing from a document with a message; a dock that is part of the `EditorShell` footer rather than
a draggable `CallWidget`; device enumeration in RM; the drawer/popover/panel compositions in §2.

---

## 1. Geometry

The mockups are 1586 × 992 px renders of a 1672 × 941 viewport (scale ≈ 1.054 horizontally; vertical positions
below are quoted in mockup pixels and hold to ±6 px after scaling). The three-column frame is the existing one
(`DocumentExplorer.tsx` → UI `ExplorerLayout`): app rail 0–44, explorer rail 44–342, pane from 342, and a right
column when a panel is open. Every call surface fits inside that frame; none of them is a modal (the operator's
"never more than one modal" constraint in `CallPickerPopover.tsx:6-10` applies).

| Surface | Mockup | Region (mockup px) | At 1672 × 941 | At 1280 × 720 |
|---|---|---|---|---|
| Start-call drawer | 01 | x 1200–1586, y 52–992 (386 wide) | right column, 400 px | right column, 360 px; pane scrolls, explorer rail auto-folds to the icon strip (`ExplorerLayout` `onToggleRail`) |
| In-call dock | 02 | x 342–1586, y 700–840 (140 tall) | footer slot above the composer, full pane width | same, tiles 132 × 74; header chips collapse (§2.2) |
| Call settings drawer | 03b, 04 | x 1226–1586, y 52–992 (360 wide) | right column, 380 px | right column, 340 px, body scrolls |
| Incoming-call popover | 05 / 05b | x 1163–1570, y 60–450 (407 × 390) / x 1195–1570, y 55–325 (375 × 270) | anchored under the toolbar `Call` button | the compact variant (05b) always |
| Call side panel | 06 | x 1210–1586, y 52–992 (376 wide) | right column, 380 px | right column, 340 px |

Dark mode: every surface uses the UI tokens (`--color-surface-panel`, `-border`, `-primary`, `-danger`,
`-text-*`), flipped by `data-theme="dark"` on `<html>` (`ui-components/src/styles.css:304`). The tile row is dark
in both themes on purpose (`styles.css:184`, `--color-video-stage` / `--color-video-tile`); the dock header row,
the drawers and the popover follow the page theme. No surface may set `data-theme="dark"` on itself (the current
`VideoCallPanel.tsx:263` does; the dock replaces it).

---

## 2. Surfaces, element by element

Copy is verbatim from the mockups. "Renders with" names the UI primitive; **NEW** marks one that lane A adds. Props
sketches are in §3.

### 2.1 Start a call — mockup 01

Opened from the document header's `Call` action (the mockup's toolbar reads **Start call** with a phone icon while
no call exists) or from the document `⋯` menu. It is a docked, non-modal right column: UI `Drawer`
(`shared/Drawer.tsx`; `docked`, `modal={false}`, `backdrop={false}`, `width=400`) hosted in the explorer's
`ContextColumn` through `useDocumentAsideOptional().hosts` (`explorer/documentAside.ts:50`).

| # | Element (copy) | Position (mockup px) | Renders with | State |
|---|---|---|---|---|
| 1 | Header **Start a call**, close `×` right | y 76 | `Drawer` `title` + built-in close | — |
| 2 | Editable call title **Auth architecture review** with pencil | y 126, full width | **NEW** `EditableHeading` (`shared/`) — text + pencil `IconButton`, click → inline `Input`, Enter/blur commits, Esc reverts | default = `"<document title> review"`; empty → reverts to default |
| 3 | Segmented **Video** \| **Audio** | y 152–190, full width, Video selected | `SegmentedControl` (`shared/SegmentedControl.tsx:66`) | selected value = call media mode; `Audio` starts with camera off and hides the camera pre-check (row 15 shows only `Mic on`) |
| 4 | **Review documents** label, **+ Add** link right | y 219 | section heading = `Drawer` body `DetailSection`-style label (`Inline` + `Button variant=link`) | — |
| 5 | Document rows **Auth architecture**, **Migration brief** with doc icon and `×` | y 252, 286 (34 px rows) | **NEW** `ReviewDocumentList` (`video/`) rows `{id, title, subline?, trailing:'remove'}` | the open document is always first and cannot be removed (its `×` is hidden); `+ Add` opens the existing document picker (`DocumentShareDialog`'s search, or `UserPicker`-style `searchDocuments`) |
| 6 | Helper **Existing document access applies.** + **Manage** link | y 317 | `InlineAlert`-free: `Text` tertiary + `Button variant=link` | `Manage` opens `DocumentShareDialog` for the open document |
| 7 | **People** label | y 357 | section label | — |
| 8 | Search **Find people, teams or channels** | y 375–411 | `UserPicker` (`shared/UserPicker.tsx`; `searchUsers`, `presenceUsers`) — its input | typing filters the collaborator list below and the directory (`usePeopleDirectory`) |
| 9 | Chips **Alice Chen ×**, **Frank Davis ×** | y 435 | `UserPicker` selection chips (`Chip` with `onRemove`) | one chip per selected person, from rows 10 and from search picks |
| 10 | **Document collaborators** rows: avatar with presence dot, name, status (**Online** / **Offline** / **Online** / **Away**), checkbox | y 476 label; rows y 508, 549, 590, 631 (41 px) | **NEW** `CollaboratorCheckList` (`video/`) — `Avatar` + `PresenceDot` + name + status label + `Checkbox` | checked ⇔ chip present; disabled with tooltip "You" for self; **Offline** rows stay selectable (they get the link, not a ring); loading → 3 `Skeleton` rows; empty → "No one else has this document open" |
| 11 | Footnote **Offline people can use the invite link.** | y 668 | tertiary text | — |
| 12 | **Message** (optional) label + textarea **Review the sign-in flow and migration plan.** | y 712; box y 727–777 | `Textarea` (`forms/`) | max 280 chars, optional |
| 13 | Checkbox **Ring online participants** (checked) | y 800 | `Checkbox` (`forms/Checkbox.tsx:132`) | unchecked → the call starts without invites; people learn from the header pill (§2.7) |
| 14 | Divider | y 826 | `Divider` | — |
| 15 | **Mic on** (mic icon) · **Camera on** (camera icon) · **Settings** link right | y 850 | **NEW** `MediaPrecheckRow` (`video/`) — two `Button variant=ghost` toggles with `MicIcon`/`VideoIcon` and a `Button variant=link` | toggles read `Mic off` / `Camera off` with the off icons; permission denied → the toggle is disabled with tone danger and title "Microphone blocked in the browser"; `Settings` opens §2.3 with `initialTab='audio-video'` without closing this drawer |
| 16 | **2 people selected** | y 900 | tertiary text in `Drawer` `footer` | "No one selected" / "1 person selected"; with `Audio` mode: unchanged |
| 17 | **Copy invite link** (link icon, secondary) · **Start call** (primary) | y 920–958; x 1220–1375 and 1465–1568 | `Button variant=secondary` + `Button variant=primary` | `Start call` disabled while the title is empty or media permission is pending; `starting` → primary shows `Spinner` + "Starting…"; error → `Banner variant=danger` above the footer ("Could not start the call — <reason>", `Retry`); success → the drawer closes and §2.2 mounts |

Top nav in this mockup shows **Start call** (phone) in place of `Call`: the existing `CallToolbarControls` label
becomes `Start call` when the current page is a document and no call exists for it, `In call` while in one (mockups
02–06), `Call` elsewhere (unchanged).

### 2.2 In-call dock — mockup 02

Mounted in `EditorShell`'s `footer` slot **above** `DocumentComposerDock` (`DocumentEditorPage.tsx:2421-2437`,
`:2489`), so the composer keeps the bottom edge. It is one **NEW** composite, `CallDock` (`video/CallDock.tsx`),
built from existing pieces. Not the draggable `CallWidget`, and not `EmbeddedCallPanel`: both are owned by the live
`fix/call-dock-grip` worktree in UI and neither has the header-row shape.

| # | Element (copy) | Position | Renders with | State |
|---|---|---|---|---|
| 1 | Title **Auth architecture review** (bold) | y 725, x 362 | `CallDock` header, `Text weight=semibold` | title from the call entity; click → §2.6 side panel |
| 2 | **4 people · 09:41** | x 555 | `Text tertiary`; elapsed from `useElapsed(startedAt)` | "1 person" while alone; `Connecting…` before the SFU joins; `Reconnecting…` (warning tone) in `reconnecting` |
| 3 | Doc chips **Auth architecture**, **Migration brief** (doc icon) | x 680, 815 | `Chip` with `DocumentIcon`; the presented one has accent tone and a `Presenting` `Badge` | hidden below 1180 px pane width (mockups 03b/06 show them gone) — the `Documents 2` button carries the count |
| 4 | Mic split button (icon ▾) | x 955–1015 | **NEW** `DeviceToggleSelect` (`video/`) — a `Button` toggle joined to a `DropdownMenu` of devices (`useMediaDevices`) | on / off (`MicOffIcon`, danger tone); `disabled` when permission denied; speaking → thin accent ring (`useAudioLevel`) |
| 5 | Camera split button | x 1020–1075 | `DeviceToggleSelect` (`kind='camera'`) | off in `Audio` mode by default; menu lists cameras + "Blur background…" shortcut to §2.4 |
| 6 | **Share** (screen icon) | x 1083–1152 | `Button variant=outline size=sm` with `ScreenShareIcon` | reads `Stop sharing` (danger outline) while sharing; `screenShareDisabled` when another person shares (title "Alice is sharing") |
| 7 | **People 4** | x 1160–1257 | `Button variant=outline` + `Badge value=4` | opens §2.6 on the People section; `secondary` variant while that panel is open |
| 8 | **Documents 2** | x 1265–1385 | `Button variant=outline` + `Badge` | opens §2.6 on Review documents; hidden below 980 px pane width (mockup 06) |
| 9 | Gear | x 1397–1425 | `IconButton` `SettingsIcon` | opens §2.3 |
| 10 | Expand ⤢ | x 1440–1470 | `IconButton` `PopOutIcon` | pops the call out to the global `HangoutOverlay` (existing `useActiveSession().dockTo(null)` path); the dock then collapses to the one-line header with `Return` |
| 11 | **Leave** (phone-off, red) | x 1480–1566 | `Button variant=primary tone=danger` `PhoneOffIcon` | host leaving with others present → `ConfirmPopover` "Leave the call? Others stay on." with `Leave` / `End for everyone`; last person leaving ends the call |
| 12 | Tiles **You**, **Alice Chen**, **Frank Davis**, **Bob Martinez** (initials BM, dim, muted icon) | y 752–835, 166 × 84 each, 8 px gap, left-aligned | `CallTileRow` (`video/CallTileRow.tsx:52`; `participants`, `localParticipant`, `activeSpeakerId`, `tileWidth`) over `ParticipantTile` (`isLocal`, `isMuted`, `videoElement`, `avatarUrl`) | selected ring = the person being followed (Alice, accent 2 px) — `CallTileRow` gets a `highlightedId` prop; active speaker = existing speaking ring; camera off = avatar tile (initials on `--color-video-tile`); muted = `MicOffIcon` bottom-right; > 6 people → the row scrolls horizontally and a `+N` `Avatar` tile ends it; screen share → the sharer's tile shows `ScreenShareIcon` and the shared stream replaces the tile video; `reconnecting` → tiles keep the last frame with a 40 % `--color-surface-inverse` veil and `ReconnectingBanner` above the row |
| 13 | Follow banner **Following Alice · Session flow** — **Stop following** | y 277–309 over the editor (above the page, below the ruler) | `FollowModeBar` (`doc-editor/FollowModeBar.tsx:17`) **extended** with `location?: string` (the section title) | shown only while `following` is set; the location is the followed person's `currentSectionId` title from awareness; empty when unknown; `autoStopOnInteract` stops it when the follower scrolls or types |
| 14 | Remote caret label **Alice** at "Session flow" | in the page | existing remote caret rendering (awareness `cursor`) | unchanged |
| 15 | Header **Call · 4** (green phone) between ⓘ and ⋯ | y 111, x 1418–1495 | `Button variant=outline` + `PhoneIcon` (success tone) + count, in `EditorShell` `headActions` | replaces the mockup-01 `Start call` header action; click toggles §2.6; while a call exists that you are **not** in it reads **Join · 3** (§2.7) |
| 16 | Top nav **In call** | y 23 | existing `CallToolbarControls` label | click opens §2.6 |

Dock states: `connecting` (header + one skeleton tile, controls disabled except Leave), `active`, `reconnecting`,
`ended` (one line: "Call ended · 12:04 · **Recording will appear in the conversation**" or "· Not recorded (<reason>)"
from `callCardRecordingFields`, with a `Dismiss` link; auto-dismisses after 10 s), `error` (`Banner variant=danger`
in the footer slot: "Lost the call — <reason>" with `Rejoin` and `Dismiss`). At 1280 × 720 the tile row is 74 px tall
and the header wraps chips off first, then the `Documents` and `People` labels shrink to icon + badge.

**Conversation shelf (2026-09-28, realtime-examples `8db17b0a`; as shipped after the 2026-09-29 audit,
ui-components 2.406 and later).** The same `CallDock` is the chrome a *hangout* gets inside its conversation: `MessagesPage`
registers the chat column as a `VideoDockTarget` with `layout: 'shelf'` and the conversation's title, and
`HangoutOverlay` draws `HangoutShelfDock.tsx` (overlay state → `CallDockProps`, memoised) through its permanent portal
host into `ChatPanel`'s `dock` slot, right above the composer. No `documents`; `extras` carries the reactions trigger,
the recording chip and the side-panel toggles (not People or Devices — the dock's own People button and gear open
those). Phases: the caller's side reads `calling` until the accept ("Calling <name>…", no clock, no head count, Share
disabled, Leave reads Cancel), then `active` with the clock from the accept; a transport the SFU dropped is
`reconnecting`, then `error` "Lost the call" with Rejoin — never a hang-up. People / Devices / Chat / Effects open as
the `call` chat side-panel kind (`?panel=call:<tab>`), in the page's right-hand pane beside the shelf, tab and URL in
step both ways; on a view of the conversation with no composer (Documents, Files) the call floats and re-docks on
Chat. Shelf tiles ask the SFU for the lowest simulcast layer (spatial 0, 320×240 from a 640×480 camera); popped out,
the same consumers switch to the top layer. Audit: `CHAT-CALL-SHELF-AUDIT-GOAL.md` and `SHELF-AUDIT-LEDGER.md`.

### 2.3 Call settings, Audio & video — mockup 03b (03 deltas noted)

A second docked `Drawer` (`width=380`, title **Call settings**) in the same right column; opening it while §2.6 is
open replaces it, and `Done` returns to whatever was open before. Tabs **Audio & video** · **Effects** · **Captions**
are UI `Tabs` (`variant=underline`). The whole tab is one **NEW** `AudioVideoSettingsForm` (`video/`), an extension
of `DeviceSettingsPanel` (`video/DeviceSettingsPanel.tsx:68`, which today is three bare selects) — the old panel stays
for its existing callers.

| # | Element (copy) | Position | Renders with | State |
|---|---|---|---|---|
| 1 | Header **Call settings**, close `×` | y 79 | `Drawer` title | — |
| 2 | Tabs **Audio & video** (active) · **Effects** · **Captions** | y 122 | `Tabs` | `Captions` tab: `Switch` "Show live captions" + `Select` language (en only today) — it is the existing `captionsOn` toggle from `HangoutOverlay.tsx:663`, nothing more |
| 3 | **Microphone** + select **MacBook Pro Microphone** | y 171; select y 190–224 | `Select` (`forms/Select.tsx:92`) fed by `useMediaDevices().microphones` | empty list → single disabled option "No microphone found"; permission denied → `InlineAlert tone=danger` "Microphone blocked — allow it in the browser's site settings" replaces the select |
| 4 | **Input level** + 10-segment meter (6 lit green) + **Test mic** (outline button) | y 255 | **NEW** `AudioLevelMeter` (`video/`; wraps `DotMeter` + `useAudioLevel`) and `Button variant=outline size=sm` | live level of the selected mic; `Test mic` records 3 s and plays it back (button reads `Recording…` then `Playing…`); disabled while denied |
| 5 | **Noise reduction** + `Switch` (on) | y 300 | `Switch` (`shared/Switch.tsx:40`) | maps to `noiseSuppression` constraint; re-acquires the track on change |
| 6 | **Speakers** + select **MacBook Pro Speakers** | y 362; select y 381–415 | `Select` from `useMediaDevices().speakers` | hidden entirely when `setSinkId` is unsupported (Safari), with the volume row kept |
| 7 | Speaker icon + slider (≈ 65 %) + **Test sound** | y 447 | **NEW** `VolumeSlider` (`video/`; `SpeakerIcon` + `forms/Slider.tsx:33`) + `Button variant=outline size=sm` | volume is the `<audio>`/`<video>` element gain (client-local); `Test sound` plays a 1 s tone through the chosen sink |
| 8 | **Camera** + select **FaceTime HD Camera** | y 510; select y 529–563 | `Select` from `useMediaDevices().cameras` | as row 3 |
| 9 | Preview (16:10, x 1245–1566, y 572–736) with chip **Your preview** | — | `StreamVideo` (`video/`) inside a `Card`-less rounded frame; `Chip` overlay bottom-left | mirrored per row 10; camera off → avatar placeholder with "Camera is off"; denied → the `InlineAlert` from row 3; loading → `Skeleton` |
| 10 | Checkbox **Mirror my preview** (checked) | y 759 | `Checkbox` | client-local, affects only the local preview/tile |
| 11 | **Quality** + select **Auto** | y 795 | `Select` options Auto / 720p / 480p / 360p | maps to the publish constraints (`constraintsFor`, `useDevicePreferences.ts:32`) |
| 12 | **› Advanced** | y 851 | `Disclosure` | contents: `Switch` "Echo cancellation" (on), `Switch` "Auto gain control" (on), `Select` "Frame rate" Auto / 30 / 15 |
| 13 | Checkbox **Use these devices next time** (checked) | y 896 | `Checkbox` | checked → choices persist to localStorage (`call-device-preferences`, `useDevicePreferences.ts:11`); unchecked → session only |
| 14 | Footer **Devices update immediately** · **Done** (primary) | y 957 | `Drawer` `footer`: tertiary text + `Button variant=primary` | `Done` closes; there is no Cancel because every change is applied on the spot |

Mockup 03 differences (superseded): device names were generic (**Built-in microphone**, **MacBook speakers**,
**Built-in camera**); **Test mic** / **Test sound** were text links, not outline buttons; the preview chip read **Your
camera**; there was no divider between Advanced and the persistence checkbox; the footer text had a period and
**Done** was an outline button; and the dock wrongly spanned under the explorer rail (x 218). 03b is authoritative on
all of these.

### 2.4 Call settings, Effects — mockup 04

Same drawer, `Effects` tab. Content is RM `useMediaEffects` (`client/media-effects/useMediaEffects.ts:186`:
filters, backgrounds, face sprites, `beginPreview` / `applyPreview` / `cancelPreview`, `previewTrack`) rendered by the
existing `MediaEffectsPreviewPanel` (`video/MediaEffectsPreviewPanel.tsx:100`) and `MediaEffectsTray`
(`video/MediaEffectsTray.tsx:156`), through `WrappedMediaEffectsPreviewPanel` /
`WrappedMediaEffectsTray` (`integrations/realtime-modules/`). The tray must gain a `layout='grid'` variant if its
current rendering is a strip: the mockup is a 3-column thumbnail grid.

| # | Element (copy) | Position | Renders with | State |
|---|---|---|---|---|
| 1 | Preview (x 1245–1566, y 153–323) with chip **Preview · Only you** | — | `MediaEffectsPreviewPanel` `previewStream` | preview shows the pending effect on `previewTrack`; camera off → "Turn the camera on to preview effects" `EmptyState` and the grids stay enabled |
| 2 | **Changes appear in the call after Apply.** | y 341 | tertiary text (panel `hint`) | — |
| 3 | **Filter** + **Reset** link | y 382 | tray section heading with `Button variant=link` | `Reset` → `None` for filter only |
| 4 | Grid **None** · **B&W** · **Warm** (selected) / **Cool** · **Sepia** · **More...** | y 403–560, thumbs 96 × 56, 3 per row | `MediaEffectsTray` `filters` (grid) — thumb = the preview frame with the filter's CSS applied; selected = 2 px accent ring | `More...` opens the rest of the catalogue below (expand in place) |
| 5 | **Background** grid **None** · **Blur** (selected) · **Dusk** / **Ocean** · **Forest** · **+ Custom** (dashed) | y 590–760 | `MediaEffectsTray` `backgrounds` with `backgroundMode` | `+ Custom` opens a file picker (image ≤ 5 MB), the pick becomes a thumb; unsupported (no WebGL / MediaPipe load failed) → the section shows `InlineAlert` "Backgrounds need a newer browser" |
| 6 | **Face effects** + select **None**; icons **Sunglasses** · **Dog ears** · **More** | y 789–905 | `Select` + `MediaEffectsTray` `faceSprites` (icon buttons) | one at a time |
| 7 | Footer **2 changes** · **Cancel** · **Apply** (primary) | y 959 | `MediaEffectsPreviewPanel` `isDirty` count + `onCancel` / `onApply` | `Apply` disabled at 0 changes; applying swaps the published track (`replaceLocalVideoTrack`, verified on the wire by `e2e/tests/calls/media-effects.spec.ts`); `Cancel` reverts the preview |

Effects are **client-local**. Nothing about them is shared; peers only see the resulting video.

### 2.5 Incoming call popover — mockups 05 and 05b

Replaces `IncomingCallToast`'s `CallStartedBanner` for **document** invites (DM/room invites keep the banner). Anchored
to the toolbar `Call ▾` button with UI `InlinePopover` (`shared/InlinePopover.tsx:135`, `placement='bottom-end'`),
the same anchor `CallPickerPopover` uses. One **NEW** `IncomingCallPopover` (`video/`) with a `compact` prop; the
compact form (05b) is used below 1440 px viewport width, when a second invite is queued, or when the user is
already in a call.

| # | Element (copy) | Position (05) | Compact (05b) | Renders with | State |
|---|---|---|---|---|---|
| 1 | Green phone icon + **Incoming call** + close `×` | y 82 | y 79 | popover header, `PhoneIcon tone=success`, `IconButton` close | ringing → the icon pulses (`motion-safe:animate-pulse`); close = "Not now" |
| 2 | Avatar **CH** + **Connor Hoehn** / **invited you to a review** | y 126–148 | one line **Connor Hoehn invited you** | `Avatar name` + text | caller from the invite |
| 3 | Title **Auth architecture review** | y 187 | y 161 | `Text size=lg weight=semibold` | — |
| 4 | Doc icon + **Auth architecture** (link) · **+1 document** (link) | y 224 | **+1** and **3 in call** right-aligned | `DocumentIcon` + `Button variant=link` ×2 | first link opens the document (without answering); `+N` opens a `Tooltip` listing the rest |
| 5 | Avatar stack **CH AC FD** + **3 people in the call** | y 273 | folded into row 4 as **3 in call** | `CallParticipantStrip` (`video/CallParticipantStrip.tsx:134`, `maxVisible=3`) + text | count from the invite's `participantCount`; "Nobody has joined yet" when 0 |
| 6 | Divider | y 311 | — | `Divider` | — |
| 7 | **Mic on ▾** · **Camera off ▾** · gear | y 346 | y 245 | `DeviceToggleSelect` ×2 + `IconButton SettingsIcon` | the chosen states are the join media state; gear opens §2.3 as a floating (`docked={false}`) drawer without dismissing the ring |
| 8 | **Not now** (ghost) · **Join call →** (primary) | y 412 | y 295 | `Button variant=ghost` + `Button variant=primary` with `ArrowRightIcon` | `Join call` → `accepted`, the document route opens if not already there, the dock mounts in `connecting`; `Not now` → `declined { reason:'not-now' }`; the ring expires after 60 s → popover closes and the caller's dock shows "Bob didn't answer" in the People list (missed); busy (already in a call) → compact form with **Switch** instead of **Join call** (the existing `inCall` busy variant of `IncomingCallToast`) |

Ringing also plays the existing ringtone (reduced-motion suppresses it, `IncomingCallToast.tsx:55`). Multiple
invites queue FIFO (`e2e/tests/calls/invite-queue-fifo.spec.ts` covers the toast; the popover inherits the same
`useIncomingCalls` queue).

### 2.6 Call side panel — mockup 06

A `ContextColumn` panel (registered like the Workbench, `explorer/workbenchEntries.tsx`) rendered by one **NEW**
`DocumentCallPanel` (`video/`). It stays open across document navigation while the call lasts.

| # | Element (copy) | Position | Renders with | State |
|---|---|---|---|---|
| 1 | **Call** + pop-out icon + close `×` | y 80 | panel header (`DockedAside`-style title) with `IconButton PopOutIcon` (= dock row 10) and close | — |
| 2 | **Auth architecture review** / **4 people · 09:41** | y 129 / 155 | `Text` + tertiary | as dock rows 1–2 |
| 3 | **People 4** + **Invite...** (outline) | y 209 | section heading with `Badge` + `Button variant=outline size=sm` | `Invite...` opens `InviteToCallDialog` (`hangout/InviteToCallDialog.tsx:49`) over `usePeopleDirectory` — the existing mid-call invite (`CALL-JOURNEY-BACKLOG` J6) with `documentId` added to the invite |
| 4 | Person rows: avatar (photo or initials, presence dot), name, sub-status, mic icon, ⋯ — **Connor Hoehn (you)** / **Host**; **Alice Chen** / **Presenting** (blue, monitor icon); **Frank Davis**; **Bob Martinez** / **Camera off** (muted mic icon) | y 265, 329, 392, 456 (64 px) | **NEW** `CallPeopleList` (`video/`; `Avatar`, `PresenceDot`, text, `MicIcon`/`MicOffIcon`, `DropdownMenu`) | sub-status precedence: `Presenting` › `Sharing screen` › `Camera off` › `Reconnecting…` › `Ringing…` (invited, not yet answered, dim row with pulsing dot) › `Didn't answer` (missed, dim, with `Ring again`) › `Declined` › `Left` (removed after 30 s); the `Host` label is the call's `hostUserId`; ⋯ menu: **Follow** / **Stop following**, **Mute for me**, host-only **Mute**, **Remove from call**, **Make host** |
| 5 | **Review documents 2** + **+ Add** | y 540 | section heading + `Button variant=link` | as §2.1 row 4 |
| 6 | Rows **Auth architecture** / **Presenting · Alice** (selected, accent bg, open-external icon); **Migration brief** / **Up next** | y 590, 652 | `ReviewDocumentList` rows `{ subline, selected, trailing:'open' }` | sublines: `Presenting · <name>`; `Up next` (the row after the presented one); nothing otherwise; the open-external icon navigates to that document in this tab (the call survives navigation, §4); rows are reorderable by drag (`onReorder`) for the host |
| 7 | **Present this document** (monitor icon, outline) · **Copy call link** (link) | y 720 | `Button variant=outline` + `Button variant=link` with `LinkIcon` | reads **Stop presenting** while you present; disabled with title "Alice is presenting" when someone else does (host may take over: the menu on their row) |
| 8 | **Document access stays unchanged.** · **Manage access** | y 805 | tertiary text + `Button variant=link` | opens `DocumentShareDialog` |

Empty People (alone): rows for everyone invited with `Ringing…`, then "Waiting for others — **Copy call link**".
Loading: the header + `Skeleton` rows. Error (call state feed lost): `InlineAlert tone=warning` "Reconnecting to the
call…" at the top; the lists stay.

### 2.7 Surfaces the mockups imply but do not draw

- **Join an existing call.** When the document has a live call you are not in, the header action reads **Join · 3**
  (`Button variant=outline`, success tone) and the explorer row for the document shows `CallPresenceIndicator`
  (`hangout/CallPresenceIndicator.tsx:32`) with the face pile. Clicking joins with the last-used media state
  (`connecting` dock). The list-page row gets the same indicator through `DocumentInfo.activeCallSessionId` (already
  in `useDocuments.ts:19`).
- **Presenting, seen by a follower.** When the presented document changes, followers navigate to it (route change)
  and the dock stays mounted; the follow banner reads **Following Alice · <section>** in the new document. Following
  is per person and opt-in; joining a call does not follow anyone. `Present this document` by a host sets everyone's
  follow target **only if** they were already following the previous presenter.
- **Ended.** The dock `ended` line (§2.2) and the existing conversation card (`server.ts onCallEnded` →
  `recording-decision.ts`), unchanged.
- **Permission denied / no devices.** Every mic/camera control is disabled with a title; the call can still be
  joined receive-only. `MediaPrecheckRow`, `DeviceToggleSelect` and `AudioVideoSettingsForm` all take a
  `permission: 'prompt'|'granted'|'denied'|'unavailable'` from `useMediaDevices`.

---

## 3. Primitives: existing ones reused, new ones to add to UI

Every new primitive lives in `ui-components/src/components/video/` unless noted, is exported from
`src/components/video/index.ts` (so it reaches `@connorhoehn/ui-components/video`), has a story and a unit test,
and takes `className` + `'data-testid'` like its neighbours. Tone/size props follow `Button` / `IconButton`.

### 3.1 Reused as they are

`Drawer` (shared, docked/non-modal), `InlinePopover`, `Tabs`, `SegmentedControl`, `Switch`, `Checkbox`, `Select`,
`Textarea`, `Slider`, `DotMeter`, `Chip`, `Badge`, `Avatar`, `PresenceDot`, `Tooltip`, `DropdownMenu`,
`Disclosure`, `Divider`, `Skeleton`, `EmptyState`, `Banner`, `InlineAlert`, `Button`, `IconButton`, `UserPicker`,
`InviteToCallDialog`, `InviteCandidateList`, `CallParticipantStrip`, `CallPresenceIndicator`, `CallTileRow`,
`ParticipantTile`, `StreamVideo`, `ReconnectingBanner`, `TranscriptOverlay`, `RecordingChip`, `MediaEffectsTray`,
`MediaEffectsPreviewPanel` (+ their `Wrapped*` adapters), `DeviceSettingsPanel` (kept for old callers),
`DocumentShareDialog`, `EditorShell` (`footer`, `headActions`), `ContextColumn`, `useAudioLevel`,
`useActiveSpeaker`, the `MediaIcons` set (`MicIcon`, `MicOffIcon`, `VideoIcon`, `VideoOffIcon`, `PhoneIcon`,
`PhoneOffIcon`, `ScreenShareIcon`, `SettingsIcon`, `PopOutIcon`, `UsersIcon`, `CaptionsIcon`).

### 3.2 Small additive changes to existing primitives

- `doc-editor/FollowModeBar.tsx`: `location?: string` — rendered as ` · <location>` after the name, in the same
  weight as the mockup ("**Following Alice** · Session flow"). `shared/FollowBanner.tsx` gets the same prop.
- `video/CallTileRow.tsx`: `highlightedId?: string | null` (2 px accent ring, distinct from the speaking ring) and
  `overflow?: 'scroll' | 'collapse'` (default `collapse` → `+N` tile).
- `video/MediaEffectsTray.tsx`: `layout?: 'strip' | 'grid'` with `columns` (default 3) and `onSelectCustomBackground`.
- `hangout/InviteCandidateList.tsx`: `extraFields?: Record<string, unknown>` passed through to `onInvite` so the
  document context rides on a mid-call invite (or lane D wraps `onInvite`; either is fine — pick the wrapper if the
  list is being edited by someone else).

### 3.3 New primitives (props sketches)

```ts
// shared/EditableHeading.tsx
interface EditableHeadingProps { value: string; placeholder?: string; onCommit(next: string): void;
  size?: 'md' | 'lg'; readOnly?: boolean; editLabel?: string }

// video/ReviewDocumentList.tsx
interface ReviewDocumentItem { id: string; title: string; subline?: ReactNode; selected?: boolean;
  removable?: boolean; icon?: ReactNode }
interface ReviewDocumentListProps { items: ReviewDocumentItem[]; trailing: 'remove' | 'open';
  onRemove?(id: string): void; onOpen?(id: string): void; onSelect?(id: string): void;
  onReorder?(id: string, index: number): void; emptyLabel?: string }

// video/CollaboratorCheckList.tsx
interface CollaboratorRow { userId: string; name: string; avatarUrl?: string; color?: string;
  presence: 'online' | 'away' | 'offline'; statusLabel: string; disabledReason?: string }
interface CollaboratorCheckListProps { title: string; rows: CollaboratorRow[]; selected: string[];
  onToggle(userId: string, next: boolean): void; loading?: boolean; emptyLabel?: string; footnote?: ReactNode }

// video/MediaPrecheckRow.tsx
interface MediaPrecheckRowProps { micOn: boolean; cameraOn: boolean; showCamera?: boolean;
  permission: MediaPermission; onToggleMic(): void; onToggleCamera(): void; onOpenSettings(): void }
type MediaPermission = 'prompt' | 'granted' | 'denied' | 'unavailable';

// video/DeviceToggleSelect.tsx
interface DeviceOption { deviceId: string; label: string }
interface DeviceToggleSelectProps { kind: 'microphone' | 'camera'; on: boolean; onToggle(): void;
  devices: DeviceOption[]; selectedDeviceId?: string; onSelectDevice(deviceId: string): void;
  permission: MediaPermission; level?: number /* 0..1, mic only */; size?: 'sm' | 'md';
  extraItems?: DropdownMenuItem[] /* e.g. "Blur background…" */; disabledReason?: string }

// video/AudioLevelMeter.tsx
interface AudioLevelMeterProps { level: number /* 0..1 */; segments?: number; label?: string }
// video/VolumeSlider.tsx
interface VolumeSliderProps { value: number /* 0..1 */; onChange(v: number): void; onTest?(): void;
  testLabel?: string; muted?: boolean }

// video/AudioVideoSettingsForm.tsx  (rows 3–14 of §2.3; controlled, applies immediately)
interface AudioVideoSettings { microphoneId?: string; speakerId?: string; cameraId?: string;
  noiseSuppression: boolean; echoCancellation: boolean; autoGainControl: boolean; volume: number;
  mirrorPreview: boolean; quality: 'auto' | '720p' | '480p' | '360p'; frameRate: 'auto' | 30 | 15;
  rememberDevices: boolean }
interface AudioVideoSettingsFormProps { value: AudioVideoSettings; onChange(next: AudioVideoSettings): void;
  devices: { microphones: DeviceOption[]; speakers: DeviceOption[]; cameras: DeviceOption[] };
  permission: { microphone: MediaPermission; camera: MediaPermission }; micLevel: number;
  previewStream: MediaStream | null; cameraOn: boolean; speakerSelectionSupported: boolean;
  onTestMic(): Promise<void>; onTestSound(): Promise<void>; testMicState?: 'idle' | 'recording' | 'playing' }

// video/CallSettingsDrawer.tsx
interface CallSettingsDrawerProps { open: boolean; onClose(): void; initialTab?: 'audio-video' | 'effects' | 'captions';
  docked?: boolean; audioVideo: ReactNode; effects: ReactNode; captions: ReactNode; width?: number }

// video/CallDock.tsx
interface CallDockParticipant extends HangoutLayoutParticipant { userId: string; cameraOn: boolean;
  audioOn: boolean; screenSharing: boolean; presenting: boolean; connection: 'connected' | 'reconnecting' }
interface CallDockProps { title: string; participantCount: number; elapsedMs: number | null;
  phase: 'connecting' | 'active' | 'reconnecting' | 'ended' | 'error';
  documents: { id: string; title: string; presenting?: boolean }[]; participants: CallDockParticipant[];
  localParticipantId: string; activeSpeakerId?: string | null; followingUserId?: string | null;
  mic: DeviceToggleSelectProps; camera: DeviceToggleSelectProps;
  screenShare: { on: boolean; disabledReason?: string; onToggle(): void };
  onOpenPeople(): void; onOpenDocuments(): void; peopleOpen?: boolean; documentsOpen?: boolean;
  onOpenSettings(): void; onPopOut(): void; onLeave(): void; canEndForEveryone?: boolean; onEndForEveryone?(): void;
  onTileClick?(userId: string): void; endedSummary?: ReactNode; error?: { message: string; onRetry(): void };
  onDismiss?(): void; compact?: boolean /* < 980 px */ }

// video/IncomingCallPopover.tsx
interface IncomingCallPopoverProps { open: boolean; anchorRef: RefObject<HTMLElement>; compact?: boolean;
  caller: { name: string; avatarUrl?: string; color?: string }; title: string;
  documents: { id: string; title: string }[]; onOpenDocument(id: string): void;
  participants: { id: string; name: string; avatarUrl?: string }[]; participantCount: number;
  mic: DeviceToggleSelectProps; camera: DeviceToggleSelectProps; onOpenSettings(): void;
  busy?: boolean; onJoin(): void; onSwitch?(): void; onDecline(): void; onDismiss(): void; ringing?: boolean }

// video/CallPeopleList.tsx
interface CallPerson { userId: string; name: string; avatarUrl?: string; color?: string; isLocal: boolean;
  isHost: boolean; presence?: 'online' | 'away' | 'offline';
  state: 'in-call' | 'ringing' | 'missed' | 'declined' | 'left' | 'reconnecting';
  audioOn: boolean; cameraOn: boolean; screenSharing: boolean; presenting: boolean }
interface CallPeopleListProps { people: CallPerson[]; count: number; followingUserId?: string | null;
  canModerate: boolean; onInvite(): void; onFollow(userId: string | null): void; onMuteForMe(userId: string): void;
  onMute?(userId: string): void; onRemove?(userId: string): void; onMakeHost?(userId: string): void;
  onRingAgain?(userId: string): void }

// video/DocumentCallPanel.tsx  (§2.6; composes CallPeopleList + ReviewDocumentList)
interface DocumentCallPanelProps { title: string; participantCount: number; elapsedMs: number | null;
  people: CallPeopleListProps; documents: ReviewDocumentListProps & { count: number; onAdd(): void };
  presenting: { documentId: string; userId: string; name: string } | null; currentDocumentId: string;
  canPresent: boolean; presentDisabledReason?: string; onPresent(documentId: string | null): void;
  onCopyLink(): void; onManageAccess(): void; onPopOut(): void; onClose(): void; loading?: boolean;
  notice?: ReactNode }

// video/StartCallDrawer.tsx  (§2.1; composes the above)
interface StartCallDrawerProps { open: boolean; onClose(): void; title: string; onTitleChange(t: string): void;
  media: 'video' | 'audio'; onMediaChange(m: 'video' | 'audio'): void;
  documents: ReviewDocumentListProps & { onAdd(): void }; onManageAccess(): void;
  people: { picker: UserPickerProps; collaborators: CollaboratorCheckListProps };
  message: string; onMessageChange(m: string): void; ring: boolean; onRingChange(r: boolean): void;
  precheck: MediaPrecheckRowProps; selectedCount: number; onCopyLink(): void; onStart(): void;
  starting?: boolean; startDisabledReason?: string; error?: { message: string; onRetry(): void } }
```

`StartCallDrawer`, `CallDock`, `DocumentCallPanel`, `IncomingCallPopover` and `CallSettingsDrawer` are pure
(props in, callbacks out). The RM binding happens in lane D's page code or, where a wrapper earns its keep, in
`integrations/realtime-modules/WrappedDocumentCall*.tsx` (lane A may add `WrappedAudioVideoSettingsForm` bound to
`useMediaDevices`, mirroring `WrappedMediaEffectsTray`).

---

## 4. Data model and where state lives

### 4.1 Entities

```ts
// The durable call record — PA DynamoDB video-sessions row (VideoSessionRepository), extended.
interface DocumentCallSession {
  sessionId: string;            // == callId everywhere else; the LVS channel behind it
  lobbyName: string;            // the host document's id (unchanged convention: recording ACLs, call cards)
  kind: 'document-review';      // new; old rows have no kind
  documentId: string;           // host document
  title: string;                // "Auth architecture review"
  documentIds: string[];        // review list, host document first
  hostUserId: string;
  media: 'video' | 'audio';
  createdBy: string; createdAt: number; endedAt?: number;
  recordingDecision: { enabled: boolean; reason: string }; // existing
}

// Live, shared call meta — gateway Redis hash call:meta:<callId>, TTL 4 h (same as call:accepted)
interface DocumentCallMeta {
  callId: string; documentId: string; title: string; documentIds: string[]; hostUserId: string;
  media: 'video' | 'audio'; startedAt: number;
  presenting: { documentId: string; userId: string; since: number } | null;
  invites: Record<string /*userId*/, { at: number; state: 'ringing' | 'accepted' | 'declined' | 'missed' | 'notified' }>;
}

// Per-participant live state — existing RM call roster (Redis call:active:<id>:participants + participant-state
// broadcasts), read through the hook and merged with LVS members and Y awareness
interface DocumentCallParticipant {
  userId: string; clientId: string; displayName: string; avatarUrl?: string; color?: string;
  state: 'in-call' | 'left' | 'reconnecting' | 'ringing' | 'missed' | 'declined';
  audioOn: boolean; cameraOn: boolean; screenSharing: boolean;      // participant-state
  presenting: boolean;                                              // meta.presenting.userId === userId
  isHost: boolean;
  media?: SessionMember;                                            // LVS tracks, when joined
  location?: { documentId: string; sectionId: string | null; sectionTitle: string | null }; // awareness, same doc only
}

// Client-local
interface FollowState { userId: string; callId: string }              // sessionStorage `doc-call:follow:<callId>`
interface AudioVideoSettings { … as §3.3 … }                         // localStorage `call-device-preferences` (existing key, extended) when rememberDevices, else memory
interface EffectsState { … RM useMediaEffects … }                    // memory only
```

### 4.2 Placement

| State | Lives in | Written by | Read by | Notes |
|---|---|---|---|---|
| Call record (title, documents, host, media, recording decision) | **PA DDB** `video-sessions` | `POST /api/video/sessions` (create), `PATCH /api/video/sessions/:id` (documents/title, new) | `GET /sessions/document/:documentId`, `GET /sessions/:id`; the incoming popover for late context | Durable; survives every replica; the call-ended card and recordings hang off it as today |
| Live meta (presenting, invites, mirror of title/documents) | **Gateway Redis** `call:meta:<callId>` | the replica serving the acting client (`invite`, `set-documents`, `present`, invite sweep) | every replica on `meta` query / broadcast | No owner replica: HSET is last-writer-wins; the broadcast carries what was read back after the write |
| Roster + media flags | **Gateway Redis** `call:active:<id>` / `:participants` + each node's `activeCalls` map (existing) | `accepted`, `participant-state`, disconnect | `status` → `active-call`, broadcasts | Existing; write-through mirror |
| Invite ring per target | Redis `call:meta.invites` (new) + existing `call:invites:user:<uid>` (60 s TTL) | invite, accepted, declined, sweep leader | caller's dock/panel (`Ringing…`, `Didn't answer`) | The existing sweep forgets a whole call when `inviteExpiresAt` passes (`CallService.ts:246-267`); lane B changes expiry to per-target and never forgets an accepted call |
| Media (tracks) | **LVS SFU** | browsers via WHIP/WHEP | browsers | Independent of gateway replicas; a gateway outage does not drop audio/video |
| Y.Doc meta `activeCallSessionId` | CRDT doc (existing) | the caller on start, cleared on end | list rows, header `Join · N` | Kept for compatibility with `useVideoCall`; PA's `GET /sessions/document/:id` is the truth when they disagree |
| Awareness `currentSectionId`, caret | Y awareness on `doc:<id>` (existing) | every editor | followers | Only for people in the same document; a follower in another document navigates first |
| Follow target | client (sessionStorage per tab) | the follower | the follower | Never shared. Nobody can make you follow |
| Devices, noise suppression, quality, mirror, volume, captions on | client (`localStorage` when "Use these devices next time", else memory) | settings drawer | media acquisition | Per browser by design (`useDevicePreferences.ts:3-6`) |
| Effects | client (memory; applied to the published track) | effects tab | nobody else | Peers see only the resulting frames |
| Mic/camera on-off, screen share | Redis roster via `participant-state` | the participant | everyone | Existing broadcast |
| Call log (missed/declined/ended) | **PA DDB** call log | `POST /api/calls/log/events` from the client reporter (existing `useCallLogReporter`) | Calls page | Unchanged |
| Offline invitee notice | **Gateway Redis** `notif:list:<uid>` (30 d) via `NotificationService` | the inviting replica when a target has no connected client | `notification:new` on their next connect, and the Notification center | Reuses `getClientsByUserId` (`websocket:user:<u>:clients`) to decide online vs offline |

### 4.3 Two or more gateway replicas

- **No call owner.** As today, each replica serves the actions of its own sockets, writes through to Redis, and
  delivers to other replicas' clients over `websocket:direct:<nodeId>` (`message-router.ts:1714`). The new meta is
  a Redis hash, so every replica reads the same value; the only race is two people pressing *Present* within one
  RTT, and last-writer-wins with the read-back broadcast means both clients converge on one presenter.
- **Ringing across replicas.** `invite` targets go through `getClientsByUserId` → `sendToClient` (relayed when
  the tab is on a peer), so Alice on replica B is rung by Connor on replica A with no extra work. Targets with zero
  clients get a `NotificationService` entry instead (state `notified`, "Offline people can use the invite link").
- **Ring timeout.** 60 s per target (`call:meta.invites[uid].at`), swept every 15 s on the `__leader:call-sweep`
  holder (existing sentinel). On expiry the sweep sets `missed`, sends `{type:'call', action:'invite-expired',
  data:{callId, userId}}` to the caller's clients, and leaves the call alone. The callee's popover closes itself at
  60 s (`useIncomingCalls ttlMs`) and reports a missed call to the log. Leader loss delays a sweep by at most one
  sentinel TTL; nothing is lost because the timestamps are in Redis.
- **Replica loss.** Sockets on the dead replica drop; media keeps flowing (SFU). Each client reconnects (session
  reconnect tokens in Redis, `session-service.ts`) to a surviving replica, re-sends `status` (→ `active-call`),
  `meta` (→ `call-meta`) and `participant-state {status:'in-call'}`, and rejoins the `doc:<id>` presence and CRDT
  channels as the editor already does. Peers see the person as `reconnecting` for up to the 30 s rejoin grace
  (`rejoinGraceMs`) and then `left`. The dead replica's `activeCalls` map is gone, which is fine: Redis holds it.
  Stale roster entries (a client that never comes back) are pruned by the sweep leader when
  `websocket:client:<c>:node` points at a node with no `websocket:node:<id>:heartbeat` (90 s expiry,
  `node-manager.ts:594`), which is also when a synthetic `user-status: left` is broadcast.
- **Document editing is single-owner** (`room-ownership-service.ts:370-381` throws when the fleet size is not 1).
  Calls do not touch that path: presenting and following read awareness, they never write the Y.Doc. The
  `activeCallSessionId` meta write stays on the caller's own editor session, exactly as `useVideoCall` does now.
- **Captions** are relayed by every replica from Redis `captions:*`; a client subscribed on one replica receives
  each line once because `sendToChannel` delivers to local subscribers of that node (lane C verifies this with two
  replicas before shipping the Captions tab; if lines double, gate the relay on the sweep leader).

---

## 5. Contracts

### 5.1 WebSocket frames (RM `call` service; convention unchanged)

Client → server `{ service:'call', action, …payload }`. Server → client `{ type:'call', action, data, timestamp }`.

| Action | Direction | Payload | Notes |
|---|---|---|---|
| `invite` | C→S, fan-out S→C to targets | `{ callId, lobbyName: documentId, targetUserIds, callerId, callerName, kind:'document-review', documentId, title, documentIds, message?, media, participantCount }` | Existing action; the extra keys are new and ride through `CallInvite`'s index signature. `IncomingCallPopover` is chosen by `kind`. Mid-call invites (J6) send the same shape |
| `accepted` / `declined` / `cancelled` / `ended` | existing | `declined` gains `reason?: 'not-now' \| 'busy' \| 'dnd'` | `ended` from the host with `{ forEveryone: true }` ends the call for all; otherwise ending is per person (`user-status: left`) |
| `participant-state` | existing | `{ callId, cameraOn, audioOn, screenSharing, status }` | unchanged |
| `status` → `active-call` | existing | unchanged | used on reconnect and for the `Join · N` header state |
| **`meta`** (new) | C→S | `{ callId }` | replies with `call-meta` to the asker |
| **`set-documents`** (new) | C→S, broadcast S→C | `{ callId, documentIds }` | any participant; writes Redis, broadcasts `call-meta`; the client PATCHes PA first |
| **`present`** (new) | C→S, broadcast S→C | `{ callId, documentId \| null }` | `null` stops presenting; only the current presenter or the host may replace a presenter |
| **`set-title`** (new) | C→S, broadcast | `{ callId, title }` | host only |
| **`call-meta`** (new) | S→C | `DocumentCallMeta` | after `meta`, and after every change |
| **`invite-expired`** (new) | S→C to the caller | `{ callId, userId }` | from the sweep leader |
| `user-status` | existing | `{ callId, userId, status:'in-call' \| 'left' \| 'reconnecting' }` | `reconnecting` is new: emitted by the disconnect path during the rejoin grace instead of nothing |

`ALLOWED_CALL_ACTIONS` (`types.ts:434`) gains `meta`, `set-documents`, `present`, `set-title`. The event catalog
(`@connorhoehn/event-catalog`) has no call frames today; lane B declares the new ones there too so the
`cdp-ws-events` skill can verify them.

### 5.2 HTTP

| Route | Owner | Change |
|---|---|---|
| `POST /api/video/sessions` | PA | body accepts `{ kind:'document-review', title, documentIds, media, findOrCreate, lobbyName: documentId, documentId }`; stores them; `lobbyAccess` unchanged (host document) |
| `PATCH /api/video/sessions/:sessionId` | PA (new) | `{ title?, documentIds? }`; caller must be a participant (the session's join list) |
| `GET /api/video/sessions/document/:documentId` | PA | response rows include `kind, title, documentIds, hostUserId, participantCount` (from the SFU room), and rows for documents that appear in `documentIds` of another call (so the "Migration brief" page also shows `Join · 3`) |
| `GET /api/video/sessions/:sessionId` | PA | includes the same fields |
| `/sessions/:id/join`, `/end`, `/refresh-token` | PA | unchanged |
| `GET /api/calls/active` | gateway | unchanged (resume after refresh) |
| `POST /api/notify` | gateway | unchanged; used server-side for offline invitees |
| `POST /api/calls/log/events` | PA | unchanged; new event kinds `document-call-missed`, `document-call-declined` |

Invite link: `/documents/<documentId>?call=<callId>` (the host document; the app resolves the call and joins).

### 5.3 RM hooks (lane B, `src/client/video/`)

```ts
// Device enumeration + permission (no equivalent exists in RM today)
function useMediaDevices(opts?: { requestOnMount?: boolean }): {
  microphones: DeviceOption[]; cameras: DeviceOption[]; speakers: DeviceOption[];
  permission: { microphone: MediaPermission; camera: MediaPermission };
  speakerSelectionSupported: boolean; refresh(): Promise<void>; requestPermission(kinds: ('audio'|'video')[]): Promise<void>;
};

// Local media settings applied to acquisition (wraps getUserMedia constraints + setSinkId + gain)
function useAudioVideoSettings(opts: { storageKey?: string }): {
  settings: AudioVideoSettings; update(patch: Partial<AudioVideoSettings>): void;
  constraints(video: boolean): MediaStreamConstraints; previewStream: MediaStream | null;
  micLevel: number; testMic(): Promise<void>; testSound(): Promise<void>; testMicState: 'idle'|'recording'|'playing';
};

// The call itself: signalling (call service) + record (PA) + media (LVS) + awareness (follow)
function useDocumentCall(opts: {
  documentId: string;                      // the document this page shows
  gateway: { sendMessage; onMessage; connectionState };   // from useGateway()
  platformApi: { baseUrl: string; getAuthHeaders(): Promise<Record<string,string>> };
  identity: { userId: string; displayName: string; avatarUrl?: string };
  awareness?: { participants: AwarenessParticipant[] };   // the page's Y awareness for follow
  settings: AudioVideoSettings;
}): {
  call: (DocumentCallSession & DocumentCallMeta) | null;   // the call this document is part of, joined or not
  phase: 'idle' | 'starting' | 'connecting' | 'active' | 'reconnecting' | 'ended' | 'error';
  joined: boolean; isHost: boolean; elapsedMs: number | null; error: { message: string; retry(): void } | null;
  participants: DocumentCallParticipant[]; activeSpeakerId: string | null;
  self: { audioOn: boolean; cameraOn: boolean; screenSharing: boolean };
  start(input: { title: string; media: 'video'|'audio'; documentIds: string[]; targetUserIds: string[];
    message?: string; ring: boolean; micOn: boolean; cameraOn: boolean }): Promise<void>;
  join(callId: string, media: { micOn: boolean; cameraOn: boolean }): Promise<void>;
  leave(): Promise<void>; endForEveryone(): Promise<void>;
  invite(userIds: string[], message?: string): void; ringAgain(userId: string): void;
  setDocuments(documentIds: string[]): Promise<void>; setTitle(title: string): Promise<void>;
  present(documentId: string | null): void;
  following: { userId: string; location: DocumentCallParticipant['location'] | null } | null;
  follow(userId: string | null): void;
  toggleMic(); toggleCamera(); startScreenShare(); stopScreenShare();
  lvs: { stageToken: string | null; participantId: string | null; sessionId: string | null }; // for LVSHangoutSessionProvider
  inviteLink: string;
};

// Incoming document invites (a filter over the existing useIncomingCalls queue; same TTL and FIFO semantics)
function useIncomingDocumentCalls(opts: { gateway; localUserId: string | null; onMissed?(invite): void }): {
  current: (IncomingCall & { kind: 'document-review'; documentId; title; documentIds; message?; participantCount; media }) | null;
  accept(media: { micOn: boolean; cameraOn: boolean }): void; decline(reason: 'not-now' | 'busy'): void; dismiss(): void;
  queueLength: number;
};
```

`useDocumentCall` composes the existing `useVideoCall` responsibilities (PA session create/join/end, `activeCallSessionId`
meta) and the existing `HangoutDomainProvider` responsibilities for a **document** call (invite send, roster
tracking), so the page uses one hook. It must register the call with `useActiveSession()` so the global
`ActiveCallDiscoveryController`, `ResumeCallController` and `CallPresenceIndicator` keep working and only one call
exists per browser.

---

## 6. Copy reference (for the acceptance checks)

Start drawer: "Start a call", "Video", "Audio", "Review documents", "+ Add", "Existing document access applies.",
"Manage", "People", "Find people, teams or channels", "Document collaborators", "Online", "Offline", "Away",
"Offline people can use the invite link.", "Message (optional)", "Ring online participants", "Mic on", "Camera on",
"Settings", "2 people selected", "Copy invite link", "Start call".
Dock: "4 people · 09:41", "Share", "People", "Documents", "Leave", "You", "Following Alice · Session flow",
"Stop following", "Call · 4", "In call".
Settings: "Call settings", "Audio & video", "Effects", "Captions", "Microphone", "Input level", "Test mic",
"Noise reduction", "Speakers", "Test sound", "Camera", "Your preview", "Mirror my preview", "Quality", "Auto",
"Advanced", "Use these devices next time", "Devices update immediately", "Done", "Preview · Only you",
"Changes appear in the call after Apply.", "Filter", "Reset", "None", "B&W", "Warm", "Cool", "Sepia", "More...",
"Background", "Blur", "Dusk", "Ocean", "Forest", "+ Custom", "Face effects", "Sunglasses", "Dog ears", "More",
"2 changes", "Cancel", "Apply".
Incoming: "Incoming call", "invited you to a review", "invited you", "+1 document", "+1", "3 people in the call",
"3 in call", "Mic on", "Camera off", "Not now", "Join call".
Panel: "Call", "People", "Invite...", "(you)", "Host", "Presenting", "Camera off", "Review documents", "+ Add",
"Presenting · Alice", "Up next", "Present this document", "Copy call link", "Document access stays unchanged.",
"Manage access".
