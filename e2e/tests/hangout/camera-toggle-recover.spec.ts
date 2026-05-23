// e2e/tests/hangout/camera-toggle-recover.spec.ts
//
// Scenario: Hank toggles his camera OFF and then back ON during an
// active 2-person hangout. We assert three things:
//
//   1. After toggling OFF, Hank's LOCAL <video> element either disappears
//      from the local-self-view tree (replaced by an avatar) OR the
//      backing video track survives with `enabled === false`. We accept
//      either signal because the FE may choose to detach the track from
//      the <video> tag entirely instead of muting it.
//   2. After toggling ON, the local video track is `live` + `enabled` and
//      the <video> has a non-null srcObject.
//   3. Carol's view of Hank renders a remote <video> with non-zero
//      `videoWidth` — i.e. the re-published track flowed through the SFU
//      and is being decoded peer-side.
//
// Why this test exists: the toggle-off→toggle-on path is the most common
// "recover from a bad track" flow. Regressions tend to leave the LOCAL
// track unpublished (peer sees nothing) or the LOCAL <video> element
// orphaned (frozen last-frame on the self-view tile).

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';

test.describe('hangout/camera-toggle-recover', () => {
  test.setTimeout(90_000);

  test('hank toggles camera off then on; carol still sees hank video', async ({
    browser,
  }) => {
    const ts = Date.now();
    const lobbyName = `dm:toggle-${ts}`;

    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // Bring up the 2-person call. Same pattern as dm-invite-accept:
      // Hank opens, Carol accepts the incoming-call toast.
      await hankHangout.openHangout(lobbyName);
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall();

      // Wait until BOTH sides have a hangout-overlay with a non-idle
      // data-mode attribute. data-mode reflects the call-machine state
      // ("calling", "connected", etc.). "idle" is the pre-call state, so
      // anything non-idle means the call is at least negotiating.
      const waitForBothNonIdle = async () => {
        for (const handle of [pair.a, pair.b]) {
          const overlay = handle.page.locator('[data-testid="hangout-overlay"]').first();
          await expect(overlay).toBeAttached({ timeout: 15_000 });
          await expect
            .poll(
              async () => await overlay.getAttribute('data-mode'),
              { timeout: 15_000 }
            )
            .not.toBe('idle');
        }
      };
      await waitForBothNonIdle();

      // Belt-and-braces: also confirm Hank can see Carol's remote tile
      // before we touch the camera toggle. Skipping this makes the
      // post-toggle "carol sees hank" assertion noisy because the call
      // may not actually be fully connected yet.
      await hankHangout.waitForRemoteCount(1, 20_000);
      await carolHangout.waitForRemoteCount(1, 20_000);

      // Locate Hank's camera-toggle button. Selector survey of
      // HangoutOverlay.tsx + HangoutDemoPage.tsx shows there's no stable
      // data-testid yet; the buttons use aria-label/title="Turn (on|off)
      // camera" or visible text "Camera (on|off)". Try data-testid first
      // for future-proofing, then fall back to the existing labels.
      const cameraToggle = pair.a.page
        .locator(
          '[data-testid="hangout-camera-toggle"], ' +
          'button[aria-label*="camera" i], ' +
          'button[title*="camera" i], ' +
          'button:has-text("Camera off"), ' +
          'button:has-text("Camera on"), ' +
          'button:has-text("Turn off camera"), ' +
          'button:has-text("Turn on camera")'
        )
        .first();
      await expect(cameraToggle).toBeVisible({ timeout: 10_000 });

      // Toggle OFF.
      await cameraToggle.click();
      await pair.a.page.waitForTimeout(1_500);

      // Hank's LOCAL self-view: either the video track is disabled OR
      // the <video> has been swapped for an avatar tile. Either is a
      // valid camera-off render path.
      const localCameraOffState = await pair.a.page.evaluate(() => {
        const overlay = document.querySelector('[data-testid="hangout-overlay"]');
        if (!overlay) return { reason: 'no-overlay' as const };

        // Try the most specific selectors first.
        const selfView = overlay.querySelector(
          '[data-testid="local-self-view"], [data-local-tile], [data-self-view]'
        );
        const scope: ParentNode = selfView ?? overlay;
        const video = scope.querySelector('video') as HTMLVideoElement | null;
        const avatar = scope.querySelector(
          '[data-testid="avatar"], [data-avatar], [data-camera="off"]'
        );

        if (!video || !video.srcObject) {
          // No backing <video> + stream = avatar/placeholder path.
          return {
            reason: 'no-local-video' as const,
            hasAvatar: !!avatar,
          };
        }

        const stream = video.srcObject as MediaStream;
        const tracks = stream.getVideoTracks();
        return {
          reason: 'has-video' as const,
          videoTracksLen: tracks.length,
          firstEnabled: tracks[0]?.enabled ?? null,
          firstReadyState: tracks[0]?.readyState ?? null,
          hasAvatar: !!avatar,
        };
      });

      // Acceptable camera-off states:
      //   (a) <video> gone or no stream (avatar render path).
      //   (b) <video> present with at least one video track that is
      //       enabled=false.
      const isCameraOffOk =
        localCameraOffState.reason === 'no-local-video' ||
        localCameraOffState.hasAvatar === true ||
        (localCameraOffState.reason === 'has-video' &&
          (localCameraOffState.videoTracksLen ?? 0) > 0 &&
          localCameraOffState.firstEnabled === false);
      expect(
        isCameraOffOk,
        `Hank's local self-view did not enter a valid camera-off state: ${JSON.stringify(localCameraOffState)}`
      ).toBe(true);

      // Toggle BACK ON.
      await cameraToggle.click();

      // Hank's local video should become live + enabled again. Poll —
      // the SDK reissues a getUserMedia() so there's a small async gap.
      await expect
        .poll(
          async () => {
            return pair.a.page.evaluate(() => {
              const overlay = document.querySelector(
                '[data-testid="hangout-overlay"]'
              );
              if (!overlay) return null;
              const videos = Array.from(overlay.querySelectorAll('video'));
              // First <video> in the overlay tree is the local-self-view.
              const local = videos[0] as HTMLVideoElement | undefined;
              if (!local || !local.srcObject) return null;
              const stream = local.srcObject as MediaStream;
              const track = stream.getVideoTracks()[0];
              if (!track) return null;
              return { enabled: track.enabled, readyState: track.readyState };
            });
          },
          {
            message:
              "Hank's local video track should be live + enabled after camera-on",
            timeout: 15_000,
          }
        )
        .toEqual({ enabled: true, readyState: 'live' });

      // Carol's view of Hank: assert there's a <video> in her overlay
      // with non-zero videoWidth that ISN'T her own self-view.
      await expect
        .poll(
          async () => {
            return pair.b.page.evaluate(() => {
              const overlay = document.querySelector(
                '[data-testid="hangout-overlay"]'
              );
              if (!overlay) return 0;
              const videos = Array.from(
                overlay.querySelectorAll('video')
              ) as HTMLVideoElement[];
              // Skip the local self-view (first <video>) and look for any
              // remote <video> with a decoded frame.
              return videos
                .slice(1)
                .reduce(
                  (max, v) => Math.max(max, v.videoWidth || 0),
                  0
                );
            });
          },
          {
            message:
              "Carol's view of Hank should have a remote <video> with non-zero videoWidth",
            timeout: 15_000,
          }
        )
        .toBeGreaterThan(0);

      // Sanity: Carol's tile labels should still show Hank's display
      // name, not a UUID — guards against the same regression
      // no-uuid-labels.spec.ts covers, but specifically post-toggle.
      const carolTileNames = (await carolHangout.getRemoteTiles())
        .map((t) => t.name)
        .join(' ');
      expect(carolTileNames + ' ').toMatch(
        new RegExp(`${TEST_USERS.hank.name}|hank`, 'i')
      );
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
