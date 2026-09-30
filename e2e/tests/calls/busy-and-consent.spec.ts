// e2e/tests/calls/busy-and-consent.spec.ts
//
// GATE: the busy / ask-to-join model (UX audit 2026-08-25).
//
// What was measured before this existed:
//   • Calling someone already in a call didn't ring them at all. The
//     sidebar 📞 silently swapped its aria-label from "Call Carol" to
//     "Join Carol's call" — same glyph, colour, size and position — and
//     clicking it dropped you inside their private `dm:` conversation in
//     ~2s. No ring, no knock, no consent, and nobody in the call was
//     told a third person had arrived.
//   • A second invite arriving mid-call rendered an ordinary toast whose
//     Join button did nothing whatsoever, and the caller was never told
//     he'd been ignored.
//
// The model now: `dm:` lobbies are PRIVATE (ask to join, someone inside
// admits you); `room:`/`global-hangout` lobbies are OPEN (walk in, and
// everyone inside gets a "<name> joined" receipt); a second invite
// arriving while you're mid-call renders a distinct BUSY toast with a
// Switch that actually switches, and the caller is told you're busy.

import { expect, test } from '@playwright/test';
import { createUserTrio } from '../../fixtures';
import { drainIncomingCallToasts } from '../../fixtures/lifecycle-helpers';
import { Hangout } from '../../page-objects';
import { WsClient } from '../../clients';

/** Hank rings Carol from their DM header; she answers. Leaves them in a
 *  private `dm:<hank>:<carol>` lobby. */
async function establishPrivateCall(
  a: { page: import('@playwright/test').Page },
  b: { page: import('@playwright/test').Page; userId: string },
) {
  const hank = new Hangout(a.page);
  const carol = new Hangout(b.page);
  await drainIncomingCallToasts(b.page).catch(() => 0);
  await hank.openHangout(b);
  await carol.acceptIncomingCall();
  await hank.waitForRemoteCount(1, 25_000);
  // Carol's side too. Identities are shared across the tests in a run, so
  // the SFU session for this `dm:` lobby is found again, and a tile left by
  // an earlier test's hard-closed tab (a closed context sends no Leave; the
  // SFU reaps it later) satisfies Hank's count before Carol has joined —
  // switching away then left before Hank was ever told she was in.
  await carol.waitForRemoteCount(1, 25_000);
  return { hank, carol };
}

/** Waits until this tab's DM header (opened beforehand with
 *  `new Hangout(page).openDm(...)`) reports the peer in a call ("Join the
 *  call") — the precondition for the knock path. (The per-person presence
 *  📞 that used to carry this is gone.) */
async function waitForBusyRow(page: import('@playwright/test').Page) {
  await new Hangout(page).waitForJoinOffer();
}

/** Asks to join `userId`'s call from the DM header's Join. */
async function knock(page: import('@playwright/test').Page) {
  await new Hangout(page).startVideoButton.click();
}

