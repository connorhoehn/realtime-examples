# In-document calls — implementation plan (2026-09-24)

Companion to `SPEC.md` (same directory), which holds the element inventory, primitive names, data placement and
wire contracts. This file says who builds what, in which repo and worktree, in what order, and how each lane proves
it matches the mockups. Same abbreviations as the spec: **UI** = ui-components, **RM** = realtime-modules,
**PA** = platform-api, **RE** = this repo, **EC** = event-catalog.

Ground rules for every lane:

- **Every file has exactly one owner** (listed per lane). If you need a file another lane owns, ask that lane for
  the change or add a new file.
- **The library repos are shared with another live session.** UI and RM work happens in a **git worktree of that
  repo on a feature branch**, never in the checkout's `main`:
  `git -C /Users/dev/Projects/ui-components worktree add ../ui-components-document-calls -b document-calls origin/main`
  and the same for `realtime-modules`. Pull `origin/main` first — both checkouts are behind their pins
  (UI 2.390.0 vs pinned 2.390.5 `fedd36aa`; RM 0.95.4 vs pinned 0.95.11 `9f034158`). When the lane is done:
  rebase on `main`, `npm run build`, commit `dist/`, bump the version, merge to `main`, push, and remove the
  worktree. UI has a live `fix/call-dock-grip` worktree (`.claude/worktrees/call-dock-fix`) on `CallWidget` /
  `EmbeddedCallPanel` / `VideoDockSlot` — do not touch those files.
- **Pinning a library into RE is four steps** (from `CLAUDE.md`), and skipping one leaves the app silently on old
  code: (1) commit `dist/` with the source (the `prepare` script does not rebuild for consumers); (2) re-pin in
  `frontend/package.json` (and root `package.json` for RM on the gateway) to the **full SHA**, then
  `grep` the pin after `npm install` because install rewrites it to whatever its git cache resolved;
  (3) verify bytes: `shasum node_modules/@connorhoehn/ui-components/dist/video.js` equals the same file in the
  worktree; (4) restart the dev server: `tilt trigger frontend-dev` and confirm `updateStatus: ok` (a
  `pending` resource has restarted nothing). Check what is really served with
  `curl -s "http://localhost:15174/@fs$(pwd)/node_modules/@connorhoehn/ui-components/dist/video.js" | grep -c '<a property name>'`.
- **Typecheck with `npm run typecheck` (`tsc -b`)**, never `tsc --noEmit` (it checks nothing in this repo).
- **No hand-rolled UI in RE.** If a lane-D page needs a pixel that UI does not have, it files the primitive with
  lane A and waits. No `style={{…}}`.
- **Test IDs are a contract** (§7) so lane E can write drivers before lanes A and D land.

---

## 1. Lanes at a glance

| Lane | Repo / worktree | Depends on | Delivers |
|---|---|---|---|
| **A** UI primitives | UI worktree `document-calls` | — | the 13 new components + 4 additive edits in SPEC §3, published SHA |
| **B** RM protocol + hooks | RM worktree `document-calls` | — (types fixed by SPEC §4–5) | call-service actions, meta store, per-target ring expiry, 4 client hooks, published SHA |
| **C** Gateway + PA | RE `src/` (this worktree) + PA worktree `document-calls` | B (gateway pin) | meta store wiring, offline-invitee notification, dead-node roster sweep, PA session fields + PATCH, two-replica check |
| **D** App wiring | RE `frontend/` (this worktree) | A and B published and pinned; C live under Tilt | the six surfaces in the document editor, invite link, header/toolbar states |
| **E** Verification | RE `scripts/dev/document-calls/`, `scripts/seed-document-calls-scenario.mjs`, `e2e/tests/calls/document-call*.spec.ts`, `e2e/page-objects/DocumentCall.ts` | D for green runs; drivers can be written from §7 from day one | seed, mockup-compare action modules, two-browser Playwright specs, findings section in this file |

Order: A, B and E start at once. C starts when B's types are on a branch it can pin (a branch SHA is fine for
the gateway's root `package.json` while B is unmerged; re-pin to the merged SHA before commit). D starts its
non-visual plumbing (hook wiring, aside registration, toolbar state) against B's branch SHA and finishes the
surfaces once A is published. E runs the drivers as soon as D has each surface, and writes the findings section.

---

## 2. Lane A — UI primitives

**Worktree:** `/Users/dev/Projects/ui-components-document-calls`, branch `document-calls`.

**Build (SPEC §3.3), in this order so the composites can consume the leaves:**

1. Leaves: `shared/EditableHeading.tsx`; `video/DeviceToggleSelect.tsx`; `video/AudioLevelMeter.tsx`;
   `video/VolumeSlider.tsx`; `video/MediaPrecheckRow.tsx`; `video/ReviewDocumentList.tsx`;
   `video/CollaboratorCheckList.tsx`; `video/CallPeopleList.tsx`.
2. Additive edits: `doc-editor/FollowModeBar.tsx` + `shared/FollowBanner.tsx` (`location`);
   `video/CallTileRow.tsx` (`highlightedId`, `overflow`); `video/MediaEffectsTray.tsx` (`layout='grid'`,
   `columns`, `onSelectCustomBackground`).
