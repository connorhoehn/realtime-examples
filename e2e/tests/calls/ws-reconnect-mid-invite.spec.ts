// e2e/tests/calls/ws-reconnect-mid-invite.spec.ts
//
// Regression for the "invite lost mid-flight" failure: when bob's WS
// drops between the invite being sent by hank and reaching bob's
// browser, the gateway must replay the invite on bob's reconnect (driven
// by CallService.replayActiveInvitesForUser keyed off
// activeInvitesByUserId).
//
// Scenario:
//   1. Bob's page is open with a live WS (browser context).
//   2. Hank sends `call.invite` targeting bob via WsClient.
//   3. Mid-flight (250ms after invite send), we forcibly close bob's WS
//      via the dev-only `window.__wsForTest.close(4000)` shim.
//   4. The frontend's wrapper auto-reconnects (lib max-retries = 5 with
//      exponential-ish back-off, ~1-3s to first retry).
//   5. Within 10s, the [data-testid="incoming-call-toast"] must mount
//      with the original callId.
//
// If __wsForTest isn't present we skip with an explanatory message —
// some dev environments build without import.meta.env.DEV=true (e.g.
// preview builds), and the shim is intentionally absent in prod.

import { expect, test } from '@playwright/test';
import { TEST_USERS } from '../../fixtures';
import { createUser } from '../../fixtures';
import { WsClient } from '../../clients';
import {
  killWsForTest,
  waitForIncomingToast,
} from '../../fixtures/lifecycle-helpers';

test.describe('calls/ws-reconnect-mid-invite', () => {
  test.setTimeout(90_000);

  test("bob's invite is delivered after a mid-flight WS reconnect", async ({
    browser,
  }) => {
    const bob = await createUser(browser, { as: 'bob' });
    const hankWs = await WsClient.connectAs({ userName: 'hank' });

    let inviteFinalState: { callId: string; lobbyName: string } | null = null;
    try {
      // Pre-flight: confirm the __wsForTest shim is wired before
      // bothering with the rest of the dance.
      const shimReady = await bob.page.evaluate(() => {
        return !!(
          (window as unknown as { __wsForTest?: { close: (c?: number) => void } })
            .__wsForTest &&
          typeof (
            window as unknown as { __wsForTest?: { close: (c?: number) => void } }
          ).__wsForTest!.close === 'function'
        );
      });
      test.skip(
        !shimReady,
        'window.__wsForTest is not exposed (likely import.meta.env.DEV=false in this build). ' +
          'Add the shim or run via Vite dev (npm run dev).',
      );

      const lobbyName = `dm:hank-bob-reconnect-${Date.now()}`;
      const callId = `${lobbyName}-${Date.now()}`;
      inviteFinalState = { callId, lobbyName };

      hankWs.call.invite({
        callId,
        lobbyName,
        targetUserIds: [TEST_USERS.bob.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });

      // Kill bob's WS shortly after the invite — 200ms is long enough
      // for the gateway to process the invite (and stash in
      // activeInvitesByUserId), short enough that we win the race vs
      // the FE flushing the toast.
      await bob.page.waitForTimeout(200);
      const killed = await killWsForTest(bob.page, 4000);
      expect(killed, 'killWsForTest should have invoked the shim').toBe(true);

      // The wrapper hook will reconnect on its own — wait for the toast
      // to surface after the new WS handshake + invite replay.
      const toast = await waitForIncomingToast(bob.page, {
        callId,
        callerId: TEST_USERS.hank.userId,
        timeoutMs: 15_000,
      });
      expect(toast.callId).toBe(callId);
    } finally {
      if (inviteFinalState) {
        try { hankWs.call.end(inviteFinalState); } catch { /* ignore */ }
      }
      await hankWs.close();
      await bob.dispose();
    }
  });
});
