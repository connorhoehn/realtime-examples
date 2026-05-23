// e2e/tests/rooms/persistent-occupancy.spec.ts
//
// Scenario: live occupancy badges in the rooms sidebar update across
// users in near-real-time.
//   1. Hank joins room "Lounge".
//   2. Carol's sidebar shows the Lounge badge count = 1 within 2s.
//   3. Carol joins. Both sidebars show count = 2 within 1s.
//   4. Hank leaves. Carol's sidebar drops to count = 1 within 1s.
//
// Why this test exists: occupancy is broadcast via the room-index
// channel; latency budget for badge updates is what makes the rooms
// surface feel "live" or laggy. Pinning the 1-2s budgets here catches
// regressions where the broadcast batches got buffered.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_ROOMS } from '../../fixtures/dataSeeds';
import { Hangout, RoomsSidebar } from '../../page-objects';
import { createRestClient } from '../../clients';

const ROOM_NAME = TEST_ROOMS.lounge.name;
const ROOM_SLUG = 'lounge';

test.describe('rooms/persistent-occupancy', () => {
  test.setTimeout(60_000);

  test('Hank + Carol see occupancy badges update within 1-2s', async ({
    browser,
  }) => {
    const rest = createRestClient().withUser('hank');

    // Seed the room first.
    await rest.rooms
      .create({
        name: ROOM_NAME,
        slug: ROOM_SLUG,
        settings: TEST_ROOMS.lounge.settings,
      })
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

      // 1. Hank joins.
      await hankSidebar.joinRoom(ROOM_SLUG);

      // 2. Carol's sidebar shows count = 1 within 2s.
      await expect
        .poll(
          async () => (await carolSidebar.getRoomBadge(ROOM_SLUG)).count,
          {
            message: "Carol's sidebar should show Lounge count=1 within 2s",
            timeout: 2_000,
          }
        )
        .toBe(1);

      // 3. Carol joins. Both sidebars show count = 2 within 1s.
      await carolSidebar.joinRoom(ROOM_SLUG);

      await expect
        .poll(
          async () => (await hankSidebar.getRoomBadge(ROOM_SLUG)).count,
          {
            message: "Hank's sidebar should show count=2 within 1s",
            timeout: 1_000,
          }
        )
        .toBe(2);
      await expect
        .poll(
          async () => (await carolSidebar.getRoomBadge(ROOM_SLUG)).count,
          {
            message: "Carol's sidebar should show count=2 within 1s",
            timeout: 1_000,
          }
        )
        .toBe(2);

      // 4. Hank hangs up / leaves the lobby. Carol's count drops to 1
      //    within 1s.
      try {
        await new Hangout(pair.a.page).hangUp();
      } catch {
        /* might not have an overlay open; the join flow opens one but
           tests should tolerate either path */
      }

      await expect
        .poll(
          async () => (await carolSidebar.getRoomBadge(ROOM_SLUG)).count,
          {
            message: "Carol's count should drop to 1 within 1s of Hank leaving",
            timeout: 1_000,
          }
        )
        .toBe(1);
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