3. Composites: `video/AudioVideoSettingsForm.tsx`; `video/CallSettingsDrawer.tsx`; `video/StartCallDrawer.tsx`;
   `video/CallDock.tsx`; `video/IncomingCallPopover.tsx`; `video/DocumentCallPanel.tsx`.
4. Adapter (types only until B publishes; then bind): `integrations/realtime-modules/WrappedAudioVideoSettingsForm.tsx`.
5. Exports in `components/video/index.ts`, `components/shared/index.ts`, `integrations/realtime-modules/index.ts`;
   stories under each component's existing story location; tests beside the components.

**Owned files:** the files above, their `*.stories.tsx` and `*.test.tsx`, the three `index.ts` files, `CHANGELOG.md`,
`package.json` (version bump), `dist/`.

**Must match (pixel targets; the lane compares its stories against these crops before publishing):**
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/01-start-call-panel.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/02-in-call-dock.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/03b-settings-audio-video-v2.png` (03 only for deltas, SPEC §2.3)
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/04-settings-effects.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/05-incoming-call.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/05b-incoming-call-compact.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/06-call-side-panel.png`

**Verification:**
- Storybook stories for every component in every SPEC §2 state (empty, loading, active, muted, camera off,
  presenting, following, ringing, declined, missed, denied, reconnecting), light and dark, at 400 px (drawers and
  panel), 1240 px (dock) and 407 / 375 px (popover). Screenshot the stories with the library's own Playwright and
  put the crops beside the mockup crops; look at them.
- Unit tests: `DeviceToggleSelect` toggles without opening the menu and the menu lists devices; `CallTileRow`
  draws `highlightedId` and collapses to `+N`; `AudioVideoSettingsForm` hides Speakers when
  `speakerSelectionSupported=false` and swaps the mic select for the denied alert; `IncomingCallPopover` renders
  the compact copy ("invited you", "+1", "3 in call") and calls `onDecline` from the `×`; `CallPeopleList`
  sub-status precedence and host-only menu items; `ReviewDocumentList` hides `×` on non-removable rows;
  `StartCallDrawer` disables `Start call` with a reason and shows "N people selected" for 0/1/2.
- The full UI suite passes; `npm run build`; `dist/` committed; version bumped; light/dark stories at 1640 px.
- The real acceptance is lane E's mockup-compare runs (§6); lane A stays on call for deltas found there.

---

## 3. Lane B — RM protocol, service and hooks

**Worktree:** `/Users/dev/Projects/realtime-modules-document-calls`, branch `document-calls`.

**Build (SPEC §4–5):**

- `src/call/types.ts`: `DocumentCallInvite`, `DocumentCallMeta`, `DocumentCallMetaStore` interface
  (`get/set/patch/delete`, `setPresenting` with read-back, `markInvite`), new actions in `CallAction` and
  `ALLOWED_CALL_ACTIONS` (`meta`, `set-documents`, `present`, `set-title`), server-only `call-meta`,
  `invite-expired`, and `'reconnecting'` in the `user-status` vocabulary. `CallServiceOptions.metaStore?`,
  `CallServiceOptions.onOfflineInvite?(target, invite)`, `CallServiceOptions.isClientAlive?(clientId)`.
- `src/call/CallStateStore.ts`: `InMemoryDocumentCallMetaStore` and `RedisDocumentCallMetaStore`
  (`call:meta:<callId>` hash, TTL 4 h, `invites` as a JSON field, `presenting` set with `HSET` then `HGET` read-back).