test.describe('calls/busy-and-consent', () => {
  test.setTimeout(150_000);

  test('a private call cannot be barged into — you knock, and someone lets you in', async ({
    browser,
  }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });

    try {
      await drainIncomingCallToasts(trio.c.page).catch(() => 0);
      // Bob is looking at his DM with Carol when her call starts.
      await new Hangout(trio.c.page).openDm(trio.b);
      await establishPrivateCall(trio.a, trio.b);
      const bob = new Hangout(trio.c.page);

      await waitForBusyRow(trio.c.page);
      await knock(trio.c.page);

      // THE GATE: clicking does NOT put Bob in the call. Somebody inside
      // has to say yes first.
      await expect(trio.b.page.locator('[data-testid="knock-request-toast"]'))
        .toBeVisible({ timeout: 20_000 });
      await expect(trio.b.page.getByText(/Bob Martinez wants to join this call/i))
        .toBeVisible();
      expect(
        await trio.c.page.evaluate(
          () => !!document.querySelector('[data-testid="hangout-overlay"] [data-testid="remote-tile"]'),
        ),
        'Bob must not be in the call before he is admitted',
      ).toBe(false);

      // The knock is visually distinct from an incoming call — same
      // reason the sidebar's identical-glyph Join was the audit's
      // headline complaint.
      await expect(trio.b.page.locator('[data-testid="incoming-call-toast"][data-kind="knock"]'))
        .toHaveCount(1);

      // Carol admits; Bob lands in the call.
      await trio.b.page.locator('[data-testid="knock-admit"]').click();
      await bob.waitForRemoteCount(2, 30_000);

      // Consent receipt: the people already talking are told he arrived.
      await expect(trio.a.page.getByText(/Bob Martinez joined the call/i).first())
        .toBeVisible({ timeout: 15_000 });
    } finally {
      await trio.disposeAll();
    }
  });

  test('a declined knock tells the person who asked', async ({ browser }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });

    try {
      await drainIncomingCallToasts(trio.c.page).catch(() => 0);
      await new Hangout(trio.c.page).openDm(trio.b);
      await establishPrivateCall(trio.a, trio.b);

      await waitForBusyRow(trio.c.page);
      await knock(trio.c.page);
      await trio.b.page.locator('[data-testid="knock-decline"]').click({ timeout: 20_000 });

      await expect(trio.c.page.getByText(/declined your request to join/i).first())
        .toBeVisible({ timeout: 15_000 });
      expect(
        await trio.c.page.evaluate(
          () => !!document.querySelector('[data-testid="hangout-overlay"]'),
        ),
      ).toBe(false);
    } finally {
      await trio.disposeAll();
    }
  });

  test('a second call arriving mid-call shows a busy toast whose Switch actually switches', async ({
    browser,
  }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'dave' },
    });
    const daveWs = await WsClient.connectAs({ userName: 'dave' });

    try {
      await drainIncomingCallToasts(trio.c.page).catch(() => 0);
      await establishPrivateCall(trio.a, trio.b);

      // Dave rings Carol while she's on with Hank.
      //
      // Driven over a raw WS rather than Dave's sidebar 📞: his row for
      // Carol already says "Join" (she's busy), so the button would take
      // the KNOCK path — correct product behaviour, but not the path
      // this test is about. This frame is byte-identical to the one the
      // sidebar's fresh-ring emits.
      const ringId = `busy-${Date.now()}`;
      const ringLobby = `dm:${[trio.c.userId, trio.b.userId].sort().join(':')}`;
      daveWs.call.invite({
        callId: ringId,
        lobbyName: ringLobby,
        targetUserIds: [trio.b.userId],
        callerId: trio.c.userId,
        callerName: 'Dave Williams',
      });

      // THE GATE: Carol gets the BUSY variant, not a normal ring.
      await expect(trio.b.page.locator('[data-testid="busy-invite-toast"]'))
        .toBeVisible({ timeout: 20_000 });
      await expect(trio.b.page.getByText(/You're already in a call/i)).toBeVisible();

      // And Switch really leaves the old call: Hank's peer count drops.
      await trio.b.page.locator('[data-testid="busy-invite-switch"]').click();
      await expect
        .poll(
          async () =>
            trio.a.page.evaluate(() => {
              const o = document.querySelector('[data-testid="hangout-overlay"]');
              return o ? o.querySelectorAll('[data-testid="remote-tile"]').length : -1;
            }),
          { message: 'Hank must see Carol leave when she switches away', timeout: 20_000 },
        )
        .toBeLessThanOrEqual(0);
      await expect(trio.a.page.getByText(/Carol Johnson left the call/i).first())
        .toBeVisible({ timeout: 10_000 });

      // Carol is in the NEW lobby, not the old one.
      await expect
        .poll(
          async () =>
            trio.b.page.evaluate(
              () =>
                document
                  .querySelector('[data-testid="hangout-overlay"]')
                  ?.getAttribute('data-lobby-name') ?? null,
            ),
          { message: 'Carol should now be in the new lobby', timeout: 25_000 },
        )
        .toContain(trio.c.userId);

    } finally {
      await daveWs?.close().catch(() => {});
      await trio.disposeAll();
    }
  });
});
