// frontend/e2e/document-join-existing-room-call.spec.ts
//
// A room has a call running. You are a member of that room, reading a
// document. The document's header offers "Join <room>". Does pressing it put
// you in THAT call — or start a second one?
//
// ## Why this spec exists
//
// `useDocumentCallAffordance` could already tell the two situations apart. It
// renders `Join <room>` when `session.inRoomNotOnCall` and plain `Call`
// otherwise — so the button knew perfectly well that a room call existed. And
// then BOTH clicks ran `onStartLocal`, which started the page's own call
// (then `VideoCallPanel` → `useVideoCall`; since the document-calls work, the
// document call — `DocumentCallController`, `page-call-button`) with
// `lobbyName: documentId`.
//
// So pressing a button labelled "Join Design Review" opened a brand-new lobby
// named after the document, with nobody in it, while the room's call carried
// on next door. The document's call was forked away from the conversation it
// belongs to, and the only visible symptom was that the call you joined was
// empty — which reads as "nobody else is here yet", not as a bug.
//
// `deriveCallAffordance` is pure and unit-tested, and `DocumentEditorPageCallState`
// covers the LABEL. Neither can see this: the label was always right. What was
// wrong was where the click went, and that only exists once there is a real
// room, a real membership minted by platform-api, and a real SFU to land in.
//
// ## What "the same call" is asserted as
//
// `data-lobby-name` on the hangout overlay. LVS keys by lobby name — that
// string IS the identity of the call — and the overlay publishes it precisely
// so a test can read it before WHEP negotiation finishes.
//
// The negative half is asserted separately and over REST: after the join,
// platform-api must NOT report a live lobby named after the document. That is
// the exact shape a forked call takes (`lobbyName: documentId`), and asserting
// only the overlay would miss a second call that had been started and then
// left running in the background.
//
// ## Membership, and why Hank enters the room first
//
// `inRoomNotOnCall` is derived from `hangout.participantId`, which only
// platform-api can mint (`POST /api/rooms/:slug/join`). There is no way to be
// "in the room but not on the call" without having joined it once. So Hank
// joins the room's call from the conversation, then hangs up — closing the
// widget deliberately does NOT resign you from the room, which is the whole
// state this spec is about.
//
// After that he never reloads: the join and the document are one page load, so
// the session state under test is the same object throughout. A `page.goto`
// would drop the provider and take his membership with it.
//
// ## AUDIO ONLY
//
// Headless Chrome has no camera; a video call goes connecting → failed and the
// overlay closes, which has been misread as "rooms are broken". `startCall`
// ignores its `audioOnly` argument for a room — the ROOM decides — so the room
// is created over REST with `settings.audioOnly: true`.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080
//   platform-api  http://localhost:13001   — rooms, membership, live sessions
//   LVS SFU       http://localhost:3901
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/document-join-existing-room-call.spec.ts \
//       --project=chromium --retries=0 --workers=1

import { test, expect } from '@playwright/test';
import {
  assertNoReload,
  closeAll,
  createAudioOnlyRoom,
  devToken,
  liveLobbies,
  openAs,
  runNonce,
  waitForLiveLobby,
  type Person,
} from './helpers/twoPeople';

// Synthetic media + the full chromium binary, for this file only — same
// reasoning as audience-watch-path.spec.ts. Deliberately NOT combined with
// --auto-accept-camera-and-microphone-capture: together with
// --use-fake-ui-for-media-stream they SIGTRAP on macOS/arm64.
test.use({
  channel: 'chromium',
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
});

const NONCE = runNonce();
const ROOM_NAME = `doc join ${NONCE}`;
const DOC_TITLE = `Room notes ${NONCE}`;

const PROBE_TOKEN = devToken('bob', NONCE);

test.describe.configure({ mode: 'serial' });

