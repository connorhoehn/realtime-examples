// e2e/tests/hangout/pre-created-hangout-join.spec.ts
//
// Scenario: a pre-created hangout room is minted via REST. A single user
// clicks "Join" → the hangout overlay attaches, the WHIP lifecycle
// brings up the local publisher, and the user's LOCAL tile renders
// variance-positive pixel content (i.e. the camera is actually pumping
// frames; the user is not staring at a black self-view).
//
// Why this spec exists: rooms/create-list-join.spec.ts asserts the
// overlay attaches and that the SFU has a transport for the joiner; it
// does NOT assert that the local self-view actually rendered frames.
// A regression in the WHIP publisher (e.g., publisher track stays muted,
// or the local <video> is bound to a frozen captureStream) can pass the
// existing assertions and still ship a black-tile experience.
//
// Failure modes this spec is shaped to surface (per shard B brief):
//   - Announce-race: gateway advertised before the SFU had the channel
//     ready → join 404s → overlay never attaches (waitFor times out).
//   - ARN mismatch: WHIP request fires with one ID, SFU expects another
//     → overlay attaches but no transport ever comes up; videoFrameVerifier
//     trips with "never produced a sampleable frame".
//   - Join-while-empty: first user joining an empty hangout → SFU must
//     create the router/transport on-demand. If that path is broken, the
//     local-tile will render solid color or stay placeholder.

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';
import { Hangout, RoomsSidebar } from '../../page-objects';
import { createRestClient } from '../../clients';
import { expectVideoIsRendering } from '../../verifiers';

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const ROOM_NAME = `PreCreated-${RUN_ID}`;
const ROOM_SLUG = `precreated-${RUN_ID}`;

test.describe('hangout/pre-created-hangout-join', () => {
  test.setTimeout(60_000);

  test('single user joins pre-created hangout; local tile renders variance-positive video', async ({
    browser,
  }) => {
    // Pre-mint the hangout room via REST. Hank acts as the creator —
    // the join below uses the same identity but a fresh browser context
    // so the deep-link join code path actually runs.
    const rest = createRestClient().withUser('hank');
    await rest.rooms
      .create({ name: ROOM_NAME, slug: ROOM_SLUG })
      .catch((err) => {
        // 409 on slug collision is fine — defensive cleanup for repeat runs.
        if (err?.status !== 409) throw err;
      });

    const hank = await createUser(browser, { as: 'hank' });

    try {
      const hankSidebar = new RoomsSidebar(hank.page);

      // Click "Join" on the pre-created row. The sidebar row may not be
      // immediately visible — the gateway broadcasts the room-index
      // delta over WS; allow a couple of seconds for the row to render
      // before joining.
      await expect
        .poll(
          async () => (await hankSidebar.getVisibleRooms()).join(' '),
          {
            message: `pre-created room ${ROOM_SLUG} should appear in sidebar within 5s`,
            timeout: 5_000,
          },
        )
        .toContain(ROOM_SLUG);

      await hankSidebar.joinRoom(ROOM_SLUG);

      // Overlay must attach. If the announce-race failure mode is firing,
      // the overlay never gets here.
      await expect(hank.page.locator('[data-testid="hangout-overlay"]').first())
        .toBeAttached({ timeout: 15_000 });

      // Pixel-variance gate on the LOCAL tile. The fakeCamera fixture
      // draws an HSL + animated dot pattern at 10fps. If WHIP brought up
      // the publisher properly, the local <video> binds the fake-camera
      // captureStream and renders variance-positive frames.
      //
      // Failures route as:
      //   - "never produced a sampleable frame": local <video> never got
      //     a stream — the local capture never started or never attached.
      //   - "below variance threshold": stream attached but frozen — the
      //     publisher hung mid-init.
      const localVideo = hank.page
        .locator('[data-testid="local-tile"] video')
        .first();
      await expectVideoIsRendering(localVideo, { timeoutMs: 15_000 });
    } finally {
      try {
        await new Hangout(hank.page).hangUp();
      } catch {
        /* ignore */
      }
      await hank.dispose();
      try {
        await rest.rooms.archive(ROOM_SLUG);
      } catch {
        /* ignore */
      }
    }
  });
});
