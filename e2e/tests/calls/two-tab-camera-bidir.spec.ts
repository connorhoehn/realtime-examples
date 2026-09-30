// e2e/tests/calls/two-tab-camera-bidir.spec.ts
//
// Scenario: 2 tabs join the same hangout. Both publish camera. BOTH tabs
// render *real* (variance-positive) pixel content from the remote peer.
//
// Why this spec exists: the rest of the calls/ suite asserts the tile
// exists + the underlying <video> has a srcObject + non-zero videoWidth.
// That proves the SFU completed negotiation; it does NOT prove the
// frames being delivered are anything but a solid color (the classic
// "black-screen" SFU failure mode). This spec closes the gap with a
// pixel-variance gate via the videoFrameVerifier helper. If the SFU
// regresses to solid-color delivery, the assertion message names the
// failure class directly so the LVS team can route the fix.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';
import { expectVideoIsRendering } from '../../verifiers';

test.describe('calls/two-tab-camera-bidir', () => {
  test.setTimeout(60_000);

  test('hank ↔ carol — both tabs render variance-positive remote video', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // Hank opens a hangout, Carol accepts.
      await hankHangout.openHangout(pair.b);
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 15_000 });
      await carolHangout.acceptIncomingCall();

      // Both tabs should see 1 remote tile.
      await hankHangout.waitForRemoteCount(1, 20_000);
      await carolHangout.waitForRemoteCount(1, 20_000);

      // Pixel-variance gate. The fakeCamera fixture renders HSL+text+animated
      // dot — empirically luma variance lands in the low thousands, so the
      // default threshold (100) has plenty of headroom against a true
      // solid-color regression while still rejecting the failure mode.
      const hankRemoteVideo = pair.a.page
        .locator('[data-testid="remote-tile"] video')
        .first();
      const carolRemoteVideo = pair.b.page
        .locator('[data-testid="remote-tile"] video')
        .first();

      const hankStats = await expectVideoIsRendering(hankRemoteVideo, {
        timeoutMs: 20_000,
      });
      const carolStats = await expectVideoIsRendering(carolRemoteVideo, {
        timeoutMs: 20_000,
      });

      // Surface the actual variance numbers in the test log so a future
      // regression report has the diff baseline without re-running.
      console.log(
        `[two-tab-camera-bidir] hank.luma var=${hankStats.varianceLuma.toFixed(1)} mean=${hankStats.meanLuma.toFixed(1)}`,
      );
      console.log(
        `[two-tab-camera-bidir] carol.luma var=${carolStats.varianceLuma.toFixed(1)} mean=${carolStats.meanLuma.toFixed(1)}`,
      );
    } finally {
      for (const u of [pair.a, pair.b]) {
        try {
          await new Hangout(u.page).hangUp();
        } catch {
          /* ignore */
        }
      }
      await pair.disposeAll();
    }
  });
});
