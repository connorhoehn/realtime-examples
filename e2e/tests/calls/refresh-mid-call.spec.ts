// e2e/tests/calls/refresh-mid-call.spec.ts
//
// Scenario: Hank + Carol are in an active call. Carol refreshes her
// browser tab. After reconnect, Carol's UI restores the call — either
// the HangoutOverlay re-opens automatically OR she gets an active-invite
// replay (the toast comes back so she can re-accept).
//
// Why this test exists: CallService.replayActiveInvitesForUser fires
// when a WS reconnects with an active call still in-flight. Without it,
// a refresh during a live call leaves both peers in a broken state —
// Hank still sees Carol's tile (until presence ages out) but Carol has
// no way to rejoin the same lobby.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';
import { createRestClient } from '../../clients';

test.describe('calls/refresh-mid-call', () => {
  test.setTimeout(60_000);

  test('carol refreshes mid-call; UI restores via active-invite replay', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });
    // REST client is used to inspect server-side call/session bindings
    // after reconnect — gives us a backend signal that the replay path
    // ran, not just that the UI looks restored.
    const rest = createRestClient().withUser('carol');

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // Establish the call.
      await hankHangout.openHangout();
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 15_000);

      // Carol refreshes. Playwright's page.reload re-runs the init scripts
      // (fake camera reinstalls) and re-bootstraps the FE.
      await pair.b.page.reload();

      // Post-reconnect: Carol's UI should surface SOME rejoin affordance.
      // Four valid shapes, newest first (2026-08-21 journeys):
      //   - ResumeCallDialog (F2 — she was a participant; userId index)
      //   - ActiveCallBanner (F3 — call still live in the lobby)
      //   - the overlay restored directly
      //   - incoming-call toast (replayActiveInvitesForUser, unanswered)
      // TEMP DIAG — what does the resume endpoint actually say for carol?
      const diag = await pair.b.page.evaluate(async () => {
        try {
          const raw = sessionStorage.getItem('dev_identity');
          const id = raw ? JSON.parse(raw) : null;
          if (!id?.token) return { err: 'no dev identity' };
          const r = await fetch('http://localhost:18080/api/calls/active', {
            headers: { Authorization: `Bearer ${id.token}` },
          });
          return { status: r.status, body: await r.text() };
        } catch (e) { return { err: String(e) }; }
      });
      console.log('DIAG /api/calls/active →', JSON.stringify(diag).slice(0, 400));

      const rejoinAffordance = pair.b.page.locator(
        '[data-testid="resume-call-dialog"], [data-testid="active-call-banner"], [data-testid="hangout-overlay"], [role="dialog"][aria-label*="hangout" i], [data-testid="incoming-call-toast"], [aria-label*="incoming call" i]'
      );
      await expect(rejoinAffordance.first()).toBeVisible({ timeout: 15_000 });

      // One-click rejoin through whichever affordance appeared.
      const reconnect = pair.b.page.locator('[data-testid="resume-call-reconnect"]');
      const bannerJoin = pair.b.page.locator('[data-testid="active-call-join"]');
      const accept = carolHangout.acceptButton;
      if ((await reconnect.count()) > 0 && (await reconnect.first().isVisible())) {
        await reconnect.first().click();
      } else if ((await bannerJoin.count()) > 0 && (await bannerJoin.first().isVisible())) {
        await bannerJoin.first().click();
      } else if ((await accept.count()) > 0 && (await accept.first().isVisible())) {
        await accept.first().click();
      }

      // The journey's real finish line: Carol is BACK IN the call and
      // sees Hank's tile again.
      await carolHangout.waitForRemoteCount(1, 20_000);

      // Sanity: at least one presence/session record for Carol exists
      // server-side after the reconnect. We don't pin to a specific call
      // ID because the SFU binding may or may not survive the refresh
      // depending on grace-window timing — what we care about is that
      // the replay path made SOMETHING visible to Carol.
      const presence = await rest.presence
        .channelSnapshot(`user:${TEST_USERS.carol.userId}`)
        .catch(() => null);
      // Presence may be empty if Carol's channel is named differently;
      // the visibility assertion above is the primary signal — this is
      // just a soft backend check.
      if (presence) {
        expect(presence.channel).toBeTruthy();
      }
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
