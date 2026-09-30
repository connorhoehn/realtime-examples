// e2e/tests/calls/call-presence-indicator.spec.ts
//
// Scenario: a call is running and someone who is NOT on it opens the
// app. Operator ask (2026-08-23): "there should also be some type of
// avatar or icon to show how many people are on a call/room."
//
// Rooms already answered this per row. Ad-hoc calls — global-hangout and
// dm: lobbies — had no signal at all, so unless you were rung you could
// not tell a call was happening.
//
// Bob arrives AFTER the call is up, which is the case that used to fail
// even once the chip existed: membership was learned only from live
// user-status frames, and a tab that connects later missed every one of
// them. The chip now also seeds from the active-call discovery reply.

import { expect, test } from '@playwright/test';
import { createUser, createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';

test.describe('calls/call-presence-indicator', () => {
  test.setTimeout(90_000);

  test('a late arrival sees how many people are on the call', async ({ browser }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });
    let bob: Awaited<ReturnType<typeof createUser>> | null = null;

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      await hankHangout.openSharedHangout();
      await carolHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 20_000);

      bob = await createUser(browser, { as: 'bob' });
      const chip = bob.page.locator('[data-testid="call-presence-indicator"]');

      // Discovery is a query/reply on connect, so give it a beat.
      await expect(chip).toBeVisible({ timeout: 15_000 });
      await expect(chip).toHaveAttribute('data-participant-count', '2');

      // Clicking joins that call rather than starting a new one.
      await chip.click();
      const bobHangout = new Hangout(bob.page);
      await bobHangout.waitForRemoteCount(2, 25_000);

      const names = (await bobHangout.getRemoteTiles()).map((t) => t.name).join(' ');
      expect(names).toContain(TEST_USERS.hank.name);
      expect(names).toContain(TEST_USERS.carol.name);

      // Once he's in the call himself, the chip stands down — the call
      // window is the affordance now.
      await expect(chip).toHaveCount(0);
    } finally {
      await pair.disposeAll();
      await bob?.dispose();
    }
  });
});
