// e2e/tests/calls/screen-share.spec.ts
//
// Scenario: Hank shares his screen mid-call. Carol's spotlight switches
// to the screen track within 3s while the base camera tiles for both
// peers continue rendering. When Hank stops sharing, Carol's spotlight
// returns to a camera within 1s.
//
// Why this test exists: the LVS SFU multiplexes screen + camera as
// separate producers; the FE has historically replaced the camera tile
// with the screen tile by mistake, which then broke the "stop sharing"
// path. Asserting both that the spotlight is SCREEN and that the camera
// tiles still render guards against the regression.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';
import { expectVideoIsRendering } from '../../verifiers';

test.describe('calls/screen-share', () => {
  test.setTimeout(60_000);

  test('hank starts/stops screen share; carol spotlight tracks correctly', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      await pair.a.page.evaluate(() => {
        const w = window as unknown as { __pcs?: RTCPeerConnection[]; RTCPeerConnection: typeof RTCPeerConnection };
        w.__pcs = [];
        const Orig = w.RTCPeerConnection;
        const Patched = function (this: RTCPeerConnection, ...args: ConstructorParameters<typeof RTCPeerConnection>) {
          const pc = new Orig(...args);
          w.__pcs!.push(pc);
          return pc;
        } as unknown as typeof RTCPeerConnection;
        Patched.prototype = Orig.prototype;
        w.RTCPeerConnection = Patched;
      });
      await hankHangout.openHangout(pair.b, { chrome: 'expanded' }); // the spotlight lives in the expanded window
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall({ chrome: 'expanded' });
      await hankHangout.waitForRemoteCount(1, 15_000);

      // Hank starts screen share.
      await hankHangout.startScreenShare();

      // Hank's local spotlight is now the screen.
      await expect
        .poll(
          async () => (await hankHangout.getSpotlightContent()).type,
          { message: "Hank's spotlight should be 'screen'", timeout: 3_000 }
        )
        .toBe('screen');

      // Carol's spotlight is the screen (not Hank's camera) within 3s.
      await expect
        .poll(
          async () => (await carolHangout.getSpotlightContent()).type,
          { message: "Carol's spotlight should switch to 'screen'", timeout: 3_000 }
        )
        .toBe('screen');

      // Base camera tiles for both peers still render (not replaced).
      // Carol's grid should still include a tile for Hank with hasVideo
      // (camera still on), separate from the spotlight.

      // The spotlight switch remounts the filmstrip tiles, briefly
      // resetting videoWidth to 0 — poll instead of a one-shot read.
      await expect
        .poll(
          async () => {
            const tiles = await carolHangout.getRemoteTiles();
            const hank = tiles.find(
              (t) =>
                t.name.includes(TEST_USERS.hank.name) ||
                t.name.toLowerCase().includes('hank'),
            );
            return hank?.hasVideo ?? false;
          },
          {
            message: "Carol should still see Hank's camera tile with video during the share",
            timeout: 5_000,
          },
        )
        .toBe(true);

      // Pixel-variance gate on the screen-share track. The fakeScreen
      // fixture draws a dark navy field + "SCREEN" text + a sliding bar —
      // so the receiver should see luma variance well above the default
      // threshold. Without this check, a regression that delivers a
      // solid-color screen track to the consumer passes the
      // spotlight-type='screen' check but ships a black screen to users.
      const carolSpotlightVideo = pair.b.page
        .locator(
          '[data-testid="hangout-spotlight"] video, [data-spotlight] video, .hangout-spotlight video',
        )
        .first();
      await expectVideoIsRendering(carolSpotlightVideo, {
        timeoutMs: 10_000,
      });

      // Hank stops sharing.
      await hankHangout.stopScreenShare();

      // Carol's spotlight reverts to camera within 1s.
      await expect
        .poll(
          async () => {
            const s = await carolHangout.getSpotlightContent();
            // null is also acceptable — some FE variants drop the
            // spotlight entirely back to grid mode when screen ends.
            return s.type === 'screen' ? 'screen' : 'camera-or-grid';
          },
          {
            message: "Carol's spotlight should leave 'screen' within 1s of stop",
            timeout: 1_000,
          }
        )
        .toBe('camera-or-grid');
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
