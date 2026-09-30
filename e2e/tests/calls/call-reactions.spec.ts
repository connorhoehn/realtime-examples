// GATE (2026-08-25 reactions wave): Teams-style in-call reactions.
//
// hank and carol join a hangout. hank opens the reaction picker from the
// docked widget and sends 👍. Asserts:
//   1. LIVE: carol's client renders the floating emoji (reaction-float),
//      i.e. gateway ReactionService fan-out reached the other peer and
//      the overlay is mounted in the DOCKED layout tree (the tree trap).
//   2. CAPTURED: platform-api's call-reactions table has the row —
//      gateway onReaction → durable call:reaction.recorded → consumer —
//      queried via GET /api/video/reactions?lobbyName=..., with hank's
//      userId (identityResolver) and an ISO timestamp inside the call
//      window. This is the playback/transcript source of truth
//      ("Connor reacted with 👍" merges from these rows).

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';
import { mintDevJwt } from '../../fixtures/identity';

const PLATFORM_API = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';

interface CapturedReaction {
  reactionId: string;
  emoji: string;
  userId?: string | null;
  displayName?: string;
  at: string;
  lobbyName?: string;
}

test.describe('calls/call-reactions', () => {
  test.setTimeout(150_000);

  test('reaction fans out live and lands in the backend capture', async ({ browser }) => {
    const startedAt = Date.now();
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout(pair.b);
      await carol.acceptIncomingCall();
      await hank.waitForRemoteCount(1, 20_000);

      const lobbyName = await pair.a.page
        .locator('[data-testid="hangout-overlay"]')
        .first()
        .getAttribute('data-lobby-name');
      expect(lobbyName, 'overlay must expose data-lobby-name').toBeTruthy();

      // hank sends 👍 from the docked control row.
      await pair.a.page.locator('[data-testid="reaction-picker-open"]').first().click();
      await pair.a.page
        .locator('[data-testid="reaction-option-thumbs-up"]')
        .first()
        .click();

      // 1. Live fan-out: the floating emoji shows on BOTH clients (own
      //    echo on hank; broadcast on carol). 3s float lifetime — assert
      //    quickly.
      await expect(
        pair.a.page.locator('[data-testid="reaction-float"]').first(),
        'sender never saw their own floating reaction',
      ).toBeVisible({ timeout: 5_000 });
      await expect(
        pair.b.page.locator('[data-testid="reaction-float"]').first(),
        'peer never received the reaction broadcast',
      ).toBeVisible({ timeout: 10_000 });

      // 2. Durable capture: poll the platform-api query API. The pair
      //    fixture mints isolated identities — assert against ITS userId,
      //    not a hardcoded dev-hank.
      const { idToken } = mintDevJwt('hank');
      const expectedUserId = pair.a.userId;
      const deadline = Date.now() + 30_000;
      let row: CapturedReaction | null = null;
      while (Date.now() < deadline && !row) {
        const r = await fetch(
          `${PLATFORM_API}/api/video/reactions?lobbyName=${encodeURIComponent(lobbyName!)}`,
          { headers: { Authorization: `Bearer ${idToken}` } },
        );
        if (r.ok) {
          const body = (await r.json()) as { reactions?: CapturedReaction[] };
          row =
            (body.reactions ?? []).find(
              (x) => x.emoji === '👍' && Date.parse(x.at) >= startedAt - 5_000,
            ) ?? null;
        }
        if (!row) await new Promise((resolve) => setTimeout(resolve, 1_500));
      }

      expect(
        row,
        'reaction never reached the call-reactions capture (gateway durable ' +
          'publish → MQ → platform-api consumer)',
      ).toBeTruthy();
      // Identity: the gateway identityResolver must attribute the reaction
      // to hank's real userId — this is what makes the transcript line
      // "Hank reacted with 👍" possible.
      expect(row!.userId).toBe(expectedUserId);
      expect(Date.parse(row!.at)).toBeGreaterThan(startedAt - 5_000);
      expect(Date.parse(row!.at)).toBeLessThan(Date.now() + 5_000);
    } finally {
      await pair.disposeAll();
    }
  });
});
