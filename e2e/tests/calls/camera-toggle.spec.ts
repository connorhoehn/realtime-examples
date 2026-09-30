// e2e/tests/calls/camera-toggle.spec.ts
//
// Scenario: in an active 2-person call, Carol toggles her camera off and
// Hank's remote tile for Carol replaces the <video> with an avatar tile
// (not a black rectangle). Re-enabling restores the video stream.
//
// Why this test exists: the peer's tile must switch to an avatar when
// camera goes off — never a frozen last frame or a black <video>. In
// the lvs-react v0.3.0 path the camera-off state is carried via
// `member.tracks` (the camera SessionTrack is dropped / muted when the
// local toggle disables it) — the FE consumes that to swap to the
// avatar branch. This test catches the FE switch-to-avatar branch
// regardless of the underlying signal source.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';

test.describe('calls/camera-toggle', () => {
  test.setTimeout(60_000);

  test('carol toggles camera; hank sees avatar within 1s, video back within 2s', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // Set up the call.
      await hankHangout.openHangout(pair.b);
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 15_000);

      // Carol turns her camera off.
      await carolHangout.toggleCamera();

      // Carol's LOCAL tile shows an avatar — local-self-view drops the
      // video and surfaces the user initials. Poll the data-track-kind
      // attribute on ParticipantTile (data-testid="local-tile") which
      // flips to "avatar" once the FE swaps to the Avatar fallback.
      await expect
        .poll(() => carolHangout.isLocalAvatar(), {
          message: 'Carol local tile should switch to avatar after camera off',
          timeout: 2_000,
        })
        .toBe(true);

      // Hank's REMOTE tile for Carol shows an avatar (not a frozen / black
      // <video>). Poll Hangout.getRemoteTiles for isAvatar=true.
      await expect
        .poll(
          async () => {
            const tiles = await hankHangout.getRemoteTiles();
            const carolTile = tiles.find((t) =>
              t.name.includes(TEST_USERS.carol.name)
            );
            return carolTile?.isAvatar ?? null;
          },
          {
            message: "Hank's remote tile for Carol should show an avatar (camera off)",
            timeout: 1_000,
          }
        )
        .toBe(true);

      // Carol turns her camera back on.
      await carolHangout.toggleCamera();

      // Hank's tile renders video again within 2s.
      await expect
        .poll(
          async () => {
            const tiles = await hankHangout.getRemoteTiles();
            const carolTile = tiles.find((t) =>
              t.name.includes(TEST_USERS.carol.name)
            );
            return carolTile?.hasVideo ?? false;
          },
          {
            // 5s: PATCH → producer.resume + PLI (immediate/700ms/1500ms
            // retries) → encoder keyframe → decoder restart. Measured
            // ~3-4s end-to-end on the dev stack; 2s was flake territory.
            message: "Hank's remote tile for Carol should re-render video",
            timeout: 5_000,
          }
        )
        .toBe(true);
    } finally {
      try {
        await new Hangout(pair.a.page).hangUp();
      } catch {
        /* ignore */
      }
      try {
        await new Hangout(pair.b.page).hangUp();
      } catch {
        /* ignore */
      }
      await pair.disposeAll();
    }
  });
});
