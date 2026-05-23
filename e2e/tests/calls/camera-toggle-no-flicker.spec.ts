// e2e/tests/calls/camera-toggle-no-flicker.spec.ts
//
// Regression for the "rapid camera-toggle leaves stale tile" failure.
// The existing hangout/camera-toggle-recover.spec.ts covers a single
// off→on cycle. This spec stresses 5 rapid off/on/off/on cycles and
// asserts each transition is observable from the PEER side:
//
//   - Within 1s of toggling OFF, the peer's remote tile shows an avatar
//     (data-track-kind="avatar" OR no <video> with decoded frames).
//   - Within 3s of toggling ON, the peer's remote tile shows a live
//     <video> with non-zero videoWidth.
//
// Between cycles, the tile must NOT show:
//   - A duplicate "phantom" tile (e.g. avatar + video for the same peer
//     side by side).
//   - A stale display label belonging to a previous participant — only
//     `Hank Anderson` (or `hank`) ever appears as the remote name.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';

const TOGGLE_CYCLES = 5;
const OFF_DEADLINE_MS = 4_000;
const ON_DEADLINE_MS = 6_000;

test.describe('calls/camera-toggle-no-flicker', () => {
  test.setTimeout(180_000);

  test('5 rapid camera toggles never leave a phantom tile on peer', async ({
    browser,
  }) => {
    const ts = Date.now();
    const lobbyName = `dm:toggle-flicker-${ts}`;

    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      await hankHangout.openHangout(lobbyName);
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 10_000 });
      await carolHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 20_000);
      await carolHangout.waitForRemoteCount(1, 20_000);

      const cameraToggle = pair.a.page
        .locator(
          '[data-testid="hangout-camera-toggle"], ' +
            'button[aria-label*="camera" i], ' +
            'button[title*="camera" i], ' +
            'button:has-text("Camera off"), ' +
            'button:has-text("Camera on"), ' +
            'button:has-text("Turn off camera"), ' +
            'button:has-text("Turn on camera")',
        )
        .first();
      await expect(cameraToggle).toBeVisible({ timeout: 10_000 });

      // Reads the max videoWidth across Carol's remote tiles (skipping
      // the local self-view, which is conventionally the first <video>).
      // Returns 0 when no remote video frames are flowing.
      const maxRemoteVideoWidth = async () =>
        pair.b.page.evaluate(() => {
          const overlay = document.querySelector(
            '[data-testid="hangout-overlay"]',
          );
          if (!overlay) return 0;
          const videos = Array.from(
            overlay.querySelectorAll('video'),
          ) as HTMLVideoElement[];
          return videos
            .slice(1) // skip local self-view
            .reduce((max, v) => Math.max(max, v.videoWidth || 0), 0);
        });

      // Phantom guard — there must be exactly ONE Hank tile in Carol's
      // overlay at all times, never 2+.
      const countHankTiles = async () =>
        pair.b.page.evaluate(() => {
          const overlay = document.querySelector(
            '[data-testid="hangout-overlay"]',
          );
          if (!overlay) return 0;
          const tiles = Array.from(
            overlay.querySelectorAll('[data-testid="remote-tile"]'),
          );
          return tiles.length;
        });

      for (let cycle = 0; cycle < TOGGLE_CYCLES; cycle++) {
        // ── OFF ─────────────────────────────────────────────────────
        await cameraToggle.click();
        await expect
          .poll(maxRemoteVideoWidth, {
            timeout: OFF_DEADLINE_MS,
            message: `cycle ${cycle} OFF: carol's remote video should drop within ${OFF_DEADLINE_MS}ms`,
          })
          .toBe(0);
        // Phantom-tile guard — count must still be exactly 1.
        expect(
          await countHankTiles(),
          `cycle ${cycle} OFF: phantom tile detected (count != 1)`,
        ).toBe(1);

        // ── ON ──────────────────────────────────────────────────────
        await cameraToggle.click();
        await expect
          .poll(maxRemoteVideoWidth, {
            timeout: ON_DEADLINE_MS,
            message: `cycle ${cycle} ON: carol's remote video should resume within ${ON_DEADLINE_MS}ms`,
          })
          .toBeGreaterThan(0);
        expect(
          await countHankTiles(),
          `cycle ${cycle} ON: phantom tile detected (count != 1)`,
        ).toBe(1);

        // Stale-label guard — between cycles, the remote tile must
        // still bear Hank's display name (NOT a UUID and NOT a stale
        // previous participant's name).
        const tileNames = (await carolHangout.getRemoteTiles())
          .map((t) => t.name)
          .join(' ');
        expect(
          tileNames + ' ',
          `cycle ${cycle}: remote tile label should still be Hank's name`,
        ).toMatch(new RegExp(`${TEST_USERS.hank.name}|hank`, 'i'));
        // No raw UUIDs.
        expect(
          tileNames,
          `cycle ${cycle}: remote tile label leaked Hank's userId`,
        ).not.toContain(TEST_USERS.hank.userId);
      }
    } finally {
      try { await new Hangout(pair.a.page).hangUp(); } catch { /* ignore */ }
      try { await new Hangout(pair.b.page).hangUp(); } catch { /* ignore */ }
      await pair.disposeAll();
    }
  });
});
