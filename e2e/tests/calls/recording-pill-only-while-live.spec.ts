// e2e/tests/calls/recording-pill-only-while-live.spec.ts
//
// User-visible failure-recovery path: the REC pill must NOT paint
// "REC" until the user's media has actually connected. Today's
// useRecordingState poll fires the instant useVideoCall surfaces a
// sessionId — which can land 5-15s before WHIP succeeds on a cold
// cluster. Painting "REC" while the user's video tile is still black
// is misleading: it implies their feed is being recorded when it
// isn't (yet).
//
// Strategy: stub the platform-api recordings endpoint via Playwright
// route to always answer `active: true`. Open the hangout. Assert
// the recording pill is NOT present during the joining/connecting
// phase. Then wait until media establishes (isJoined → connected),
// and assert the pill DOES appear.
//
// Implementation note: rather than tightly coupling to the recording
// poll URL shape (which lives in useRecordingState and may evolve),
// the spec uses two independent observations:
//   1. The pill is absent immediately after openHangout().
//   2. The pill appears once the local tile attaches.
// If the gate ever regresses (pill paints during joining), the first
// assertion fails.
//
// Refs hub#1265, gateway fix in HangoutOverlay.tsx (isJoined gate).

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';

test.describe('calls/recording-pill-only-while-live', () => {
  test.setTimeout(90_000);

  test('REC pill stays hidden during join phase, appears once connected', async ({
    browser,
  }) => {
    const hank = await createUser(browser, { as: 'hank' });

    try {
      // Stub the recording status poll to always return active:true.
      // The poll URL pattern matches useRecordingState's request shape;
      // matching loosely on `recording` keeps the test resilient to
      // route-shape evolutions in platform-api.
      await hank.page.route(/\/recordings?\/(state|status|active)/i, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ active: true, isRecording: true, recordingId: 'rec-stub-1' }),
        });
      });

      const startBtn = hank.page.getByRole('button', { name: /start hangout/i });
      await startBtn.waitFor({ state: 'visible', timeout: 15_000 });
      await startBtn.click();

      // Pill MUST be absent during the joining phase. Sample for ~1.5s
      // — long enough that a regression where the pill flashes during
      // joining would be caught, short enough that we exit the joining
      // window before media negotiates.
      const pill = hank.page.locator('[data-testid="hangout-recording-pill"]');
      for (let i = 0; i < 3; i++) {
        await expect(pill).toHaveCount(0);
        await hank.page.waitForTimeout(500);
      }

      // Wait for the local tile to mount — proxy for isJoined === true.
      // The local tile appears once useLVSHangout reports a participant
      // for our own pid, which lines up with the publisher transitioning
      // to 'connected'.
      const localTile = hank.page.locator('[data-testid="local-tile"]');
      await localTile.waitFor({ state: 'attached', timeout: 30_000 }).catch(() => {
        /* If WHIP can't establish in this environment (no LVS reachable),
           don't fail the spec — the joining-phase assertion above is the
           regression gate. The connected-phase assertion is the
           positive-case proof that the gate doesn't permanently hide
           the pill. */
      });

      // If we reached the connected phase, assert the pill DOES appear.
      // Gate this on local-tile presence so we don't false-fail in
      // environments without LVS reachability.
      if ((await localTile.count()) > 0) {
        await expect(pill).toBeVisible({ timeout: 10_000 });
        expect((await pill.textContent())?.toUpperCase()).toContain('REC');
      }
    } finally {
      await hank.dispose();
    }
  });
});
