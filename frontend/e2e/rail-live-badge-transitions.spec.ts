// frontend/e2e/rail-live-badge-transitions.spec.ts
//
// The conversation rail's LIVE badge, watched across a whole broadcast by
// somebody who never reloads the page: not live → live → still live on a
// freshly mounted rail → not live again.
//
// ## How this differs from audience-watch-path.spec.ts
//
// That spec pins the COLD OPEN: Hank's browser does not exist until the
// broadcast is already running, so the badge can only come from
// `useLiveLobbies`' REST poll. It is the arrival case, and it stays.
//
// This one pins the three things a cold open cannot express, because each of
// them needs a client that was already connected when the state changed:
//
//   1. **A negative that means something.** A cold open can never assert "no
//      badge" — by the time the browser exists the call is on. Here Hank is
//      sitting in the rail BEFORE the call starts, so "the room is listed and
//      is NOT badged" is a real reading. Without it, a rail that badged every
//      room permanently would pass the cold-open spec completely. (That is not
//      hypothetical: session rows leak, and an unprobed live list marks every
//      room that ever hosted a call as live, forever.)
//
//   2. **Arrival ordering driven explicitly, on a socket that predates the
//      broadcast.** Hank leaves the rail, the broadcast is already running,
//      and he comes back to it by react-router — a fresh rail mount on an old
//      connection. That is the ordering the cold open cannot produce: a page
//      load makes the socket younger than the call, so it can only ever test
//      the poll. Here the poll and the live signal are both in play and the
//      badge has to be right on first paint of the remounted rail.
//
//   3. **The badge going OUT.** Nothing else covers this. "Live" that never
//      clears is the more dangerous of the two failures — it sends people into
//      an empty room and it makes every other badge untrustworthy — and it is
//      invisible to a spec that only ever looks while a call is running. The
//      audience spec does assert an ended BROADCAST, but on the stream stage,
//      which is a different surface fed by a different question.
//
// ## AUDIO ONLY
//
// Headless Chrome has no camera. A video call goes connecting → failed, the
// overlay closes, and that has been misread as "rooms are broken" here before.
// `startCall` ignores its `audioOnly` argument for a room — the room decides —
// so the room is created over REST with `settings.audioOnly: true`.
//
// ## Timing
//
// `useLiveLobbies` polls on a deliberately slow 20s clock and the server caches
// its answer for 5s, so a transition can honestly take ~30s to show up. Every
// wait here is on a condition with a generous timeout; none of them is a sleep.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080
//   platform-api  http://localhost:13001   — rooms, GET /api/video/sessions/live
//   LVS SFU       http://localhost:3901
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/rail-live-badge-transitions.spec.ts \
//       --project=chromium --retries=0 --workers=1

import { test, expect, type Locator } from '@playwright/test';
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
const ROOM_NAME = `badge watch ${NONCE}`;

const PROBE_TOKEN = devToken('bob', NONCE);

/**
 * The rail row for one channel.
 *
 * Addressed by `data-channel`, which ConversationList stamps on the row —
 * never by the printed label. A room renders as `#<slug>` with the `room:`
 * prefix stripped, so a text match would be a match on presentation.
 */
function railRow(person: Person, channel: string): Locator {
  return person.page
    .locator(`[data-testid="conversation-row"][data-channel="${channel}"]`)
    .first();
}

test.describe.configure({ mode: 'serial' });

