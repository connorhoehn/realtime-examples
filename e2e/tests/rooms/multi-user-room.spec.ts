// e2e/tests/rooms/multi-user-room.spec.ts
//
// Scenario: 3 users in a persistent room ("Standup").
//   1. All three join.
//   2. All three see all three display names in the overlay grid.
//   3. One drops — the other two see member-left within 1s.
//   4. The same user re-joins — the other two see member-joined within 1s.
//
// Why this test exists: persistent rooms route join/leave through a
// different code path than DM invites (the room-membership channel does
// the broadcast instead of the call-invite registry). Triple-user case
// catches state-machine bugs that only surface above the 2-peer DM path.

import { expect, test } from '@playwright/test';
import { createUserTrio } from '../../fixtures';
import { TEST_ROOMS, TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout, RoomsSidebar } from '../../page-objects';
import { createRestClient } from '../../clients';

const ROOM_NAME = TEST_ROOMS.standup.name;
const ROOM_SLUG = 'standup';

test.describe('rooms/multi-user-room', () => {
  test.setTimeout(60_000);

  test('3 users in persistent room; leave + rejoin within 1s', async ({
    browser,
  }) => {
    const rest = createRestClient().withUser('hank');
    await rest.rooms
      .create({
        name: ROOM_NAME,
        slug: ROOM_SLUG,
        settings: TEST_ROOMS.standup.settings,
      })
      .catch((err) => {
        if (err?.status !== 409) throw err;
      });

    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });

    try {
      const hankSidebar = new RoomsSidebar(trio.a.page);
      const carolSidebar = new RoomsSidebar(trio.b.page);
      const bobSidebar = new RoomsSidebar(trio.c.page);

      // All three join.
      await hankSidebar.joinRoom(ROOM_SLUG);
      await carolSidebar.joinRoom(ROOM_SLUG);
      await bobSidebar.joinRoom(ROOM_SLUG);

      const hankHangout = new Hangout(trio.a.page);
      const carolHangout = new Hangout(trio.b.page);
      const bobHangout = new Hangout(trio.c.page);

      // Each should see 2 remote tiles.
      await hankHangout.waitForRemoteCount(2, 20_000);
      await carolHangout.waitForRemoteCount(2, 20_000);
      await bobHangout.waitForRemoteCount(2, 20_000);

      const allNames = (
        await Promise.all([
          hankHangout.getRemoteTiles(),
          carolHangout.getRemoteTiles(),
          bobHangout.getRemoteTiles(),
        ])
      )
        .flat()
        .map((t) => t.name)
        .join(' ');
      expect(allNames).toContain(TEST_USERS.hank.name);
      expect(allNames).toContain(TEST_USERS.carol.name);
      expect(allNames).toContain(TEST_USERS.bob.name);

      // Bob drops.
      await bobHangout.hangUp();

      // Hank + Carol see member-left within 1s.
      await expect
        .poll(
          async () => (await hankHangout.getRemoteTiles()).length,
          { message: 'Hank should see Bob leave within 1s', timeout: 1_000 }
        )
        .toBe(1);
      await expect
        .poll(
          async () => (await carolHangout.getRemoteTiles()).length,
          { message: 'Carol should see Bob leave within 1s', timeout: 1_000 }
        )
        .toBe(1);

      // Bob rejoins. The page-object joinRoom click on Bob's sidebar
      // re-opens the overlay.
      await bobSidebar.joinRoom(ROOM_SLUG);

      // Hank + Carol see member-joined within 1s.
      await expect
        .poll(
          async () => (await hankHangout.getRemoteTiles()).length,
          { message: 'Hank should see Bob rejoin within 1s', timeout: 1_000 }
        )
        .toBe(2);
      await expect
        .poll(
          async () => (await carolHangout.getRemoteTiles()).length,
          { message: 'Carol should see Bob rejoin within 1s', timeout: 1_000 }
        )
        .toBe(2);
    } finally {
      for (const u of [trio.a, trio.b, trio.c]) {
        try {
          await new Hangout(u.page).hangUp();
        } catch {
          /* ignore */
        }
      }
      await trio.disposeAll();
      try {
        await rest.rooms.archive(ROOM_SLUG);
      } catch {
        /* ignore */
      }
    }
  });
});
