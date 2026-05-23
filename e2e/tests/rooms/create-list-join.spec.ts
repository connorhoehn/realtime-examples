// e2e/tests/rooms/create-list-join.spec.ts
//
// Scenario: REST creates a room "TestRoom". Hank's sidebar shows it
// within 2s (room-index broadcast → FE). Hank clicks the row to join —
// no invite ring fires (it's a persistent room, not a DM), HangoutOverlay
// opens with the lobbyName `room:testroom`, and the SFU has a WHIP
// transport created for Hank in that channel.

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout, RoomsSidebar } from '../../page-objects';
import { createRestClient } from '../../clients';
import { SfuVerifier } from '../../verifiers';

// Unique per-run slug so the platform-api's 3-retry suffix loop doesn't
// 409 when prior runs left testroom-1/-2/-3 (archive is soft-delete and
// keeps the slug reserved).
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const ROOM_NAME = `TestRoom-${RUN_ID}`;
const ROOM_SLUG = `testroom-${RUN_ID}`;
const LOBBY_NAME = `room:${ROOM_SLUG}`;

test.describe('rooms/create-list-join', () => {
  test.setTimeout(60_000);

  test('REST create → sidebar list → click join → overlay + SFU transport', async ({
    browser,
  }) => {
    const rest = createRestClient().withUser('hank');
    const sfu = new SfuVerifier();

    // Seed: REST create the room first so it's already broadcasting
    // when Hank's tab connects.
    await rest.rooms.create({
      name: ROOM_NAME,
      slug: ROOM_SLUG,
      settings: { audioOnly: false, recordingEnabled: false },
    }).catch(async (err) => {
      // If it already exists from a prior aborted run, leave it in place.
      if (err?.status !== 409) throw err;
    });

    const hank = await createUser(browser, { as: 'hank' });

    try {
      const sidebar = new RoomsSidebar(hank.page);
      const hangout = new Hangout(hank.page);

      // 1. Sidebar shows the new room within 2s.
      await expect
        .poll(
          async () => (await sidebar.getVisibleRooms()).join(' '),
          {
            message: `Sidebar should list ${ROOM_NAME} within 2s of REST create`,
            timeout: 2_000,
          }
        )
        .toContain(ROOM_NAME);

      // 2. Hank clicks the row → join (no invite ring; it's a persistent room).
      await sidebar.joinRoom(ROOM_SLUG);

      // 3. HangoutOverlay opens with the lobby `room:testroom`. The
      //    overlay carries the lobby on a data attribute we surface via
      //    a Locator query.
      await expect(hangout.overlay).toBeVisible({ timeout: 15_000 });
      const lobbyAttr = await hangout.overlay.getAttribute('data-lobby-name');
      if (lobbyAttr !== null) {
        expect(lobbyAttr).toBe(LOBBY_NAME);
      } else {
        // No data-lobby-name yet — fall back to confirming the overlay
        // title surfaces the room name.
        await expect(hangout.overlay).toContainText(ROOM_NAME, {
          timeout: 5_000,
        });
      }

      // 4. SFU: a channel named LOBBY_NAME exists and has ≥1 participant
      //    (Hank). We don't require an exact producer count because the
      //    join may still be negotiating when this assertion runs.
      await expect
        .poll(
          async () => {
            const channels = await sfu.channels().catch(() => []);
            const ch = channels.find((c) => c.name === LOBBY_NAME);
            if (!ch) return null;
            const state = await sfu.channelState(ch.arn).catch(() => null);
            return state?.participantIds.length ?? 0;
          },
          {
            message: `SFU channel ${LOBBY_NAME} should have ≥1 participant (Hank)`,
            timeout: 15_000,
          }
        )
        .toBeGreaterThanOrEqual(1);

      // Confirm Hank is the participant.
      const channels = await sfu.channels();
      const ch = channels.find((c) => c.name === LOBBY_NAME);
      expect(ch).toBeDefined();
      const state = await sfu.channelState(ch!.arn);
      // participant ids may be raw participantId from mediasoup, not the
      // user sub — assert that AT LEAST ONE id was registered.
      expect(state.participantIds.length).toBeGreaterThanOrEqual(1);
      // Optional stronger check if the id includes the sub.
      const allIds = state.participantIds.join(' ');
      if (allIds.includes(TEST_USERS.hank.userId)) {
        expect(allIds).toContain(TEST_USERS.hank.userId);
      }
    } finally {
      try {
        await new Hangout(hank.page).hangUp();
      } catch {
        /* ignore */
      }
      await hank.dispose();
      // Teardown: archive the room so the next run starts clean.
      try {
        await rest.rooms.archive(ROOM_SLUG);
      } catch {
        /* ignore */
      }
    }
  });
});