- `src/call/CallService.ts`: handle the four actions (authorization: participant for `meta`/`set-documents`,
  presenter-or-host for `present`, host for `set-title`); write meta on the first `invite` of a
  `kind:'document-review'` call; **per-target ring expiry** — record `invites[uid].at`, and in the sweep expire
  only targets, emit `invite-expired` to the caller's clients, and never `forgetCall` a call that has an accepted
  participant (today's sweep at `CallService.ts:246-267` forgets the whole call); emit `user-status: reconnecting`
  when the disconnect path enters the rejoin grace; call `onOfflineInvite` for targets with no clients; a
  `pruneDeadClients()` step in the sweep that uses `isClientAlive`.
- `src/client/video/useMediaDevices.ts`, `useAudioVideoSettings.ts`, `useDocumentCall.ts`,
  `useIncomingDocumentCalls.ts` (SPEC §5.3), exported from `src/client/video/index.ts`. `useDocumentCall` builds on
  the existing `useLVSHangoutShared` for media and the `call` service for signalling; it does not add a transport.
- Tests: `src/call/__tests__/document-call-*.test.ts` (actions, authorization, per-target expiry with a fake
  clock, `handleCrossNodeDeparted` with meta present, two-service Redis-mirror test using the existing in-memory
  Redis double), and hook tests with a fake gateway (`start` → invite payload shape; reconnect → `status` + `meta`
  + `participant-state` re-sent; `follow` persisted per tab; `present` from a follower navigates).
- EC declarations for the new frames in the sibling `event-catalog` checkout if it is present at
  `/Users/dev/Projects/event-catalog` (same worktree rule); otherwise note the gap in the findings.

**Owned files:** the files above, `src/call/manifest.ts` (if actions are listed there), `README.md` history note,
`CHANGELOG.md`, `package.json` version, `dist/`.

**Must match:** none directly (no pixels); the hook contract in SPEC §5.3 is the acceptance surface, and lane E's
two-browser spec (§6) is the end-to-end proof.

**Verification:** the full RM suite passes; a two-node test proves an invite from node A rings a client on node B
and `invite-expired` reaches the caller on A after the sweep on B (leader); `npm run build`; `dist/` committed;
version bumped; SHA handed to C and D.

---

## 4. Lane C — Gateway wiring and PA

**Where:** RE `src/` in this worktree (branch `document-calls`), plus a PA worktree
`/Users/dev/Projects/platform-api-document-calls` on branch `document-calls`.

**Build:**

- Gateway `src/server.ts` (call section, `:1578-1849` and the sweep-leader block near `:4783`): pass a
  `RedisDocumentCallMetaStore` on `this.redisPublisher`; `onOfflineInvite` → `NotificationService` entry
  `{ kind:'document-call-invite', title, link:'/documents/<id>?call=<callId>' }`; `isClientAlive` from
  `websocket:client:<c>:node` + `websocket:node:<id>:heartbeat`. Keep `withSpan` wrapping in
  `src/realtime-fanout/call/CallService.ts`; re-export the new types from `src/realtime-fanout/call/types.ts`.
- `src/caption-relay.ts`: verify with two replicas that one subscriber gets each line once; if not, gate the
  relay on `this._sweeperLeaders.captions` (new sentinel `__leader:caption-relay`).
- Root `package.json`: pin RM to B's SHA.
- PA `src/routes/videoSessions.ts`: accept and store `kind, title, documentIds, media` on `POST /sessions`;
  `PATCH /sessions/:sessionId` (participant-only); return the new fields plus `participantCount` on
  `GET /sessions/:id` and `GET /sessions/document/:documentId`, the latter also matching `documentIds` membership
  (a GSI or a filtered scan behind the existing repository method — add a `documentIds` set attribute and query by
  the host document, then filter; do not add a GSI to a populated local table without restarting the container,
  memory: ddb-local-gsi-trap). `src/repositories/VideoSessionRepository.ts` / `VideoSessionStore.ts` for the
  fields. Tests beside them.
- `scripts/dev/document-calls-two-replica-check.mjs` (pattern: `scripts/dev/folders-two-replica-check.mjs`): two raw
  gateway sockets on different replicas (`tilt args --port=11350 -- --gateway-replicas=2 --pipeline-relay=off`;
  restore with `tilt args --port=11350 --clear` and note the flip in the NFR doc), invite across them, `present`
  from one and assert `call-meta` on both, expire an invite and assert `invite-expired`, kill one socket and
  assert `user-status: reconnecting` then `left`.

**Owned files:** `src/server.ts` (call section only), `src/realtime-fanout/call/**`, `src/caption-relay.ts`,
`src/call/recording-decision.ts` (no change expected), root `package.json` + lockfile, the two-replica script, PA
files above, `docs/design/nfr/active-now-and-decks.md` (one new subsection "Document calls" with the measured
two-replica behaviour and the replica-flip note).

**Must match:** no pixels. Contracts in SPEC §4.3 and §5.1–5.2.

**Verification:** gateway unit tests for the wiring (offline invite → notification write; dead-node prune);
PA route tests; the two-replica script passes against Tilt with 2 gateway replicas; `GET /api/calls/active` still
returns the document call after a page refresh (resume path untouched).

---

## 5. Lane D — App wiring in the document editor

**Where:** RE `frontend/` in this worktree. Starts after A and B are published; until then, only the plumbing that
compiles against B's branch SHA.

**Build (SPEC §2):**

- New dir `frontend/src/components/doc-editor/call/`:
  - `DocumentCallController.tsx` — one `useDocumentCall` per document page, registered with `useActiveSession()`
    so the global discovery/resume/indicator paths see it; exposes a context for the pieces below.
  - `StartCallAside.tsx` — `StartCallDrawer` bound to `usePeopleDirectory` (online/away/offline), the live
    `participants` (collaborators), `DocumentShareDialog` for Manage, the document picker for `+ Add`, and
    `useAudioVideoSettings` for the pre-check.
  - `CallDockBinding.tsx` — `CallDock` inside `LVSHangoutSessionProvider`, fed by the controller; mounted in
    `EditorShell` `footer` **above** `DocumentComposerDock` (the composer keeps the bottom edge).
  - `CallSettingsAside.tsx` — `CallSettingsDrawer` with `WrappedAudioVideoSettingsForm`, the effects pair
    (`WrappedMediaEffectsPreviewPanel` + `WrappedMediaEffectsTray layout='grid'`) and the captions toggle.
  - `DocumentCallAside.tsx` — `DocumentCallPanel` bound to the controller; `Invite...` opens
    `InviteToCallDialog` with the document context.
  - `documentCallModel.ts` — pure mapping from hook state to the primitives' props (unit-tested).
- `components/call/IncomingDocumentCallPopover.tsx` — `IncomingCallPopover` on `useIncomingDocumentCalls`,
  anchored to the toolbar `Call` button's `anchorRef`; `IncomingCallToast.tsx` skips `kind:'document-review'`.
- Edits: `DocumentEditorPage.tsx` (footer composition, `headActions` Call / `Call · N` / `Join · N` button with
  `data-testid="page-call-button"`, `FollowModeBar location`, aside hosts for start/settings/call panels, remove the
  `VideoCallPanel` mount at `:3232` once the dock is in); `explorer/documentAside.ts` + `explorer/workbenchEntries.tsx`
  (register the `call` host/panel); `components/call/CallToolbarControls.tsx` (`Start call` / `In call` labels,
  expose the anchor); `providers/HangoutDomainProvider.tsx` (accept a document call in `activeSession` without
  opening `HangoutOverlay`; pop-out hands over to the overlay); `hooks/useDevicePreferences.ts` (delegate to
  `useAudioVideoSettings`, same storage key); `app/App.tsx` (`?call=<id>` on `/documents/:id` → join flow);
  `hooks/useDocuments.ts` (`DocumentInfo.call?: { callId; title; participantCount }` from PA for the list
  indicator); `components/doc-editor/DocumentListPage.tsx` (`CallPresenceIndicator` on rows with a call);
  `frontend/package.json` + lockfile (pins).
- `VideoCallPanel.tsx` and `hooks/useVideoCall.ts` are retired at the end of the lane (delete once the e2e specs
  are green; `document-join-existing-room-call.spec.ts` in `frontend/e2e` must be updated to the new IDs — D owns
  that spec).

**Owned files:** everything under `frontend/src/components/doc-editor/call/`, the edits listed above,
`frontend/src/components/call/IncomingDocumentCallPopover.tsx`, `frontend/e2e/document-join-existing-room-call.spec.ts`,
`frontend/package.json`, `frontend/package-lock.json`.

**Must match (all seven, via lane E's drivers):**
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/01-start-call-panel.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/02-in-call-dock.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/03b-settings-audio-video-v2.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/04-settings-effects.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/05-incoming-call.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/05b-incoming-call-compact.png`
- `/Users/dev/Projects/realtime-examples-document-calls/docs/design/document-calls/mockups/06-call-side-panel.png`

**Verification:** `npm run typecheck`, `npm test` (model tests + existing doc-editor tests unchanged); every
mockup-compare run in §6 read by eye; the two-browser specs green; no `style={{` under `doc-editor/call/`
(`grep -rn "style={{" frontend/src/components/doc-editor/call` returns nothing); `useDocumentCall` is the only
call hook used by the page (`grep useVideoCall frontend/src/components/doc-editor` returns nothing at the end).

---

## 6. Lane E — Verification harness

**Where:** RE, this worktree. Written from §7 and SPEC §2 before D lands; run continuously once it does.

**Build:**

- `scripts/seed-document-calls-scenario.mjs`: folder **Auth migration** with pages **Auth architecture** (title,
  subtitle "How the gateway verifies tokens, where sessions end, and what the migration changes.", sections
  "Session flow" and "Migration checklist" with the three checklist items) and **Migration brief**, owner
  `dev-connor`, shared with `dev-alice`, `dev-frank`, `dev-bob`, `dev-carol` (all in `DEV_NAMES`,
  `frontend/src/hooks/useAuth.ts:92`); idempotent; prints the document ids. Pattern:
  `scripts/seed-active-now-scenario.mjs` + `scripts/seed-documents-folders.mjs`.
- `scripts/dev/document-calls/actions/*.mjs`, one per mockup, `export default async (page) => {…}`; each may open
  extra browser contexts through `page.context().browser().newContext({ permissions:['camera','microphone'] })`
  with `installFakeCamera` from `e2e/fixtures/fakeCamera.ts` (import by relative path; the frontend Playwright is
  the one `mockup-compare.mjs` loads) so Alice, Frank and Bob really join:
  - `01-start-call.mjs` — as connor: click `page-call-button`, set title, add Migration brief, tick Alice and
    Frank, type the message.
  - `02-in-call-dock.mjs` — connor starts with Alice+Frank+Bob rung; three contexts accept; Bob turns his camera
    off and mutes; connor follows Alice; Alice's caret sits in "Session flow".
  - `03b-settings-audio-video.mjs` — from 02, click `call-dock-settings`.
  - `04-settings-effects.mjs` — from 03b, `call-settings-tab-effects`, select Warm and Blur (2 changes, not applied).
  - `05-incoming-call.mjs` — as alice at 1672 × 941; connor's context starts the call ringing Alice and Frank
    (Frank accepts so the count reads 3).
  - `05b-incoming-call-compact.mjs` — same at 1280 × 720 (compact).
  - `06-call-side-panel.mjs` — from 02, Alice presents Auth architecture; click `call-dock-people`.
- `e2e/page-objects/DocumentCall.ts` (drivers over §7 IDs) and specs in `e2e/tests/calls/`:
  - `document-call.spec.ts` — start / ring / join / tiles with frames / mute / camera off / present / follow /
    leave / end.
  - `document-call-settings.spec.ts` — device select, noise toggle re-acquires the track, effects reach the wire
    (reuse `channelSpread` from `media-effects.spec.ts`), "Use these devices next time" persistence.
  - `document-call-incoming.spec.ts` — popover copy, Not now → caller sees `Declined`, expiry → `Didn't answer`
    and a call-log event, busy variant, offline invitee gets a notification.
  - `document-call-resume.spec.ts` — refresh mid-call resumes the dock; a second gateway replica (when Tilt runs
    two) delivers the ring.
  Each spec runs its assertions under both themes (`localStorage wsg-theme` + `data-theme`) and both viewports
  (`page.setViewportSize`), using the root config's fake-media flags
  (`--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, `e2e/playwright.config.ts:60-75`).

**Owned files:** the seed script, `scripts/dev/document-calls/**`, `e2e/page-objects/DocumentCall.ts`,
`e2e/page-objects/index.ts` (export line), `e2e/tests/calls/document-call*.spec.ts`, the "Findings" section at the
end of this file, and `docs/design/document-calls/compare/` (the output directory; commit the final compare
images only).

**Must match and how to run** (light and dark, both viewports, for every mockup; `--ready` defaults to the
explorer's folders, which is present on document pages):

```sh
cd /Users/dev/Projects/realtime-examples-document-calls
node scripts/seed-document-calls-scenario.mjs            # prints AUTH_DOC_ID
for theme in light dark; do for vp in 1672x941 1280x720; do
  node scripts/dev/mockup-compare.mjs --mockup docs/design/document-calls/mockups/01-start-call-panel.png \
    --url "/documents/$AUTH_DOC_ID?as=connor" --actions scripts/dev/document-calls/actions/01-start-call.mjs \
    --theme $theme --viewport $vp --name 01-start-call --out docs/design/document-calls/compare
  node scripts/dev/mockup-compare.mjs --mockup docs/design/document-calls/mockups/02-in-call-dock.png \
    --url "/documents/$AUTH_DOC_ID?as=connor" --actions scripts/dev/document-calls/actions/02-in-call-dock.mjs \
    --theme $theme --viewport $vp --name 02-in-call-dock --out docs/design/document-calls/compare
  node scripts/dev/mockup-compare.mjs --mockup docs/design/document-calls/mockups/03b-settings-audio-video-v2.png \
    --url "/documents/$AUTH_DOC_ID?as=connor" --actions scripts/dev/document-calls/actions/03b-settings-audio-video.mjs \
    --theme $theme --viewport $vp --name 03b-settings --out docs/design/document-calls/compare
  node scripts/dev/mockup-compare.mjs --mockup docs/design/document-calls/mockups/04-settings-effects.png \
    --url "/documents/$AUTH_DOC_ID?as=connor" --actions scripts/dev/document-calls/actions/04-settings-effects.mjs \
    --theme $theme --viewport $vp --name 04-effects --out docs/design/document-calls/compare
  node scripts/dev/mockup-compare.mjs --mockup docs/design/document-calls/mockups/05-incoming-call.png \
    --url "/documents/$AUTH_DOC_ID?as=alice" --actions scripts/dev/document-calls/actions/05-incoming-call.mjs \
    --theme $theme --viewport $vp --name 05-incoming --out docs/design/document-calls/compare
  node scripts/dev/mockup-compare.mjs --mockup docs/design/document-calls/mockups/05b-incoming-call-compact.png \
    --url "/documents/$AUTH_DOC_ID?as=alice" --actions scripts/dev/document-calls/actions/05b-incoming-call-compact.mjs \
    --theme $theme --viewport $vp --name 05b-incoming-compact --out docs/design/document-calls/compare
  node scripts/dev/mockup-compare.mjs --mockup docs/design/document-calls/mockups/06-call-side-panel.png \
    --url "/documents/$AUTH_DOC_ID?as=connor" --actions scripts/dev/document-calls/actions/06-call-side-panel.mjs \
    --theme $theme --viewport $vp --name 06-side-panel --out docs/design/document-calls/compare
done; done
cd e2e && npx playwright test tests/calls/document-call
```

Read every `*-compare.png` and `*-overlay.png` yourself (memory: visual-audit rule — never trust prose). The
1280 × 720 runs are compared for layout and copy, not pixel position (the mockups are 1672-wide).

**Acceptance checks (per surface; all must hold in light and dark, at both viewports):**

- **01** drawer 400 px (360 at 1280) docked right, non-modal (the editor still accepts typing); copy exactly as
  SPEC §6; Alice and Frank checked and chipped, Bob and Carol unchecked; "2 people selected"; `Start call`
  enabled; `Audio` hides the camera pre-check; denied permission disables `Mic on` with the title.
- **02** dock sits between the page and the composer, composer bottom edge unchanged (`page-composer-dock`
  bounding box bottom == viewport bottom − existing margin); four tiles, Alice highlighted, Bob avatar + muted;
  "4 people · MM:SS" ticks; follow bar reads "Following Alice · Session flow"; header shows "Call · 4"; toolbar
  shows "In call"; at 1280 the doc chips are gone and the tiles are 74 px tall.
- **03b** three tabs; mic/speaker/camera selects list the fake devices; the meter moves with the 440 Hz fake
  tone; `Noise reduction` on; preview shows the fake camera mirrored; `Done` closes; "Devices update immediately"
  without a period; `Test mic` and `Test sound` are outline buttons (03 deltas absent).
- **04** grid of 6 filter + 6 background thumbs; Warm and Blur ringed; footer "2 changes"; `Apply` swaps the
  wire track (remote tile `channelSpread` drops for B&W in the spec); `Cancel` reverts.
- **05 / 05b** anchored under the toolbar `Call` button; copy per SPEC §2.5; `Join call` joins with the chosen
  media state; `Not now` sends `declined {reason:'not-now'}`; 60 s expiry closes it and the caller's list reads
  "Didn't answer"; compact variant at 1280 and when busy.
- **06** People rows with `Host`, `Presenting` (Alice, monitor icon), `Camera off` (Bob, muted mic); Review
  documents with "Presenting · Alice" selected and "Up next"; `Present this document` toggles to `Stop presenting`;
  `Copy call link` copies `/documents/<id>?call=<callId>`; the panel survives navigating to Migration brief.
- **Cross-cutting** no horizontal scroll at either viewport (`mockup-compare` prints the overflow flags); no
  `data-theme="dark"` forced on a surface; the dark tile row in both themes; a refresh mid-call resumes; two
  replicas deliver the ring (run once with `--gateway-replicas=2`, then restore).

---

## 7. Test-ID contract (lane A puts them on the primitives; D passes them through; E drives them)

`page-call-button` (header), `start-call-button` (toolbar, existing), `start-call-drawer`, `start-call-title`,
`start-call-media`, `start-call-documents`, `start-call-add-document`, `start-call-people-search`,
`start-call-collaborators`, `start-call-collaborator-<userId>`, `start-call-message`, `start-call-ring`,
`start-call-precheck-mic`, `start-call-precheck-camera`, `start-call-settings`, `start-call-copy-link`,
`start-call-submit`; `call-dock`, `call-dock-title`, `call-dock-meta`, `call-dock-document-<id>`,
`call-dock-mic`, `call-dock-mic-menu`, `call-dock-camera`, `call-dock-camera-menu`, `call-dock-share`,
`call-dock-people`, `call-dock-documents`, `call-dock-settings`, `call-dock-popout`, `call-dock-leave`,
`call-dock-tiles`, `call-tile-<userId>`, `call-dock-ended`, `call-dock-error`; `follow-bar`, `follow-bar-stop`;
`call-settings-drawer`, `call-settings-tab-audio-video`, `call-settings-tab-effects`, `call-settings-tab-captions`,
`settings-mic-select`, `settings-mic-level`, `settings-test-mic`, `settings-noise`, `settings-speaker-select`,
`settings-volume`, `settings-test-sound`, `settings-camera-select`, `settings-preview`, `settings-mirror`,
`settings-quality`, `settings-advanced`, `settings-remember`, `settings-done`; `effects-preview`,
`effects-filter-<id>`, `effects-filter-reset`, `effects-background-<id>`, `effects-background-custom`,
`effects-face-select`, `effects-face-<id>`, `effects-changes`, `effects-cancel`, `effects-apply`;
`incoming-call-popover`, `incoming-call-title`, `incoming-call-document-<id>`, `incoming-call-more`,
`incoming-call-participants`, `incoming-call-mic`, `incoming-call-camera`, `incoming-call-settings`,
`incoming-call-decline`, `incoming-call-join`, `incoming-call-switch`; `document-call-panel`,
`call-panel-popout`, `call-panel-close`, `call-people-list`, `call-person-<userId>`, `call-person-menu-<userId>`,
`call-invite`, `call-documents-list`, `call-document-<id>`, `call-document-open-<id>`, `call-add-document`,
`call-present`, `call-copy-link`, `call-manage-access`.

---

## 8. Risks and decisions taken

1. **The RM invite sweep forgets the whole call when `inviteExpiresAt` passes** (`CallService.ts:246-267`). A
   document call with an unanswered invitee would vanish for everyone at 60 s. Lane B's per-target expiry is a
   prerequisite for lane D's ringing; D must not ship "Ring online participants" against an RM without it.
2. **`@connorhoehn/lvs-react` is a `file:../../live-video-streaming/...` dependency** (`frontend/package.json:27`).
   Any machine without that sibling checkout cannot build the frontend; lanes D and E need it present. No new
   media stack is introduced, so nothing else changes here.
3. **UI has a live `fix/call-dock-grip` worktree** on `CallWidget` / `EmbeddedCallPanel` / `VideoDockSlot`.
   `CallDock` is a new file precisely to stay out of it; lane A rebases before merging.
4. **Captions may double with two replicas** (`caption-relay.ts` runs on every replica). Lane C measures before the
   Captions tab is enabled; default is to gate on a sentinel if it doubles.
5. **Following across documents changes the route.** The dock and panel must survive `/documents/:a` →
   `/documents/:b`; that is why `DocumentCallController` is registered with `useActiveSession()` (app-level) rather
   than living inside the page. Lane D proves it with the "panel survives navigating" check.
6. **PA `lobbyAccess` covers the host document only.** Decision: joining requires `document:read` on the host
   document; the other review documents are opened with whatever access the person already has ("Existing
   document access applies." / "Document access stays unchanged."). No new grants are created by a call.
7. **Single-owner document editing** across replicas is unchanged and untouched: presenting/following only read
   awareness. `activeCallSessionId` is still written by the caller's editor session, as `useVideoCall` does now.
8. **At 1280 × 720 the pane is narrow** with a right column open; the explorer rail folds to the icon strip
   automatically (existing `ExplorerLayout` behaviour) and the dock header collapses chips, then labels. If the page
   still overflows horizontally, the drawers narrow to 340 px before anything else moves.
9. **DDB-local GSI trap** (memory): PA must not add a GSI to the populated local `video-sessions` table without a
   container restart; the plan uses an attribute + filter instead.

**Decisions (defaults chosen, not open):** anyone in the call may present, the host may replace the presenter;
the call title is editable only in the start drawer and by the host afterwards; the people search returns people
only in this pass (the placeholder copy stays "Find people, teams or channels" to match the mockup); `Audio` mode
shows avatar tiles and hides the camera control; recording follows the existing PA decision for the host
document's lobby — the mockups show no recording control and none is added; `Captions` is the existing live
captions toggle, nothing more; the missed/declined call-log events reuse the existing reporter.

**Open (one each, with the default that applies until answered):** should an invite link let someone outside the
document's readers in as a viewer? Default no. Should `End for everyone` also stop a recording immediately?
Default yes, through the existing `/sessions/:id/end`.

---

## 9. Findings (lane E fills this in)

**Final state — 2026-09-25.** Stack: frontend D `f55ad434` on `:15184` (RM 0.97.8, UI 2.395.3, LVS 0.6.1); gateway RM
0.97.8 (main `9b221828`); platform-api with no recording for document calls and ghost calls ended. Run alone on the
Auth doc; every shot reseeds, ends leftover sessions (platform-api entries, gateway call keys, `call:lobby:<docId>`)
after the previous scene's sockets are closed, and reloads. Every compare and overlay PNG was read. The images are in
`docs/design/document-calls/compare/` (compare + overlay only, downscaled to 1800 px and 256 colours).

Rerun: `scripts/dev/document-calls/run-matrix.sh --base http://localhost:15184`, then
`cd e2e && PLAYWRIGHT_BASE_URL=http://localhost:15184 npx playwright test tests/calls/document-call`.
Seed ids: Auth architecture `3a6e5bd5-feff-46ad-9ced-41c7315b1974`, Migration brief `98b5d058-03f4-4f2c-99ea-215cd65a30f9`.

### Scene matrix — 28 of 28 reach the mockup's state, no horizontal overflow in any

| Mockup | light 1672 | light 1280 | dark 1672 | dark 1280 |
|---|---|---|---|---|
| 01 start drawer | ✓ | ✓ | ✓ | ✓ |
| 02 in-call dock | ✓ | ✓ | ✓ | ✓ |
| 03b settings, audio & video | ✓ | ✓ | ✓ | ✓ |
| 04 settings, effects | ✓ | ✓ | ✓ | ✓ |
| 05 incoming | ✓ | ✓ | ✓ | ✓ |
| 05b incoming, compact | ✓ | ✓ | ✓ | ✓ |
| 06 side panel | ✓ | ✓ | ✓ | ✓ |

### Specs (44) — 44 passed

| Spec | Result |
|---|---|
| `document-call.spec.ts` — start drawer, denied mic, full flow (start → ring → join → tiles with frames → mute / camera off → present → follow → leave → End for everyone → "Call ended"; no "Call transcript" written within 60 s) | 12/12 |
| `document-call-incoming.spec.ts` — popover copy incl. "3 people in the call" CH FD BM, Not now → Declined + 60 s expiry → "Didn't answer" + missed log, busy (Switch), offline invitee ("Offline · notified" + notification) | 16/16 |
| `document-call-resume.spec.ts` — refresh mid-call resumes the dock | 4/4 |
| `document-call-resume.spec.ts` — two gateway replicas deliver the ring (Tilt at 2 replicas, 09:42:59Z–09:44:24Z) | 4/4 — see caveat |
| `document-call-settings.spec.ts` — audio & video tab | 4/4 |
| `document-call-settings.spec.ts` — effects reach the wire (B&W gray at the peer, None restores colour), Cancel reverts | 4/4 (after LVS `c0237d4` + D's single camera owner) |

**Two-replica caveat.** The spec passed with two ready gateway pods, but every browser socket landed on one pod: the
browsers reach the gateway through the single supervised `:18080` port-forward, which pins a pod (the new pod reported
`activeConnections: 0`). So this run did not cross replicas. Cross-replica ringing is proven by lane C's per-pod check
(NFR §15, 12/12 on two replicas). A crossing browser run needs a forward per pod or a Service-level ingress.

### Final refresh (cut short, 2026-09-25)

On the main-based build (`45b672a2`: composer defaults to Chat, the explorer folds below 1440 px while a call drawer is
open, folders load on every page load; frontend RM 0.97.9), the refresh reached 15 scenes before it was stopped for the
merge: 01 ×4, 02 ×4, 03b ×4, 04 light 1672 / light 1280 / dark 1672 — all reached state, and their compare and overlay
images in `compare/` are from this build. 04 dark 1280, 05, 05b and 06 images are from the previous run (`54e4d174`);
the spec run on this build did not complete (the previous full spec run passed 40/40 with the 4 two-replica cases
skipped, and the two-replica cases passed 4/4 with the caveat above). On this build, three earlier gaps are closed:
the composer reads Chat, "Message this document's conversation…", before and during a call (01, 05); the explorer
folds to its strip at 1280 so the title is whole; and the start drawer is captured from its top. Those items in the
per-mockup list below are fixed.

### Per mockup (both themes; 1280 compared for layout and copy)

- **01 Start a call — matches:** title with pencil, Video/Audio, both review documents, access line + Manage, people
  search, Alice and Frank chips, collaborators with presence as drawn (Alice Online, Frank Offline, Bob Online, Carol
  Away), footnote, message, Ring online participants, Mic on / Camera on / Settings, "2 people selected", Copy invite
  link / Start call. **Still off:** the composer shows Agent ("Tell the agent what to change…") before a call exists —
  a document outside a room has no conversation until the call starts (mockup: Chat); at 1280 the explorer does not
  fold to the icon strip, so the title truncates and the drawer opens scrolled to People (its title and documents
  are above the fold).
- **02 In-call dock — matches:** dock above the composer, title, "4 people · MM:SS", doc chips (hidden at 1280),
  controls, tiles You · Alice · Frank · Bob, Bob's avatar with muted mic, Alice ringed as the followed person, follow
  bar "Following Alice · Session flow" under the ruler, Call · 4, In call. **Still off:** composer placeholder says
  "this page's conversation" (mockup "this document's").
- **03b Settings, audio & video — matches:** all rows and copy, outline Test mic / Test sound, noise on, mirrored
  preview with "Your preview", "Devices update immediately" with no period, Done clear of any bubble. **Still off:**
  the input meter lights 5–6 of 10 segments (close to the mockup's 6); device names are the fake devices' (expected).
- **04 Settings, effects — matches:** 3-column catalogue None · B&W · Warm / Cool · Sepia · More…, backgrounds None ·
  Blur · Dusk / Ocean · Forest · + Custom, Warm and Blur ringed, face-effects select with Sunglasses · Dog ears ·
  More, "2 changes", Cancel / Apply. **Still off:** at 1280 the face-effects row is below the fold (the drawer body
  scrolls, as SPEC allows).
- **05 Incoming — matches:** header, "Connor Hoehn / invited you to a review", title, links, **CH FD BM "3 people in
  the call"**, Mic on / Camera off / gear, Not now / Join call, no focus ring on ×. The mockup's AC avatar is a mockup
  inconsistency (the viewer is never counted). **Still off:** composer Agent (as 01); the head shows "Join · 3" beside
  the popover.
- **05b Incoming, compact — matches:** "Connor Hoehn invited you", "+1", "3 in call", compact controls, at 1280 and in
  the 05b scene. No differences beyond 05's.
- **06 Side panel — matches:** header with pop-out and ×, title and meta, People 4 + Invite…, Host / Presenting with
  monitor / Camera off with muted mic in join order, Review documents with "Presenting · Alice" selected and "Up
  next", Present this document, Copy call link, "Document access stays unchanged." + Manage access. **Still off:**
  initials instead of photos (expected with dev users).
- **Cross-cutting:** no horizontal scroll anywhere; no surface forces `data-theme="dark"`; the tile row is dark in
  both themes; no pipeline or call-notice bubbles over the right column. The Auth migration folder now lists a third
  document, "Auth architecture (la…" (created by another session, not by this seed); the mockups show two.

### Lost join on the main-based build (2026-09-25, after the merge)

`document-call-incoming` › "popover copy, Join call" failed twice in the first spec run after the rebuild (light 1672
and dark 1280; the other two variants passed). Traces: the light case never loaded a page — all four `goto`s sat on a
one-minute-old Vite (`domcontentloaded` waits for the module script, and the dep optimizer had just restarted); the
dark case was a real lost join: Frank's `POST /api/video/sessions/<id>/join` got `ERR_CONNECTION_REFUSED` at
13:18:12.9Z because the supervised `:13001` forward had exited at 13:18:12.4Z ("lost connection to pod", one stream
reset) and was re-forwarded at 13:18:13Z (`port-platform-api` log). Platform-api itself never saw the request and
answered `/health` throughout; the gateway refused nothing. Three reruns of the spec on the same build, alone on the
document: 16/16, 16/16, then 12/16 while another session's gateway rebuilds swapped the pod three times inside the
run (`port-gateway` log 13:49–13:54Z: every socket dropped, so a ring never swept to "Didn't answer" and a re-rung
popover counted "1 person") — no call code was at fault. What the failure exposed, both fixed:

- **The joiner saw nothing.** `accept()` pops the ring, and the dock was gated on `call.joined` or a browser that
  had been in the call, so a join that failed before it connected left no popover, no dock and no error. Now a join
  attempt mounts the dock in `connecting` (SPEC §2.5) and a failed one shows "Couldn't join the call — <reason>" with
  **Try again** (`dockShown`, `callErrorBanner`, `describeCallError` in `documentCallModel.ts`; ui-components 2.397.2
  `CallDock` `error.title` / `error.retryLabel`). A failed *start* stays in the start drawer's own banner. Spec:
  "a failed join shows Couldn't join the call; Try again joins" (aborts the first `/join`).
- **Every invitee's read of the ringing call answered 400.** `GET /api/video/sessions/:id` is keyed by lobby and
  needs `?lobbyName=`; `useDocumentCall.readPlatformSession` sent none, so the read always fell through to the
  document listing. realtime-modules 0.97.11 sends the lobby it knows.

### Closed during the run (for the record)

Ghost calls after the last tab closed; refresh not resuming; stale incoming count; Declined row stuck on "Ringing…";
offline invitee shown as ringing; lost rings and joins; pipeline bubbles over Done; missing "Call ended" line; the
effects catalogue order and copy; follow bar above the toolbar; tile and People order; the followed ring on the wrong
tile.
