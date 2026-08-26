// e2e/tests/calls/call-outlives-one-participant.spec.ts
//
// GATE: a call is not owned by any one participant.
//
// UX audit 2026-08-25 measured three CRITICALs with a single root cause.
// Hank + Carol + Bob live in a `dm:` lobby, all three seeing two remotes;
// Bob presses hang-up and within 626ms Hank's tiles → [], Carol's tiles
// → [], all three widgets unmount. Tab-close did the same at 891ms.
//
// Root cause: HangoutOverlay's hang-up broadcast `call.ended`, a
// CALL-WIDE terminal verb. The gateway relays it untouched and every
// peer whose overlay matched by callId — or, for `dm:` lobbies, merely
// by lobbyName — ran handleEnd(). Reproduced on the wire before the
// fix, both survivors logging "[HangoutOverlay] remote ended call —
// closing overlay" ~1s after Bob's click.
//
// Hang-up is now a per-participant `user-status: left`; only the
// gateway's own synthetic `ended` (which it emits solely when the call
// really is over) can end a call for everybody.
//
// WHY A `dm:` LOBBY AND NOT THE HEADER BROADCAST: the broadcast path
// gives every participant a DIFFERENT callId, so the lobbyName-match
// branch — the actual bug — is never taken. Reproducing needs a shared
// `dm:` lobby, i.e. the sidebar 📞 flow plus a third party joining it.
//
// BITE-VERIFIED 2026-08-25: reverting handleEnd's `user-status: left` to
// the old `action: 'ended'` broadcast turns the first test red
// ("survivors' overlays unmounted"), restoring it turns it green.

import { expect, test } from '@playwright/test';
import { createUserTrio } from '../../fixtures';
import { drainIncomingCallToasts } from '../../fixtures/lifecycle-helpers';
import { Hangout } from '../../page-objects';

/** Overlay-aware count. -1 means the widget itself is gone, which is a
 *  categorically different (and much worse) failure than "0 tiles". */
function countRemoteTiles(): number {
  const overlay = document.querySelector('[data-testid="hangout-overlay"]');
  if (!overlay) return -1;
  return overlay.querySelectorAll('[data-testid="remote-tile"]').length;
}

/**
 * Builds the audit's exact topology: Hank rings Carol from the sidebar
 * (private `dm:<hank>:<carol>` lobby), then Bob asks to join and Carol
 * admits him. Three people, one shared lobby.
 */
async function buildThreePersonDmCall(trio: {
  a: { page: import('@playwright/test').Page; userId: string };
  b: { page: import('@playwright/test').Page; userId: string };
  c: { page: import('@playwright/test').Page; userId: string };
}) {
  const hank = new Hangout(trio.a.page);
  const carol = new Hangout(trio.b.page);
  const bob = new Hangout(trio.c.page);

  // The gateway replays in-flight invites for 30s and identities are
  // shared across specs on this dev cluster — drain any foreign toast
  // sitting at the head of the FIFO before ours goes out.
  await drainIncomingCallToasts(trio.b.page).catch(() => 0);
  await drainIncomingCallToasts(trio.c.page).catch(() => 0);

  const callBtn = trio.a.page.locator(`[data-testid="presence-call-${trio.b.userId}"]`);
  await callBtn.waitFor({ state: 'visible', timeout: 25_000 });
  await callBtn.click();
  await carol.acceptIncomingCall();
  await hank.waitForRemoteCount(1, 25_000);

  // Bob asks to join Carol's (now private, 2-party) call. Wait for his
  // sidebar row to learn she's busy before clicking, otherwise the click
  // rings her fresh instead of knocking.
  await trio.c.page
    .waitForFunction(
      (uid) => {
        const b = document.querySelector(`[data-testid="presence-call-${uid}"]`);
        return !!b && /join/i.test(b.getAttribute('aria-label') ?? '');
      },
      trio.b.userId,
      { timeout: 25_000 },
    );
  await trio.c.page.locator(`[data-testid="presence-call-${trio.b.userId}"]`).click();
  await trio.b.page.locator('[data-testid="knock-admit"]').click({ timeout: 25_000 });

  await bob.waitForRemoteCount(2, 30_000);
  await hank.waitForRemoteCount(2, 30_000);
  await carol.waitForRemoteCount(2, 30_000);
  return { hank, carol, bob };
}

test.describe('calls/call-outlives-one-participant', () => {
  test.setTimeout(150_000);

  test('a 3-person call survives one participant hanging up', async ({ browser }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });

    try {
      const { bob } = await buildThreePersonDmCall(trio);

      // hangUpOrThrow, not hangUp: the lenient variant returns silently
      // when it can't find an overlay, which is exactly how this class
      // of spec used to pass without a hang-up ever happening.
      await bob.hangUpOrThrow();

      // The two who stayed still HAVE a call. Assert the widget first —
      // "1 remote tile" is meaningless if the widget it lives in was
      // torn down and rebuilt, and "0 tiles" would be satisfied by the
      // very bug we're gating.
      for (const [who, page] of [
        ['hank', trio.a.page],
        ['carol', trio.b.page],
      ] as const) {
        await expect
          .poll(async () => page.evaluate(countRemoteTiles), {
            message: `${who}'s call must survive Bob's hang-up (-1 = widget unmounted)`,
            timeout: 10_000,
          })
          .toBe(1);
      }

      // ...and both were TOLD who left, rather than watching a tile
      // silently disappear.
      for (const page of [trio.a.page, trio.b.page]) {
        await expect(page.getByText(/Bob Martinez left the call/i).first())
          .toBeVisible({ timeout: 10_000 });
      }

      // Hold: a delayed teardown (a grace timer firing late, a synthetic
      // `ended` arriving on the slow path) would be just as broken.
      await trio.a.page.waitForTimeout(5_000);
      expect(await trio.a.page.evaluate(countRemoteTiles)).toBe(1);
      expect(await trio.b.page.evaluate(countRemoteTiles)).toBe(1);

      // Bob really is out — his own widget is gone.
      expect(await trio.c.page.evaluate(countRemoteTiles)).toBe(-1);
    } finally {
      await trio.disposeAll();
    }
  });

  test('closing one tab does not end the call for the others', async ({ browser }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });

    try {
      await buildThreePersonDmCall(trio);

      // Bob's tab goes away hard: the OS closes his gateway socket while
      // his WebRTC flows just stop. Before the fix his `pagehide`
      // handler fired a `call.ended` on the way out, which reached the
      // survivors ~890ms later and closed them too.
      await trio.c.dispose();

      for (const [who, page] of [
        ['hank', trio.a.page],
        ['carol', trio.b.page],
      ] as const) {
        await expect
          .poll(async () => page.evaluate(countRemoteTiles), {
            message: `${who}'s call must survive Bob's tab closing`,
            timeout: 15_000,
          })
          .toBe(1);
      }

      await trio.a.page.waitForTimeout(5_000);
      expect(await trio.a.page.evaluate(countRemoteTiles)).toBe(1);
      expect(await trio.b.page.evaluate(countRemoteTiles)).toBe(1);
    } finally {
      await trio.disposeAll();
    }
  });
});
