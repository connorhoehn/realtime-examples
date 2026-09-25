// frontend/e2e/audience-watch-path.spec.ts
//
// The mass-audience path: one person broadcasts, another person ARRIVES AFTER
// and is told about it, watches it, and is told when it ends.
//
// ## Why this spec exists
//
// Every bug this path has shipped was invisible from the broadcaster's seat,
// and every one of them was found by a human opening a second browser:
//
//   • the Live badge came from `inCallUserCalls` — gateway broadcasts that
//     arrive while you are connected — so someone who opened the app AFTER a
//     broadcast started saw no badge anywhere, while the Watch button inside
//     the conversation appeared, because it asks over REST. The one group the
//     streaming feature exists to serve was the group not told (6ea04de4).
//   • the broadcaster was offered Watch on their own stream: `peerCall` scans
//     the OTHER participants, so it is null for whoever started the call and
//     the gate never fired for them (5ca5c45b).
//   • an audio-only broadcast rendered as a black rectangle with a LIVE badge
//     over it.
//   • the viewer read "Waiting for the stream…" about a broadcast that was
//     over (58633387).
//
// So the shape of this spec is not negotiable: Bob broadcasts, and only THEN
// does Hank's browser open. A spec that opens both up front measures the live
// SIGNAL and never touches the REST poll that covers arrival.
//
// ## AUDIO ONLY — and why that is not just a preference here
//
// Headless Chrome has no camera. A video call goes `connecting → failed`, the
// overlay closes, and the honest reading ("this machine has no webcam") has
// been mistaken for "rooms are broken" more than once. Every call in this file
// is audio-only.
//
// Getting that is less obvious than it looks: `startCall` DELIBERATELY ignores
// its `audioOnly` argument for a room — a room's own settings decide whether
// it is an audio room or a video room, and entering one does not get to
// redefine it. So the room is created over REST with `settings.audioOnly:
// true` (see `createAudioOnlyRoom`); there is no UI switch for it.
//
// The launch flags below still hand Chromium a SYNTHETIC microphone, because
// an audio-only call still needs a mic, and headless has none of those either.
// `channel: 'chromium'` for the same reason the `chromium-webrtc` project in
// playwright.config.ts uses it: chrome-headless-shell SIGTRAPs at launch on
// some macOS/arm64 builds and does not carry all the WebRTC bits.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080
//   platform-api  http://localhost:13001   — rooms, and GET /api/video/sessions/live
//   LVS SFU       http://localhost:3901    — the broadcast and its HLS playlist
//
// All four must be up. There is no mock path: the whole subject is what the
// real stack does.
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/audience-watch-path.spec.ts \
//       --project=chromium --retries=0 --workers=1

import { test, expect, type Locator } from '@playwright/test';
import {
  closeAll,
  createAudioOnlyRoom,
  devToken,
  openAs,
  runNonce,
  waitForLiveLobby,
  type Person,
} from './helpers/twoPeople';

// Synthetic media + the full chromium binary, for this file only.
//
// Set here rather than in playwright.config.ts so nothing about the rest of
// the suite changes: the config's `chromium` project runs this file, and these
// options override its `use` block for this file alone.
//
// Deliberately NOT combined with --auto-accept-camera-and-microphone-capture:
// together with --use-fake-ui-for-media-stream they trigger a Mach-rendezvous
// SIGTRAP on macOS/arm64.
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
const ROOM_NAME = `stream check ${NONCE}`;

/**
 * A bearer for asking platform-api what is live.
 *
 * Any authenticated subject gets the same answer — the route reports the
 * lobbies it probed, not the caller's — so this deliberately does not wait for
 * anybody's browser to exist. Test 1 has to be able to prove the broadcast
 * started before test 2 opens anything.
 */
const PROBE_TOKEN = devToken('hank', NONCE);

/**
 * The conversation rail row for one channel.
 *
 * Addressed by `data-channel` on the row itself (ConversationList stamps it),
 * not by the name printed on it: a room renders as `#<slug>` with the `room:`
 * prefix stripped, so matching on text would be matching on a label the
 * component is free to change.
 */
function railRow(person: Person, channel: string): Locator {
  return person.page
    .locator(`[data-testid="conversation-row"][data-channel="${channel}"]`)
    .first();
}

test.describe.configure({ mode: 'serial' });