test.describe('joining a room call from a document', () => {
  // A room create, two SFU negotiations, a document create, and a second
  // negotiation into the same lobby.
  test.setTimeout(300_000);

  let bob: Person;
  let hank: Person;
  let slug = '';
  let channel = '';
  /** The document's id — which is ALSO what a forked local call would be named. */
  let documentId = '';

  test.beforeAll(async () => {
    slug = await createAudioOnlyRoom(devToken('bob', NONCE), ROOM_NAME);
    channel = `room:${slug}`;
  });

  test.afterAll(async () => {
    await closeAll(bob, hank);
  });

  // ── 1. There is a call to join ──────────────────────────────────────────
  //
  // Its own test so "the room call never started" is never reported as "the
  // document joined the wrong one".
  test('Bob starts the room’s audio-only call', async ({ browser }) => {
    bob = await openAs(browser, 'bob', NONCE, {
      path: `/social/chat?channel=${encodeURIComponent(channel)}`,
      permissions: ['microphone'],
    });

    await expect(bob.page.getByTestId('dm-thread')).toBeVisible({ timeout: 30_000 });
    await bob.page.getByTestId('dm-thread-call').click();

    await expect(
      bob.page.getByTestId('media-controls-leave'),
      `Bob's call overlay never came up. If it appeared and vanished, the session went to ` +
        `'failed' — in headless that is almost always a call that asked for VIDEO. Check that ` +
        `room.settings.audioOnly survived the create.`,
    ).toBeVisible({ timeout: 60_000 });

    await expect(bob.page.getByTestId('hangout-overlay')).toHaveAttribute(
      'data-lobby-name',
      channel,
    );

    // The SFU's own answer, not the UI's. Everything below is about which
    // lobby somebody lands in, so the lobby has to actually exist first.
    await waitForLiveLobby(PROBE_TOKEN, channel);
  });

  // ── 2. Hank becomes a member of the room, then leaves the call ──────────
  //
  // This is the state the whole spec is about, and it is worth its own test:
  // "in the room, not on the call" is what the header reads to decide between
  // Join and Call, and if it is not reached the next test would be asserting
  // about the wrong button.
  test('Hank joins the room call and then hangs up, keeping his membership', async ({
    browser,
  }) => {
    hank = await openAs(browser, 'hank', NONCE, {
      path: `/social/chat?channel=${encodeURIComponent(channel)}`,
      permissions: ['microphone'],
    });

    await expect(hank.page.getByTestId('dm-thread')).toBeVisible({ timeout: 30_000 });
    await hank.page.getByTestId('dm-thread-call').click();

    const overlay = hank.page.getByTestId('hangout-overlay');
    await expect(
      overlay,
      `Hank's join never opened an overlay. The room-conversation call button routes through ` +
        `joinRoomBySlug, which needs a participantId from POST /api/rooms/:slug/join — a 4xx ` +
        `there leaves a toast and no call.`,
    ).toBeVisible({ timeout: 60_000 });
    await expect(overlay).toHaveAttribute('data-lobby-name', channel);

    await hank.page.getByTestId('media-controls-leave').click();
    await expect(
      overlay,
      `the call widget did not close on hang-up, so Hank is still ON the call and the header ` +
        `will read "In call" rather than offering to join.`,
    ).toBeHidden({ timeout: 30_000 });
  });

  // ── 3. The document offers to join THAT room ────────────────────────────
  //
  // Navigation here is by LINK, through react-router — never `page.goto`. A
  // full load would rebuild HangoutDomainProvider from scratch and Hank's
  // room membership (`hangout.participantId`, held in provider state) would
  // vanish with it, taking the affordance under test with it.
  test('the document header offers "Join <room>", not "Call"', async () => {
    await hank.page.getByTestId('topnav-link-/documents').click();
    await expect(hank.page).toHaveURL(/\/documents(\?[^/]*)?$/, { timeout: 30_000 });

    // The list page's "New" is a menu (Page / Presentation / Diagram) that
    // opens NewDocumentModal with the shape preselected. Scoped to the list
    // page: the explorer rail carries a second `new-document-btn`.
    await hank.page.getByTestId('document-list-page').getByTestId('new-document-btn').click();
    await hank.page.getByTestId('new-document-menu').getByRole('menuitem', { name: /^Page/ }).click();
    await expect(hank.page.getByTestId('doc-shape-page')).toBeVisible({ timeout: 20_000 });
    await hank.page.getByTestId('new-doc-title').fill(DOC_TITLE);
    await hank.page.getByTestId('new-doc-submit').click();

    await expect(hank.page).toHaveURL(/\/documents\/[^/?]+(\?[^/]*)?$/, { timeout: 30_000 });
    await expect(hank.page.getByTestId('document-editor-page')).toBeVisible({ timeout: 30_000 });
    documentId = new URL(hank.page.url()).pathname.split('/').pop() ?? '';
    expect(documentId, 'could not read the document id off the URL').toBeTruthy();

    // Still the same page load — so the membership minted in test 2 is still
    // in the provider. If this trips, everything below is measuring a fresh
    // session rather than the one that was in the room.
    await assertNoReload(hank, 'navigating to a new document');

    const callBtn = hank.page.getByTestId('doc-call-button');
    await expect(callBtn).toBeVisible({ timeout: 30_000 });
    await expect(
      callBtn,
      `the document is offering "Call" — a NEW call — to somebody who is a member of a room ` +
        `whose call is running. That is the state deriveCallAffordance calls inRoomNotOnCall, ` +
        `and if it is not reached, Hank's membership was lost (a reload) or the room call ended.`,
    ).toHaveAttribute('data-call-variant', 'available', { timeout: 30_000 });
    await expect(callBtn).toHaveText(/^Join /);
    // The document's own call action is a separate control (SPEC §2.2 row 15):
    // no call runs on THIS document, so it offers to start one, not to join the room.
    await expect(hank.page.getByTestId('page-call-button')).toHaveText(/^Call$/);
  });

  // ── 4. …and pressing it lands in that room's lobby ──────────────────────
  //
  // The regression. The label was never the bug; the click was.
  test('pressing Join enters the room’s existing lobby', async () => {
    await hank.page.getByTestId('doc-call-button').click();

    const overlay = hank.page.getByTestId('hangout-overlay');
    await expect(
      overlay,
      `pressing Join opened no call at all. The join-room branch needs both session.roomSlug and ` +
        `an onJoinRoom handler; without the handler it falls through to onStartLocal, which is ` +
        `the bug this spec exists for — but that would have opened a DIFFERENT overlay, not none.`,
    ).toBeVisible({ timeout: 60_000 });

    await expect(
      overlay,
      `Join put Hank in the wrong lobby. LVS keys by lobby name, so a lobby named after the ` +
        `DOCUMENT is a second, empty call running beside the room's — which is exactly what ` +
        `falling through to onStartLocal does (the document's own call → ` +
        `lobbyName: documentId).`,
    ).toHaveAttribute('data-lobby-name', channel, { timeout: 30_000 });
    await expect(overlay).toHaveAttribute('data-mode', 'room');

    // One call, not two. A fork leaves the first overlay up and mounts a
    // second beside it, and "the right lobby is on screen" is satisfied by
    // either.
    await expect(hank.page.getByTestId('hangout-overlay')).toHaveCount(1);
  });

  // ── 5. No second call was started ───────────────────────────────────────
  //
  // Over REST, because the fork's evidence outlives the screen: a local call
  // started by mistake keeps its SFU channel alive whether or not its panel is
  // still rendered. `GET /api/video/sessions/live` probes the SFU before
  // answering, so a lobby it names is really on the air.
  test('platform-api sees the room’s lobby live and no lobby named after the document', async () => {
    const lobbies = await liveLobbies(PROBE_TOKEN);
    expect(
      lobbies,
      `the room's call is no longer live, so this test cannot say anything about forking. Bob ` +
        `may have dropped. Live lobbies: [${lobbies.join(', ')}]`,
    ).toContain(channel);
    expect(
      lobbies,
      `a lobby named after the document is on the air. That is a SECOND call, started by the ` +
        `button that offered to join the first one. Live lobbies: [${lobbies.join(', ')}]`,
    ).not.toContain(documentId);
  });
});
