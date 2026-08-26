// e2e/tests/calls/call-ended-notice.spec.ts
//
// GATE: a 1:1 call ends VISIBLY.
//
// UX audit 2026-08-25: "Carol hangs up and Hank's widget vanishes with
// no 'Carol left', no 'Call ended' — the page just returns to normal."
// Departure detection was never the problem (626-891ms, excellent); the
// product simply never said anything. A conversation ending is an event
// and deserves a receipt.
//
// Two things are asserted, in order, because they are two different
// promises: the survivor is told WHO left while the call is still up,
// and then told the call is OVER once nobody else is in it.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { drainIncomingCallToasts } from '../../fixtures/lifecycle-helpers';
import { Hangout } from '../../page-objects';

test.describe('calls/call-ended-notice', () => {
  test.setTimeout(120_000);

  test('when the only other person hangs up, the survivor is told', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });

    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await drainIncomingCallToasts(pair.b.page).catch(() => 0);

      const callBtn = pair.a.page.locator(`[data-testid="presence-call-${pair.b.userId}"]`);
      await callBtn.waitFor({ state: 'visible', timeout: 25_000 });
      await callBtn.click();
      await carol.acceptIncomingCall();
      await hank.waitForRemoteCount(1, 25_000);

      await carol.hangUpOrThrow();

      // Who left.
      await expect(pair.a.page.getByText(/Carol Johnson left the call/i).first())
        .toBeVisible({ timeout: 15_000 });

      // And that the call is over — an explicit terminal surface, not a
      // widget that simply stops existing.
      const notice = pair.a.page.locator('[data-testid="call-ended-notice"]');
      await expect(notice).toBeVisible({ timeout: 15_000 });
      await expect(notice).toHaveAttribute('data-reason', 'hung-up');
      await expect(notice).toContainText(/Call ended/i);

      // It's dismissible, and dismissing it doesn't leave a stuck widget.
      await pair.a.page.locator('[data-testid="call-ended-notice-dismiss"]').click();
      await expect(notice).toHaveCount(0);
      expect(
        await pair.a.page.evaluate(
          () => !!document.querySelector('[data-testid="hangout-overlay"]'),
        ),
      ).toBe(false);
    } finally {
      await pair.disposeAll();
    }
  });
});
