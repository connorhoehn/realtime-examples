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
  // 90s budget covers full media-establishment poll (~30s) on top of UI
  // tile renders (~10s each side) + browser-context spin-up.
  test.setTimeout(90_000);

  test('hank invites carol, both join with display names + active SFU producers', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    // The current AppLayout header opens the canonical "global-hangout"
    // lobby (no UI-level DM picker is yet exposed in the e2e harness —
    // see backlog: hangout DM-picker affordance). Hank's invite carries
    // this lobby name in the call.invite payload, and Carol's
    // IncomingCallToast joins the SAME lobby. The dm:<a>|<b> namespace
    // is only used when calls are initiated via the presence list's
    // per-user call button (no testid hook yet). Keep `lobbyName` here
    // matched to what the header actually emits so the SFU verifier
    // resolves the right channel.
    const lobbyName = 'global-hangout';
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
      //
      // Producer establishment is async — after the UI tiles render, it
      // can take an extra ~5-15s for both peers' WHIP transports to
      // negotiate and the SFU's /diagnose endpoint to surface the
      // producers. Poll instead of single-shot to avoid flakes; the
      // assertion bodies still fail if the steady state never converges.
      const channels = await sfu.channels();
      const ch = channels.find((c) => c.name === lobbyName);
      expect(ch, `no SFU channel for lobby ${lobbyName}`).toBeDefined();

      // Producer establishment in fake-camera headless chromium can take
      // 5-30s after the UI tiles render — WHIP transport setup, ICE
      // gathering, and DTLS handshake are all real WebRTC steps that
      // chromium runs through even with synthetic media. Poll up to
      // ~30s before failing.
      const deadline = Date.now() + 30_000;
      let state = await sfu.channelState(ch!.arn);
      while (Date.now() < deadline) {
        const audio = state.producers.filter((p) => p.kind === 'audio').length;
        const video = state.producers.filter((p) => p.kind === 'video').length;
        if (
          state.participantIds.length >= 2 &&
          audio >= 2 &&
          video >= 2
        ) break;
        await pair.a.page.waitForTimeout(500);
        state = await sfu.channelState(ch!.arn);
      }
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
