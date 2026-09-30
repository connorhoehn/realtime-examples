// e2e/tests/calls/three-person.spec.ts
//
// Scenario: 3-person broadcast hangout. Hank opens a broadcast (no
// targetUserIds), Carol + Bob join. All three see all three correct
// display names. SFU has 3 participants and ≥6 producers (audio + video
// per participant). When one hangs up, the other two see the tile drop.
//
// Why this test exists: broadcast-mode is the "open mic" flow and uses
// a different CallService code path than 1:1 DM invites. Late-join
// re-broadcast is exercised by the dedicated late-join.spec.ts; this one
// covers the steady-state 3-up assertion.

import { expect, test } from '@playwright/test';
import { createUserTrio } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { drainIncomingCallToasts } from '../../fixtures/lifecycle-helpers';
import { Hangout } from '../../page-objects';
import { expectVideoIsRendering, SfuVerifier } from '../../verifiers';

test.describe('calls/three-person', () => {
  test.setTimeout(60_000);

  test('hank starts broadcast; carol + bob join; all three see all three', async ({
    browser,
  }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });
    const sfu = new SfuVerifier();

    try {
      const hankHangout = new Hangout(trio.a.page);
      const carolHangout = new Hangout(trio.b.page);
      const bobHangout = new Hangout(trio.c.page);

      // Leftover-broadcast-invite guard: the gateway replays active
      // invites (30s window) and identities are shared across specs, so
      // a foreign toast can sit at the FIFO head of a callee's queue —
      // accepting it would join the wrong call. Drain BEFORE our invite
      // goes out so ours lands at the head.
      await drainIncomingCallToasts(trio.b.page).catch(() => 0);
      await drainIncomingCallToasts(trio.c.page).catch(() => 0);

      // Hank opens a broadcast hangout (empty targetUserIds → all online
      // peers can join via the hangout button / toast).
      await hankHangout.openHangout([trio.b, trio.c]);

      // Carol joins.
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall();

      // Bob joins.
      await expect(bobHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await bobHangout.acceptIncomingCall();

      // All three see the other two as remote tiles.
      await hankHangout.waitForRemoteCount(2, 20_000);
      await carolHangout.waitForRemoteCount(2, 20_000);
      await bobHangout.waitForRemoteCount(2, 20_000);

      const allNames = (
        await Promise.all([
          hankHangout.getRemoteTiles(),
          carolHangout.getRemoteTiles(),
          bobHangout.getRemoteTiles(),
        ])
      )
        .flat()
        .map((t) => t.name)
        .join(' ');
      expect(allNames).toContain(TEST_USERS.hank.name);
      expect(allNames).toContain(TEST_USERS.carol.name);
      expect(allNames).toContain(TEST_USERS.bob.name);

      // SFU side: 3 participants, ≥6 producers (audio + video per peer).
      const channels = await sfu.channels();
      // We don't know the lobby name a priori for broadcast; pick the most
      // recently created channel with ≥3 participants.
      let foundState: Awaited<ReturnType<typeof sfu.channelState>> | null = null;
      for (const ch of channels) {
        const s = await sfu.channelState(ch.arn).catch(() => null);
        if (s && s.participantIds.length >= 3) {
          foundState = s;
          break;
        }
      }
      expect(foundState, 'no SFU channel with 3 participants').not.toBeNull();
      expect(foundState!.producers.length).toBeGreaterThanOrEqual(6);

      // Pixel-variance gate: each of the three tabs must render at least
      // 2 variance-positive remote tiles (not just connected, but actually
      // delivering varied frames). Catches the "all-three negotiated but
      // tile 2 went solid-color" failure class that the tile-count check
      // alone misses.
      for (const tab of [
        { name: 'hank', page: trio.a.page },
        { name: 'carol', page: trio.b.page },
        { name: 'bob', page: trio.c.page },
      ]) {
        const remoteVideos = tab.page.locator(
          '[data-testid="remote-tile"] video',
        );
        // Poll: tiles render avatar-first during WHEP warm-up; the
        // <video> mounts when the track object lands.
        await expect
          .poll(async () => remoteVideos.count(), {
            message: `${tab.name} should see ≥2 remote <video> elements`,
            timeout: 10_000,
          })
          .toBeGreaterThanOrEqual(2);
        const count = await remoteVideos.count();
        for (let i = 0; i < Math.min(count, 2); i++) {
          await expectVideoIsRendering(remoteVideos.nth(i), {
            timeoutMs: 15_000,
          });
        }
      }

      // Bob hangs up; Hank + Carol should see one fewer remote tile.
      await bobHangout.hangUp();
      await expect
        .poll(
          async () => (await hankHangout.getRemoteTiles()).length,
          { message: "Hank should see Bob leave", timeout: 5_000 }
        )
        .toBe(1);
      await expect
        .poll(
          async () => (await carolHangout.getRemoteTiles()).length,
          { message: "Carol should see Bob leave", timeout: 5_000 }
        )
        .toBe(1);
    } finally {
      for (const u of [trio.a, trio.b, trio.c]) {
        try {
          await new Hangout(u.page).hangUp();
        } catch {
          /* ignore */
        }
      }
      await trio.disposeAll();
    }
  });
});
