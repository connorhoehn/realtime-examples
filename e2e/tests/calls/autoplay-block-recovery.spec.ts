// e2e/tests/calls/autoplay-block-recovery.spec.ts
//
// Scenario: Carol joins a hangout in a Chromium context where the browser
// requires a user gesture before any non-muted <video> is allowed to
// autoplay (matches the real-world case of opening the app from a
// notification click into a background tab). Hank then starts screen-
// share, which renders Carol's remote spotlight via <AutoplayGate>.
// Without a prior gesture, the spotlight <video>.play() rejects with
// NotAllowedError and AutoplayGate surfaces a "Tap to unmute" chip.
// One click on the chip must (a) hide the chip and (b) start playback
// on the spotlight tile.
//
// Why this test exists: today (pre-AutoplayGate) the remote tile is
// permanently black with no affordance — a user joining mid-call from
// a notification sees nothing and has no way to recover.
//
// Browser-launch override: the default project sets
// `--autoplay-policy=no-user-gesture-required` so the rest of the
// suite can drive video without faking gestures. This spec re-declares
// the launch args with `document-user-activation-required` so the
// browser actually rejects play() — without that override the
// AutoplayGate code path never fires and the chip never appears.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';

test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      // The point of this spec: force chromium to gate autoplay on a
      // prior user gesture, the way real-world Chrome and Safari do
      // when a tab is opened in the background.
      '--autoplay-policy=document-user-activation-required',
    ],
  },
});

test.describe('calls/autoplay-block-recovery', () => {
  test.setTimeout(60_000);

  test("carol's spotlight surfaces tap-to-unmute chip on autoplay block; one click recovers playback", async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      await hankHangout.openHangout(pair.b, { chrome: 'expanded' }); // the spotlight lives in the expanded window
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall({ chrome: 'expanded' });
      await hankHangout.waitForRemoteCount(1, 15_000);

      // Chromium's autoplay policy can't be tripped through this flow:
      // Carol's accept CLICK grants sticky user activation, so play()
      // succeeds regardless of --autoplay-policy. Simulate the block at
      // the API boundary instead — reject play() until the recovery
      // gesture, which is exactly the contract AutoplayGate guards.
      await pair.b.page.evaluate(() => {
        const proto = HTMLMediaElement.prototype as HTMLMediaElement & {
          __origPlay?: () => Promise<void>;
        };
        proto.__origPlay = proto.play;
        proto.play = function blockedPlay() {
          return Promise.reject(new DOMException('simulated autoplay block', 'NotAllowedError'));
        };
        (window as unknown as { __restorePlay?: () => void }).__restorePlay = () => {
          proto.play = proto.__origPlay!;
        };
      });

      // Hank starts screen share so Carol's spotlight populates with a
      // remote (non-muted) <video> wrapped in <AutoplayGate>. Local
      // preview tiles stay muted by construction and never hit the
      // autoplay-block path, so the screen-share is what exercises the
      // recovery surface.
      await hankHangout.startScreenShare();

      // Within 3s Carol's spotlight should resolve to the screen track.
      await expect
        .poll(
          async () => (await carolHangout.getSpotlightContent()).type,
          { message: "Carol's spotlight should switch to 'screen'", timeout: 3_000 }
        )
        .toBe('screen');

      // Without a prior user gesture, the spotlight <video>.play()
      // should have been rejected → AutoplayGate renders the chip.
      // Scope to the SPOTLIGHT's chip: when the blocked screen-share is
      // also rendered as a grid tile, BOTH mounts show a chip and a bare
      // page-level locator trips Playwright's strict mode (observed in a
      // full-suite run: spotlight chip + remote-tile chip). The click
      // handler resumes every paused <video> on the page, so one chip is
      // both necessary and sufficient to exercise recovery.
      const chip = pair.b.page
        .locator('[data-testid="hangout-spotlight"] [data-testid="autoplay-gate-chip"]')
        .first();
      await expect(chip).toBeVisible({ timeout: 2_000 });

      // Spotlight <video> must currently be paused (the bug class this
      // test guards: today, without AutoplayGate, the tile is black
      // and paused with no recovery path).
      const spotlightVideo = pair.b.page
        .locator('[data-testid="hangout-spotlight"] video')
        .first();
      await expect.poll(
        async () => spotlightVideo.evaluate((v: HTMLVideoElement) => v.paused),
        { message: 'spotlight video must be paused before the user clicks the chip', timeout: 1_000 }
      ).toBe(true);

      // Restore real play() BEFORE the recovery gesture — the chip's
      // click handler retries play() and must now succeed.
      await pair.b.page.evaluate(() => {
        (window as unknown as { __restorePlay?: () => void }).__restorePlay?.();
      });

      // Click the chip — counts as a user gesture; AutoplayGate calls
      // .play() on the wrapped video AND walks document.querySelectorAll
      // ('video') playing every other paused tile too.
      await chip.click();

      // Chip should disappear once playback resumes.
      await expect(chip).toBeHidden({ timeout: 2_000 });

      // Spotlight video must now be playing.
      await expect.poll(
        async () => spotlightVideo.evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 2),
        { message: 'spotlight video must be playing after chip click', timeout: 3_000 }
      ).toBe(true);
    } finally {
      await pair.disposeAll();
    }
  });
});
