// e2e/tests/calls/invite-queue-fifo.spec.ts
//
// Regression for useIncomingCalls' FIFO queue behavior. Before the fix,
// a second invite arriving while a first toast was still up would silently
// REPLACE the first — caller A would think Bob was still being rung but
// the banner had already swapped to caller B's invite. The fix in
// useIncomingCalls.ts:51 promoted the state from a single `current` to a
// FIFO `queue`, where `current = queue[0]` and dismiss/accept calls
// `queue.shift()` so the next pending invite auto-promotes.
//
// Sequence under test:
//   1. Hank invites Bob (call A). Toast shows data-call-id=A.
//   2. Alice invites Bob (call B) while A is still up. Toast STILL shows A.
//   3. Bob dismisses A. Toast now shows B.
//   4. Bob dismisses B. No toast.

import { expect, test } from '@playwright/test';
import { createUser, TEST_USERS } from '../../fixtures';
import { WsClient } from '../../clients';
import { waitForIncomingToast } from '../../fixtures/lifecycle-helpers';

test.describe('calls/invite-queue-fifo', () => {
  test.setTimeout(90_000);

  test('two-deep invite queue is FIFO (A first, B second, dismissals advance head)', async ({
    browser,
  }) => {
    const bob = await createUser(browser, { as: 'bob' });
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const aliceWs = await WsClient.connectAs({ userName: 'alice' });

    const ts = Date.now();
    const lobbyA = `dm:hank-bob-fifo-A-${ts}`;
    const lobbyB = `dm:alice-bob-fifo-B-${ts}`;
    const callIdA = `${lobbyA}-${ts}`;
    const callIdB = `${lobbyB}-${ts + 1}`;
    let endedA = false;
    let endedB = false;

    try {
      // 1. Hank invites Bob (call A).
      hankWs.call.invite({
        callId: callIdA,
        lobbyName: lobbyA,
        targetUserIds: [TEST_USERS.bob.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });

      const toastA = await waitForIncomingToast(bob.page, {
        callId: callIdA,
        callerId: TEST_USERS.hank.userId,
        timeoutMs: 5_000,
      });
      expect(toastA.callId).toBe(callIdA);
      expect(toastA.callerId).toBe(TEST_USERS.hank.userId);

      // 2. Alice invites Bob (call B) while A is still up. The queue
      //    should append B but `current` (the rendered toast) must stay
      //    on A. We wait briefly for the WS to arrive + hook to process.
      aliceWs.call.invite({
        callId: callIdB,
        lobbyName: lobbyB,
        targetUserIds: [TEST_USERS.bob.userId],
        callerId: TEST_USERS.alice.userId,
        callerName: TEST_USERS.alice.name,
      });

      // Settle. 1s is generous — the FE typically processes the WS
      // message in <100ms but we want to be confident the QUEUED hook
      // path ran before we assert.
      await bob.page.waitForTimeout(1_000);

      // Toast head must STILL be A (FIFO — B is queued behind it).
      const stillA = await bob.page
        .locator('[data-testid="incoming-call-toast"]')
        .first()
        .getAttribute('data-call-id');
      expect(
        stillA,
        `FIFO violated: after Alice's invite (B) arrived, the toast head ` +
          `should still be call A (${callIdA}), got ${stillA}`,
      ).toBe(callIdA);

      // 3. Bob dismisses A (clicks the toast's dismiss/decline control).
      //    We use the canonical Reject/Decline buttons exposed by the
      //    underlying CallStartedBanner. The hook's `dismiss` shifts the
      //    queue → B auto-promotes.
      const dismissA = bob.page
        .locator('[data-testid="incoming-call-toast"]')
        .first()
        .getByRole('button', { name: /(decline|dismiss|reject|ignore|no thanks)/i })
        .first();
      await expect(dismissA).toBeVisible({ timeout: 5_000 });
      await dismissA.click();
      // The dismiss emits a `call.declined` envelope back to Hank — flag
      // so cleanup doesn't double-end-call A and trip the gateway log.
      endedA = true;

      // Toast head should now be B.
      await expect
        .poll(
          async () =>
            bob.page
              .locator('[data-testid="incoming-call-toast"]')
              .first()
              .getAttribute('data-call-id'),
          {
            timeout: 5_000,
            message: 'After dismissing A, toast should advance to call B',
          },
        )
        .toBe(callIdB);

      const headerB = await bob.page
        .locator('[data-testid="incoming-call-toast"]')
        .first()
        .getAttribute('data-caller-id');
      expect(headerB).toBe(TEST_USERS.alice.userId);

      // 4. Bob dismisses B. No toast should remain.
      const dismissB = bob.page
        .locator('[data-testid="incoming-call-toast"]')
        .first()
        .getByRole('button', { name: /(decline|dismiss|reject|ignore|no thanks)/i })
        .first();
      await expect(dismissB).toBeVisible({ timeout: 5_000 });
      await dismissB.click();
      endedB = true;

      await expect(
        bob.page.locator('[data-testid="incoming-call-toast"]'),
      ).toHaveCount(0, { timeout: 5_000 });
    } finally {
      // Best-effort end — declined is enough but explicit end avoids
      // dangling activeInvitesByUserId entries on the gateway.
      try {
        if (!endedA) hankWs.call.end({ callId: callIdA, lobbyName: lobbyA });
      } catch { /* ignore */ }
      try {
        if (!endedB) aliceWs.call.end({ callId: callIdB, lobbyName: lobbyB });
      } catch { /* ignore */ }
      await hankWs.close().catch(() => {});
      await aliceWs.close().catch(() => {});
      await bob.dispose().catch(() => {});
    }
  });
});
