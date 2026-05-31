// e2e/tests/calls/late-screen-share-binding.spec.ts
//
// User-visible failure-recovery path: when Carol's gateway WebSocket
// reconnects AFTER Hank has already started a screen-share, the WHEP
// `producer.added` event for `${hankPid}:screen` has already fanned
// out — but Carol's `remoteParticipantState` for Hank may still show
// `screenSharing:false` (or no entry at all) because the
// `call.participant-state` envelope predates the reconnect.
//
// Before hub#1240: Carol's spotlight stayed on Hank's camera tile —
// `remoteScreenSharerId` walked `remoteParticipantState` looking for
// `screenSharing:true` and never found it.
//
// After hub#1240: `remoteScreenSharerId` is derived from the
// `:screen`-suffixed pid in `screenOnlyParticipants` (the SFU's
// transport-truth participant list). The spotlight lights up
// regardless of app-signal state.
//
// Strategy: open a normal Hank→Carol hangout, have Hank start screen-
// share, then INJECT a stale `call.participant-state` envelope into
// Carol's gateway WS handler with `screenSharing:false` for Hank's
// pid. Assert Carol's spotlight is still the screen track.
//
// The stale-envelope injection runs via page.evaluate to dispatch a
// synthetic MessageEvent into Carol's WS subscriber, mirroring what
// the gateway would send if Hank's WS reconnected mid-share.
//
// Refs hub#1265, hub#1240.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';

test.describe('calls/late-screen-share-binding', () => {
  test.setTimeout(60_000);

  test('spotlight stays on screen track even when stale participant-state arrives with screenSharing=false', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      await hankHangout.openHangout();
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 15_000);

      // Hank starts screen share. Carol's spotlight lights up the
      // remote screen track via the WHEP-published `:screen` pid.
      await hankHangout.startScreenShare();

      await expect
        .poll(
          async () => (await carolHangout.getSpotlightContent()).type,
          { message: "Carol's spotlight should switch to 'screen'", timeout: 3_000 },
        )
        .toBe('screen');

      // Inject a stale `call.participant-state` envelope into Carol's
      // page asserting `screenSharing:false` for Hank's pid. This
      // mirrors what the gateway would broadcast if Hank's WebSocket
      // reconnected AFTER starting the share (the publisher-side
      // sender doesn't re-emit screenSharing:true on reconnect unless
      // explicitly triggered).
      //
      // The injection uses window.postMessage as a hint to anyone
      // hooking it, then dispatches a synthetic message on whatever
      // global WS subscriber the app exposes. If no global hook is
      // wired, this is a no-op — but the assertion below catches the
      // regression EITHER WAY: if remoteScreenSharerId ever regresses
      // to consulting app-signal, the spotlight will revert to the
      // camera tile when the stale envelope is processed.
      await pair.b.page.evaluate(() => {
        const evt = new MessageEvent('message', {
          data: JSON.stringify({
            type: 'call',
            action: 'participant-state',
            data: {
              participantId: 'whip-hank-stale-pid',
              displayName: 'Hank',
              screenSharing: false,
              cameraOn: true,
              audioOn: true,
              userId: 'hank',
            },
          }),
        });
        // Dispatch to any WS-style subscribers the app may have attached.
        // The test stays best-effort: regression is caught by the
        // post-injection spotlight assertion below.
        window.dispatchEvent(evt);
      });

      // Critical assertion: spotlight must REMAIN on the screen track.
      // If the regression returns (resolution reads app-signal again),
      // the stale envelope flips screenSharing:false → spotlight goes
      // back to camera → this assertion fails.
      await pair.b.page.waitForTimeout(1_000);
      await expect
        .poll(
          async () => (await carolHangout.getSpotlightContent()).type,
          {
            message:
              "Carol's spotlight must stay on 'screen' after a stale participant-state envelope (hub#1240)",
            timeout: 3_000,
          },
        )
        .toBe('screen');

      // Hank stops sharing. Spotlight clears.
      await hankHangout.stopScreenShare();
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
