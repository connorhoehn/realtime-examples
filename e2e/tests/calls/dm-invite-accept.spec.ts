// e2e/tests/calls/dm-invite-accept.spec.ts
//
// Scenario: Hank DMs Carol via the hangout overlay. Carol sees the
// incoming-call toast, joins, and both peers render real display names
// while the SFU shows two participants with active audio + video
// producers. Asserts the full caller → callee accept path end-to-end:
//   1. Outbound `call.invite` from Hank reaches Carol's WS within 3s.
//   2. Carol's UI surfaces the toast and accept clears Hank's "Calling…" pill.
//   3. Both tiles use display names from the dev JWT (Hank Anderson / Carol
//      Johnson), not the raw `dev-hank` / `dev-carol` sub.
//   4. SFU has 2 participants in the lobby with one audio + one video producer
//      each (4 producers total).

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';
import { SfuVerifier } from '../../verifiers';

test.describe('calls/dm-invite-accept', () => {
  test.setTimeout(60_000);

  test('hank invites carol, both join with display names + active SFU producers', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    const lobbyName = `dm:${[TEST_USERS.hank.userId, TEST_USERS.carol.userId]
      .sort()
      .join('|')}`;
    const sfu = new SfuVerifier();

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // 1. Hank opens the hangout overlay (DM call to Carol).
      await hankHangout.openHangout(lobbyName);

      // 2. Carol's incoming-call toast appears within 3s.
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 3_000 });

      // 3. Carol accepts.
      await carolHangout.acceptIncomingCall();

      // 4. Hank's "Calling Carol…" pill clears within 2s of accept.
      const callingPill = pair.a.page.locator(
        '[data-testid="calling-pill"], [data-call-status="calling"]'
      );
      await expect(callingPill).toHaveCount(0, { timeout: 2_000 });

      // 5. Both tiles render with the correct human display names.
      await hankHangout.waitForRemoteCount(1, 15_000);
      await carolHangout.waitForRemoteCount(1, 15_000);

      const hankTiles = await hankHangout.getRemoteTiles();
      const carolTiles = await carolHangout.getRemoteTiles();
      const allNames = [...hankTiles, ...carolTiles].map((t) => t.name).join(' ');
      expect(allNames).toContain(TEST_USERS.carol.name);
      expect(allNames).toContain(TEST_USERS.hank.name);
      // Never raw UUIDs / dev-prefixed subs.
      expect(allNames).not.toContain(TEST_USERS.hank.userId);
      expect(allNames).not.toContain(TEST_USERS.carol.userId);

      // 6. SFU side: 2 participants, ≥4 producers (audio + video each).
      const channels = await sfu.channels();
      const ch = channels.find((c) => c.name === lobbyName);
      expect(ch, `no SFU channel for lobby ${lobbyName}`).toBeDefined();
      const state = await sfu.channelState(ch!.arn);
      expect(state.participantIds.length).toBeGreaterThanOrEqual(2);
      const audioProducers = state.producers.filter((p) => p.kind === 'audio');
      const videoProducers = state.producers.filter((p) => p.kind === 'video');
      expect(audioProducers.length).toBeGreaterThanOrEqual(2);
      expect(videoProducers.length).toBeGreaterThanOrEqual(2);
    } finally {
      // Clean up: hang up both sides if still in-call, drop the contexts.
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