test.describe('the audience path: broadcast, badge, watch, end', () => {
  // A room create, a real SFU negotiation, an HLS playlist that has to start
  // producing segments, and a poll-driven badge on a 20s clock.
  test.setTimeout(300_000);

  let bob: Person;
  let hank: Person;
  let slug: string;
  let channel: string;

  test.beforeAll(async () => {
    // Created over REST as Bob, because the SETTING is the point — see the
    // audio-only note above. `visibility: 'org'` so Hank's rail lists it
    // without him being enrolled.
    slug = await createAudioOnlyRoom(devToken('bob', NONCE), ROOM_NAME);
    channel = `room:${slug}`;
  });

  test.afterAll(async () => {
    await closeAll(bob, hank);
  });

  // ── 1. Bob goes on the air ──────────────────────────────────────────────
  //
  // Its own test so that "the broadcast never started" is never reported as
  // "the badge never appeared". Everything after this depends on it, and the
  // two failures want completely different debugging.
  test('Bob starts an audio-only call in the room and it reaches the SFU', async ({ browser }) => {
    bob = await openAs(browser, 'bob', NONCE, {
      path: `/social/chat?channel=${encodeURIComponent(channel)}`,
      permissions: ['microphone'],
    });

    const thread = bob.page.getByTestId('dm-thread');
    await expect(
      thread,
      `Bob's room conversation never opened. The ?channel= param is handled once per value and ` +
        `then cleared; if the room is not in his rail either, GET /api/rooms did not return it.`,
    ).toBeVisible({ timeout: 30_000 });

    // ONE call control, not two. A room's own settings decide the mode, so the
    // header collapses to a single button (`callModeFixed`) — the pair of
    // Audio/Video buttons here was the control that lied: the one labelled
    // "Audio call" started a video call.
    await expect(
      bob.page.getByTestId('dm-thread-audio-call'),
      `the room header is offering separate Audio and Video call buttons. For a room they do the ` +
        `same thing — startCall ignores the argument — so two buttons is two promises, one of ` +
        `which the product cannot keep.`,
    ).toHaveCount(0);
    await expect(bob.page.getByTestId('dm-thread-video-call')).toHaveCount(0);

    await bob.page.getByTestId('dm-thread-call').click();

    // The call widget is up and has a hang-up. Not proof of media — that is
    // what the SFU check below is for — but it separates "the button did
    // nothing" from "the negotiation failed".
    await expect(
      bob.page.getByTestId('media-controls-leave'),
      `the call overlay never came up. If it appeared and then vanished, the session went to ` +
        `'failed' — which in headless is almost always a call that asked for VIDEO. This room was ` +
        `created audioOnly; check that room.settings.audioOnly survived the create.`,
    ).toBeVisible({ timeout: 60_000 });

    // The real evidence, and the same question the badge asks: does
    // platform-api, having PROBED the SFU, consider this lobby live? A room's
    // lobby name IS its channel (`lobbyForChannel('room:x') === 'room:x'`).
    await waitForLiveLobby(PROBE_TOKEN, channel);
  });

  // ── 2. Someone who arrives AFTERWARDS is told ───────────────────────────
  //
  // The headline claim, and the one that needs a browser that did not exist a
  // moment ago. Hank's client receives NONE of the gateway broadcasts that
  // started this call, so the badge here can only come from `useLiveLobbies`'
  // REST poll — which is exactly the source that was missing.
  //
  // Asserted WITHOUT opening the conversation: the badge and the Watch button
  // answered the same question from different sources and disagreed, and the
  // badge is the one people read first.
  test('Hank opens the app cold and the rail badges the room LIVE', async ({ browser }) => {
    hank = await openAs(browser, 'hank', NONCE, {
      path: '/social/chat',
      permissions: ['microphone'],
    });

    const row = railRow(hank, channel);
    await expect(
      row,
      `the room is not in Hank's conversation rail at all, live or otherwise. Rooms reach the ` +
        `rail through hangoutRooms (GET /api/rooms) — an org-visible room should be there for ` +
        `everyone.`,
    ).toBeVisible({ timeout: 45_000 });

    // No click anywhere before this point. That is the claim.
    await expect(
      row.getByTestId('conversation-live'),
      `Hank arrived after the broadcast started and was told nothing. platform-api reports the ` +
        `lobby live (the previous test proved it), so the failure is in useLiveLobbies or in the ` +
        `rail's live flag — NOT in the broadcast. Note the poll is deliberately slow (20s) and ` +
        `the server caches for 5s.`,
    ).toBeVisible({ timeout: 60_000 });
  });

  // ── 3. The broadcaster is not offered his own stream ────────────────────
  //
  // Both halves in one test on purpose: "Bob has no Watch" is only meaningful
  // alongside "Hank does", because a Watch button that is missing for
  // EVERYONE — the stream not resolving at all — would satisfy the first half
  // on its own.
  test('Hank is offered Watch; Bob, who is broadcasting, is not', async () => {
    await railRow(hank, channel).click();
    await expect(hank.page.getByTestId('dm-thread')).toBeVisible({ timeout: 30_000 });

    await expect(
      hank.page.getByTestId('dm-thread-watch'),
      `the audience was not offered a way to watch. useWatchableStream resolves per conversation ` +
        `and re-asks when the live flag flips, with follow-ups at 3s and 8s to cover the gap ` +
        `between a call starting and its LVS channel publishing — so this can also mean the ` +
        `channel has not published yet.`,
    ).toBeVisible({ timeout: 60_000 });

    await expect(
      bob.page.getByTestId('dm-thread-watch'),
      `Bob is being offered Watch on the stream he is broadcasting: a second, two-seconds-late ` +
        `copy of what is already on his screen, pulled over HLS. The gate is broadcastingHere — ` +
        `the ACTIVE SESSION's room, not peerCall, which scans the other participants and is null ` +
        `for whoever started the call.`,
    ).toHaveCount(0);

    // …and he still has the call control, so this is a withheld Watch rather
    // than a header that failed to render its actions.
    await expect(bob.page.getByTestId('dm-thread-call')).toBeVisible();
  });

  // ── 4. The stage shows an audio broadcast as an audio broadcast ─────────
  test('the viewer plays the stream and presents it as audio-only', async () => {
    await hank.page.getByTestId('dm-thread-watch').click();

    const stage = hank.page.getByTestId('stream-stage');
    await expect(stage).toBeVisible({ timeout: 30_000 });

    // `data-phase` is the stage's whole answer in one attribute — the phase
    // machine exists precisely so that "which of eight claims is this surface
    // making" is readable without interpreting pixels.
    //
    // playing or buffering: a momentary rebuffer at the live edge is still
    // live. `stalled` is NOT accepted — a frame that has not moved in eight
    // seconds is a picture of the past.
    await expect
      .poll(async () => stage.getAttribute('data-phase'), {
        timeout: 90_000,
        message:
          'the viewer never reached a playing stream. "not-started" means the playlist URL was ' +
          'composed for a channel nobody is broadcasting to (HLS does not error on that — it ' +
          'simply never delivers a segment); "error" means hls.js could not play it; ' +
          '"connecting" for 90s means the manifest never produced a segment.',
      })
      .toMatch(/^(playing|buffering)$/);

    await expect(stage).toHaveAttribute('data-live', 'true');

    // The black-rectangle bug. An audio broadcast has no picture, and the
    // stage must SAY so rather than showing an empty frame with a LIVE badge
    // over it. `data-audio-only` is derived from the player (videoWidth === 0
    // on the HLS path), so this is the stage's own reading, not the caller's
    // claim.
    await expect(
      stage,
      `the stage is not presenting this as audio-only. If data-phase says playing and this says ` +
        `false, the viewer is looking at a black rectangle with a LIVE badge over it — the exact ` +
        `lie the phase machine was built to stop. It can also mean the call published VIDEO, ` +
        `which in headless would be a synthetic green square rather than a real camera.`,
    ).toHaveAttribute('data-audio-only', 'true', { timeout: 30_000 });

    await expect(hank.page.getByTestId('stream-stage-audio-only')).toBeVisible();

    // Whose broadcast. An audio-only stream has no picture to identify it by,
    // so a generic mic glyph is the "black rectangle" failure wearing a
    // friendlier icon. `startedBy` is resolved through the people directory —
    // a raw `dev-e2e-bob-…` here would be an id printed where a person belongs.
    const card = await hank.page.getByTestId('stream-stage-audio-only').innerText();
    expect(card, `the audio-only card read: ${card}`).not.toMatch(/dev-e2e-/);
  });

  // ── 5. Ending it says so ────────────────────────────────────────────────
  //
  // "It ended" and "it has not started" look identical — an empty stage — and
  // are opposite messages. The viewer used to read "Waiting for the stream…"
  // about something that was over.
  //
  // The chain being tested is longer than it looks: Bob hangs up → the room's
  // live flag flips on Hank's client → `refreshWatchable` re-asks by-lobby →
  // it 404s → `channelArn` goes null → the stage loses its playlist → having
  // HAD a source, it reports `ended` rather than `not-started`. Any link
  // breaking presents the same way, so the timeout is generous and the phase
  // is asserted before the words.
  test('when Bob hangs up, the viewer says the broadcast has ended', async () => {
    await bob.page.getByTestId('media-controls-leave').click();

    const stage = hank.page.getByTestId('stream-stage');
    await expect
      .poll(async () => stage.getAttribute('data-phase'), {
        timeout: 120_000,
        message:
          'the viewer never learned the broadcast was over. Still "playing" means the HLS ' +
          'playlist is still being served; "not-started" instead of "ended" means the stage was ' +
          'REMOUNTED (hadSource is per mount, and a viewer who arrives after the end correctly ' +
          'sees "waiting"); "stalled" means the playlist stopped without the channel being ' +
          'withdrawn, i.e. useWatchableStream never re-asked.',
      })
      .toBe('ended');

    // The stage reaches `ended` by two roads and settles on the right one a
    // few seconds later, so this waits rather than reading the first frame.
    //
    // The packager 503s ("no active producers") before platform-api withdraws
    // the channel, and those are different facts: a 503 alone cannot tell a
    // hang-up from a broadcaster whose network died, so the stage says the
    // honest interim thing — "The stream stopped… they may be reconnecting" —
    // until `by-lobby` 404s and the playlist is actually withdrawn. Only THAT
    // is an ending, and only then is this sentence true.
    //
    // Measured 2026-09-08 on a real broadcast: `stopped` at t+4s and t+8s,
    // `withdrawn` from t+12s. The old 15s budget cleared it by 3s.
    await expect(hank.page.getByTestId('stream-stage-ended')).toHaveText(
      /The broadcast has ended\./,
      { timeout: 45_000 },
    );
    await expect(hank.page.getByTestId('stream-stage-ended')).toHaveAttribute(
      'data-ended-reason',
      'withdrawn',
    );
    await expect(stage).toHaveAttribute('data-live', 'false');
  });
});
