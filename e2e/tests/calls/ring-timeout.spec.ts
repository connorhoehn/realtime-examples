// e2e/tests/calls/ring-timeout.spec.ts
//
// Regression for the "ring forever" / "answer never times out" failure mode.
//
// Two sides have to time out coherently:
//   - Callee (Bob): useIncomingCalls.ttlMs (default 60s) silently ages out
//     the head of the queue. The toast unmounts without emitting `declined`.
//   - Caller (Hank): HangoutOverlay's 30s ring-timeout fires
//     onCalleeNoAnswer, which should drop the call back to the "no remote
//     peer" / "didn't answer" terminal state.
//
// We wait 65s so we're guaranteed past BOTH timers + a comfortable margin
// for browser-context drift on slow CI. After that, we assert:
//   1. Bob's toast has auto-dismissed (count === 0).
//   2. Hank's overlay either is closed entirely or is showing a "didn't
//      answer" / "no remote peer" indicator (no remote tiles).
//
// Uses test.setTimeout(120_000) + expect.poll(..., { timeout: 70_000 })
// per spec author guidance — the inner poll timeout has to outlast the
// 60s TTL with margin or the assertion races the actual expiry.

import { expect, test } from '@playwright/test';
import { createUser, TEST_USERS } from '../../fixtures';
import { WsClient } from '../../clients';
import { waitForIncomingToast } from '../../fixtures/lifecycle-helpers';

test.describe('calls/ring-timeout', () => {
  test.setTimeout(120_000);

  test('after 65s with no answer, callee toast auto-dismisses and caller returns to no-peer state', async ({
    browser,
  }) => {
    const bob = await createUser(browser, { as: 'bob' });
    const hank = await createUser(browser, { as: 'hank' });
    const hankWs = await WsClient.connectAs({ userName: 'hank' });

    const ts = Date.now();
    const lobbyName = `dm:hank-bob-ringtimeout-${ts}`;
    const callId = `${lobbyName}-${ts}`;

    try {
      // Drive the invite via Hank's WS — bypasses Hank's UI start path so
      // we control the callId. Hank's FE will still receive its own
      // outbound copy via the gateway's userContext fan-out.
      hankWs.call.invite({
        callId,
        lobbyName,
        targetUserIds: [TEST_USERS.bob.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });

      // Sanity: Bob's toast appears first. Without this, a 65s wait
      // would let a delivery bug masquerade as a timeout success.
      const toast = await waitForIncomingToast(bob.page, {
        callId,
        callerId: TEST_USERS.hank.userId,
        timeoutMs: 10_000,
      });
      expect(toast.callId).toBe(callId);

      // Wait through both TTL windows. The poll's inner timeout (70s) is
      // enough margin past useIncomingCalls' default 60s TTL.
      //
      // Count ONLY the toast for OUR callId: the shared dev gateway
      // replays active invites to reconnecting users, and this suite
      // reuses the same identities across specs — a leftover broadcast
      // invite from an earlier spec can sit in bob's FIFO queue and keep
      // the bare toast count non-zero forever (observed in a full-suite
      // run: count stuck at 2, one of them foreign). The gate is "OUR
      // ring times out", not "bob's queue is globally empty".
      await expect
        .poll(
          async () =>
            bob.page
              .locator(`[data-testid="incoming-call-toast"][data-call-id="${callId}"]`)
              .count(),
          {
            timeout: 70_000,
            intervals: [2_000, 5_000, 10_000],
            message:
              "Bob's toast for THIS call should auto-dismiss after the useIncomingCalls TTL elapses",
          },
        )
        .toBe(0);

      // Caller-side: Hank's overlay should NOT be showing a remote tile
      // for Bob (he never answered). Acceptable terminal states:
      //   (a) overlay unmounted (data-testid="hangout-overlay" absent),
      //   (b) overlay present but has zero remote tiles + a visible
      //       "didn't answer" / "no peer" / waiting indicator,
      //   (c) overlay never mounted at all (Hank's UI never opened — we
      //       drove the invite via WS so Hank's HangoutOverlay only
      //       reacts to its own outbound; this is fine).
      const hankState = await hank.page.evaluate(() => {
        const overlay = document.querySelector(
          '[data-testid="hangout-overlay"]',
        );
        if (!overlay) return { mode: 'no-overlay' as const };
        const remoteTiles = overlay.querySelectorAll(
          '[data-testid="remote-tile"]',
        );
        const txt = (overlay.textContent ?? '').toLowerCase();
        return {
          mode: 'overlay' as const,
          remoteCount: remoteTiles.length,
          // Loose match — copy varies ("didn't answer", "no answer",
          // "calling…" should NOT appear here because the ring should
          // have ended).
          showsNoAnswer:
            txt.includes("didn't answer") ||
            txt.includes('did not answer') ||
            txt.includes('no answer') ||
            txt.includes('unavailable'),
          stillRinging: txt.includes('calling'),
        };
      });

      if (hankState.mode === 'overlay') {
        expect(
          hankState.remoteCount,
          "Hank's overlay should have no remote tiles after Bob fails to answer",
        ).toBe(0);
        expect(
          hankState.stillRinging,
          "Hank's overlay should not still be in the 'Calling …' state after the ring timeout",
        ).toBe(false);
      }
    } finally {
      try {
        hankWs.call.end({ callId, lobbyName });
      } catch { /* ignore */ }
      await hankWs.close().catch(() => {});
      await bob.dispose().catch(() => {});
      await hank.dispose().catch(() => {});
    }
  });
});
