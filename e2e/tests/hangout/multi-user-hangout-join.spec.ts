// e2e/tests/hangout/multi-user-hangout-join.spec.ts
//
// Scenario: two users join the same pre-created hangout room. Each must
// (a) see the other's tile and (b) render variance-positive pixel
// content from the remote tile (i.e. real frames, not a solid-color
// failure). Mirrors the calls/two-tab-camera-bidir.spec.ts assertion
// shape but exercises the pre-created-hangout join path rather than the
// caller-invites-callee DM path.
//
// Why this spec exists: rooms/multi-user-room.spec.ts asserts the right
// tile-count + display-name pattern on each peer's overlay; it does NOT
// assert that the remote <video> is delivering varied frames. This spec
// closes the gap with the videoFrameVerifier from shard A.
//
// Failure modes this spec is shaped to surface (per shard B brief):
//   - Capacity-counter drift: if gateway + SFU disagree on the room's
//     viewer count, the second joiner may be wrongly rejected (overlay
//     never opens) or over-admitted to a half-built transport (overlay
//     opens but remote tile never gets pixels).
//   - Stale presence: if the SFU GC'd the room while the row sat idle,
//     join hits a ghost — the row may still show occupancy from the
//     index broadcast, but the WHIP/WHEP call fails. Spec fails at
//     overlay-attach or at first pixel-variance probe with a clear
//     "never produced a sampleable frame" message.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout, RoomsSidebar } from '../../page-objects';
import { createRestClient } from '../../clients';
import { expectVideoIsRendering } from '../../verifiers';

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const ROOM_NAME = `MultiJoin-${RUN_ID}`;
const ROOM_SLUG = `multijoin-${RUN_ID}`;

test.describe('hangout/multi-user-hangout-join', () => {
  test.setTimeout(90_000);

  test('hank + carol both join pre-created hangout; both render variance-positive remote video', async ({
    browser,
  }) => {
    const rest = createRestClient().withUser('hank');
    await rest.rooms
      .create({ name: ROOM_NAME, slug: ROOM_SLUG })
      .catch((err) => {
        if (err?.status !== 409) throw err;
      });

    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankSidebar = new RoomsSidebar(pair.a.page);
      const carolSidebar = new RoomsSidebar(pair.b.page);
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // Wait for the room row to appear in both sidebars (gateway
      // broadcasts room-index deltas — both should converge within ~5s).
      for (const sb of [hankSidebar, carolSidebar]) {
        await expect
          .poll(async () => (await sb.getVisibleRooms()).join(' '), {
            message: `room ${ROOM_SLUG} should appear in sidebar within 5s`,
            timeout: 5_000,
          })
          .toContain(ROOM_SLUG);
      }

      // Hank joins first; Carol joins second.
      await hankSidebar.joinRoom(ROOM_SLUG);
      await expect(pair.a.page.locator('[data-testid="hangout-overlay"]').first())
        .toBeAttached({ timeout: 15_000 });

      await carolSidebar.joinRoom(ROOM_SLUG);
      await expect(pair.b.page.locator('[data-testid="hangout-overlay"]').first())
        .toBeAttached({ timeout: 15_000 });

      // Both should see exactly 1 remote tile.
      await hankHangout.waitForRemoteCount(1, 25_000);
      await carolHangout.waitForRemoteCount(1, 25_000);

      // Pixel-variance gate on each peer's view of the other. Failures
      // here name the root cause directly (see verifier docs).
      const hankRemoteVideo = pair.a.page
        .locator('[data-testid="remote-tile"] video')
        .first();
      const carolRemoteVideo = pair.b.page
        .locator('[data-testid="remote-tile"] video')
        .first();

      await expectVideoIsRendering(hankRemoteVideo, { timeoutMs: 20_000 });
      await expectVideoIsRendering(carolRemoteVideo, { timeoutMs: 20_000 });
    } finally {
      for (const u of [pair.a, pair.b]) {
        try {
          await new Hangout(u.page).hangUp();
        } catch {
          /* ignore */
        }
      }
      await pair.disposeAll();
      try {
        await rest.rooms.archive(ROOM_SLUG);
      } catch {
        /* ignore */
      }
    }
  });
});