test.describe('the rail’s LIVE badge, across a whole broadcast', () => {
  // A room create, an SFU negotiation, and two poll-clock transitions at ~20s
  // each.
  test.setTimeout(360_000);

  let bob: Person;
  let hank: Person;
  let slug = '';
  let channel = '';

  test.beforeAll(async () => {
    slug = await createAudioOnlyRoom(devToken('bob', NONCE), ROOM_NAME);
    channel = `room:${slug}`;
  });

  test.afterAll(async () => {
    await closeAll(bob, hank);
  });

  // ── 1. The room is listed, and is not live ──────────────────────────────
  //
  // Hank opens FIRST, before anybody has called anything. This is the reading
  // the cold-open spec structurally cannot take, and it is what makes every
  // later assertion mean "it changed" rather than "it was already like that".
  test('Hank sees the room in his rail with no LIVE badge before anyone calls', async ({
    browser,
  }) => {
    hank = await openAs(browser, 'hank', NONCE, {
      path: '/social/chat',
      permissions: ['microphone'],
    });

    const row = railRow(hank, channel);
    await expect(
      row,
      `the room is not in Hank's rail at all. Rooms reach it through hangoutRooms ` +
        `(GET /api/rooms); an org-visible room should be there for everyone without enrolment.`,
    ).toBeVisible({ timeout: 45_000 });

    // Belt and braces: ask the server the same question the badge asks. If
    // platform-api already thinks this brand-new room is live, the assertion
    // below would be testing the leak rather than the badge.
    const before = await liveLobbies(PROBE_TOKEN);
    expect(
      before,
      `platform-api reports a room live that has never hosted a call. Live lobbies: ` +
        `[${before.join(', ')}]`,
    ).not.toContain(channel);

    await expect(
      row.getByTestId('conversation-live'),
      `a room nobody has called into is badged LIVE. Session rows leak, so a live list that is ` +
        `not PROBED against the SFU marks every room that ever hosted a call as live, ` +
        `permanently — and a badge that is always on is a badge that says nothing.`,
    ).toHaveCount(0);
  });

  // ── 2. Bob goes on the air ──────────────────────────────────────────────
  //
  // Its own test so "the broadcast never started" is never reported as "the
  // badge never appeared".
  test('Bob starts an audio-only call in the room', async ({ browser }) => {
    bob = await openAs(browser, 'bob', NONCE, {
      path: `/social/chat?channel=${encodeURIComponent(channel)}`,
      permissions: ['microphone'],
    });

    await expect(bob.page.getByTestId('dm-thread')).toBeVisible({ timeout: 30_000 });
    await bob.page.getByTestId('dm-thread-call').click();

    await expect(
      bob.page.getByTestId('media-controls-leave'),
      `the call overlay never came up, or came up and vanished — which in headless is almost ` +
        `always a call that asked for VIDEO. This room was created audioOnly.`,
    ).toBeVisible({ timeout: 60_000 });

    await waitForLiveLobby(PROBE_TOKEN, channel);
  });

  // ── 3. The badge lights, on a client that never reloaded ────────────────
  test('Hank’s rail badges the room LIVE without a reload', async () => {
    await expect(
      railRow(hank, channel).getByTestId('conversation-live'),
      `the broadcast is live (platform-api said so in the previous test) and Hank's rail has ` +
        `not noticed. He was connected before it started, so BOTH sources should have told him: ` +
        `the gateway's in-call broadcast and useLiveLobbies' poll. Nothing reaching him means ` +
        `the rail's live flag is not wired to either.`,
    ).toBeVisible({ timeout: 90_000 });

    // The reading is only worth anything if it was taken on the same page
    // load as the "not live" reading above. A Vite full-reload between them
    // would turn this into the cold-open case by accident.
    await assertNoReload(hank, 'waiting for the LIVE badge');
  });

  // ── 4. …and on a rail mounted AFTER the broadcast started ───────────────
  //
  // The arrival case with the ordering driven by hand: Hank leaves the rail
  // entirely, and comes back to it while the broadcast is running. Navigation
  // is by LINK, through react-router, so this is a fresh mount of the
  // conversation list on a socket that is OLDER than the call — the ordering a
  // page load cannot produce.
  test('leaving and returning to the rail mid-broadcast still shows the badge', async () => {
    await hank.page.getByTestId('topnav-link-/documents').click();
    await expect(hank.page).toHaveURL(/\/documents(\?[^/]*)?$/, { timeout: 30_000 });
    await expect(
      railRow(hank, channel),
      `the conversation rail is still mounted on the documents page, so it was never actually ` +
        `unmounted and this test is not remounting anything.`,
    ).toHaveCount(0, { timeout: 20_000 });

    await hank.page.getByTestId('topnav-link-/social/chat').click();
    await expect(hank.page).toHaveURL(/\/social\/chat/, { timeout: 30_000 });

    await expect(
      railRow(hank, channel).getByTestId('conversation-live'),
      `a rail that mounted DURING a live broadcast does not know it is live. This is the ` +
        `arrival case: nothing about the call happened while this list existed, so it has to be ` +
        `answered from state that outlived the previous mount (or re-asked over REST) rather ` +
        `than from the broadcasts that started it.`,
    ).toBeVisible({ timeout: 90_000 });

    await assertNoReload(hank, 'returning to the rail');
  });

  // ── 5. The badge goes out ───────────────────────────────────────────────
  //
  // The half nothing else covers. A LIVE badge that never clears sends people
  // into an empty room, and once one badge is stale none of them can be
  // trusted.
  test('when Bob hangs up, the badge clears', async () => {
    await bob.page.getByTestId('media-controls-leave').click();

    await expect(
      railRow(hank, channel).getByTestId('conversation-live'),
      `the room is still badged LIVE after the only person on the call hung up. Either the ` +
        `session row outlived the call (they leak — the live route probes the SFU precisely ` +
        `because of that), or the rail latches its live flag on and never clears it. Note the ` +
        `poll is 20s and the server caches for 5s, so this is allowed to be slow — but not ` +
        `permanent.`,
    ).toHaveCount(0, { timeout: 120_000 });

    // The room itself is still there — this is a badge that went out, not a
    // row that disappeared, which would satisfy the assertion above for
    // entirely the wrong reason.
    await expect(railRow(hank, channel)).toBeVisible();
    await assertNoReload(hank, 'waiting for the LIVE badge to clear');
  });
});
