// e2e/tests/calls/active-call-discovery.spec.ts
//
// F3 journey (2026-08-21): a user who connects AFTER a broadcast call
// started was never invited (broadcast invites only reach users online
// at ring time, and broadcast invites have no per-user replay entry).
// The gateway's `status` query verb + ActiveCallDiscoveryController
// close that gap: on connect, the app asks "is there a call in
// global-hangout?" and surfaces ui-components' ActiveCallBanner with a
// one-click Join.
//
// Scenario: Hank opens a broadcast hangout, Carol accepts. THEN Alice
// signs in. Alice sees the active-call banner (never having been rung),
// clicks Join, and lands in the call seeing both peers. A second pass
// checks "Not now" dismisses for that callId without re-surfacing.

import { expect, test } from '@playwright/test';
import { createUser, createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';

test.describe('calls/active-call-discovery', () => {
  test.setTimeout(90_000);

  test('alice connects after the call starts, discovers it via the banner, joins', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });
    let alice: Awaited<ReturnType<typeof createUser>> | null = null;

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // Hank opens the broadcast hangout; Carol accepts the ring.
      await hankHangout.openSharedHangout();
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 20_000);

      // Alice arrives late — no invite ever reached her.
      alice = await createUser(browser, { as: 'alice' });

      // Discovery: the banner surfaces without any ring.
      const banner = alice.page.locator('[data-testid="active-call-banner"]');
      await expect(banner).toBeVisible({ timeout: 15_000 });
      await expect(banner).toHaveAttribute('data-lobby-name', 'global-hangout');
      // The call has ≥2 people in it.
      const countText = await alice.page
        .locator('[data-testid="active-call-count"]')
        .innerText();
      expect(countText).toMatch(/[2-9] people in call/);

      // One-click join lands Alice in the call with both peers visible.
      await alice.page.locator('[data-testid="active-call-join"]').click();
      const aliceHangout = new Hangout(alice.page);
      await expect(aliceHangout.overlay).toBeVisible({ timeout: 10_000 });
      await aliceHangout.waitForRemoteCount(2, 20_000);

      // Banner is gone while in the call.
      await expect(banner).toBeHidden();
    } finally {
      await Promise.allSettled([
        alice?.dispose() ?? Promise.resolve(),
        pair.disposeAll(),
      ]);
    }
  });

  test('"Not now" dismisses the banner for this callId', async ({ browser }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });
    let alice: Awaited<ReturnType<typeof createUser>> | null = null;

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);
      await hankHangout.openSharedHangout();
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 20_000);

      alice = await createUser(browser, { as: 'alice' });
      const banner = alice.page.locator('[data-testid="active-call-banner"]');
      await expect(banner).toBeVisible({ timeout: 15_000 });

      await alice.page.locator('[data-testid="active-call-dismiss"]').click();
      await expect(banner).toBeHidden();

      // The debounced re-query (triggered by ongoing user-status
      // traffic) must NOT resurrect a dismissed callId.
      await alice.page.waitForTimeout(4_000);
      await expect(banner).toBeHidden();
    } finally {
      await Promise.allSettled([
        alice?.dispose() ?? Promise.resolve(),
        pair.disposeAll(),
      ]);
    }
  });
});
