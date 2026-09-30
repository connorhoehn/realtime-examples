// e2e/tests/calls/presence-call-feedback.spec.ts
//
// UX audit 2026-08-24, finding 3 — caller-side feedback for presence-
// list calls.
//
// Root cause being gated: a STALE "target is in a call" entry (its
// `inCall:false` counterpart is lost whenever the peer crashes) made
// callUser() silently take the join-in-progress path — targetUserIds=[]
// → no CallingStatusPill, no invite ever sent, no ring on the callee,
// and nothing to decline. The fix verifies the recorded lobby via the
// `status` query first and falls back to a real targeted ring when the
// call is dead.
//
// Gates:
//   1. With a stale in-call marker seeded for Carol, Hank's call from
//      their DM header (which reads "Join the call") still SENDS a real invite (Carol's toast appears, and
//      it's the TARGETED toast — distinct testid, finding 5) and shows
//      the caller the `calling-pill` while ringing.
//   2. Carol declines from the toast → Hank gets a visible "declined"
//      toast and his overlay closes.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { drainIncomingCallToasts } from '../../fixtures/lifecycle-helpers';
import { Hangout, dmLobbyName } from '../../page-objects';
import { WsClient } from '../../clients/wsClient';

test.describe('calls/presence-call-feedback', () => {
  test.setTimeout(90_000);

  test('stale in-call marker: presence-list call still rings, shows the pill, and surfaces decline', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });
    let ghost: WsClient | null = null;

    try {
      // Leftover invites from identity reuse would sit at Carol's toast
      // head and shadow OUR invite — drain first.
      await drainIncomingCallToasts(pair.b.page);

      // --- Seed the stale state ---------------------------------------
      // A ghost tab of Carol's broadcasts "I'm in a call" for a lobby
      // that will be dead by the time Hank calls — exactly what a
      // crashed call leaves behind (the inCall:false never arrives).
      // Hank is looking at his DM with Carol before the stale state lands
      // (a navigation after it would start from a fresh roster).
      const hank = new Hangout(pair.a.page);
      await hank.openDm(pair.b);

      ghost = await WsClient.connectAs({ userName: 'carol' });
      // The stale call is in Hank and Carol's own DM lobby — the one the
      // DM header would "join" — so the stale marker shows exactly where
      // Hank is about to call from.
      const ghostLobby = dmLobbyName(pair.a, pair.b);
      ghost.send('call', 'user-status', {
        callId: `${ghostLobby}-ghost-${Date.now()}`,
        lobbyName: ghostLobby,
        userId: TEST_USERS.carol.userId,
        callerId: TEST_USERS.carol.userId,
        inCall: true,
      });

      // Hank's view reflects the (stale) in-call state — proves the seed
      // landed before we click. The presence row's "In a call" badge is
      // gone; today the DM header offers "Join the call" and the DM's rail
      // row wears LIVE.
      await pair.a.page.waitForFunction(
        () => /join/i.test(document.querySelector('[data-testid="dm-thread-video-call"]')?.getAttribute('aria-label') ?? ''),
        undefined,
        { timeout: 8_000 },
      );
      // The row's own LIVE badge, not a text match: the row's preview is the
      // last message, and an earlier call's card ("… started a call") runs
      // into the badge as "callLive", which /\blive\b/ does not match.
      await expect(
        pair.a.page
          .locator('li', { has: pair.a.page.getByTestId(`dm-rail-list-row-menu-chat:${ghostLobby}`) })
          .getByTestId('conversation-row')
          .getByTestId('conversation-live'),
      ).toBeVisible({ timeout: 8_000 });

      // The ghost dies → the lobby has no live members. The marker
      // stays (that's the bug's precondition).
      await ghost.close();
      ghost = null;
      await pair.a.page.waitForTimeout(500);

      // --- 1. Hank calls Carol from the DM header ----------------------
      await hank.startVideoButton.click();

      // GATE: the caller sees "Calling…" feedback while ringing (the
      // floating chrome's pill, or the shelf's calling phase).
      const pill = pair.a.page.locator(
        '[data-testid="calling-pill"], [data-testid="call-dock"][data-phase="calling"]',
      ).first();
      await expect(pill).toBeVisible({ timeout: 25_000 });

      // GATE: a real invite reached Carol — and it's the TARGETED toast
      // (distinct testid, finding 5).
      const invite = pair.b.page.locator('[data-testid="incoming-call-invite-toast"]');
      await expect(invite).toBeVisible({ timeout: 10_000 });

      // --- 2. Carol declines → Hank sees it ---------------------------
      await pair.b.page.locator('[data-testid="incoming-call-dismiss"]').first().click();

      // GATE: visible declined outcome for the caller…
      await expect(
        pair.a.page.getByText(/declined/i).first(),
      ).toBeVisible({ timeout: 8_000 });
      // …and the pending call surface tears down.
      await expect(
        pair.a.page.locator('[data-testid="hangout-overlay"]'),
      ).toHaveCount(0, { timeout: 10_000 });
    } finally {
      try { await ghost?.close(); } catch { /* ignore */ }
      for (const u of [pair.a, pair.b]) {
        try { await new Hangout(u.page).hangUp(); } catch { /* ignore */ }
      }
      await pair.disposeAll();
    }
  });
});
