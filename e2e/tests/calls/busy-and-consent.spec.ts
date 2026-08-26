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

/** Hank rings Carol from the sidebar; she answers. Leaves them in a
 *  private `dm:<hank>:<carol>` lobby. */
async function establishPrivateCall(
  a: { page: import('@playwright/test').Page },
  b: { page: import('@playwright/test').Page; userId: string },
) {
  const hank = new Hangout(a.page);
  const carol = new Hangout(b.page);
  await drainIncomingCallToasts(b.page).catch(() => 0);
  const callBtn = a.page.locator(`[data-testid="presence-call-${b.userId}"]`);
  await callBtn.waitFor({ state: 'visible', timeout: 25_000 });
  await callBtn.click();
  await carol.acceptIncomingCall();
  await hank.waitForRemoteCount(1, 25_000);
  return { hank, carol };
}

/** Waits until this tab's sidebar row for `userId` reports them in a
 *  call — the precondition for the knock path. */
async function waitForBusyRow(page: import('@playwright/test').Page, userId: string) {
  await page.waitForFunction(
    (uid) => {
      const b = document.querySelector(`[data-testid="presence-call-${uid}"]`);
      return !!b && /join/i.test(b.getAttribute('aria-label') ?? '');
    },
    userId,
    { timeout: 25_000 },
  );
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
      await establishPrivateCall(trio.a, trio.b);
      const bob = new Hangout(trio.c.page);

      await waitForBusyRow(trio.c.page, trio.b.userId);
      await trio.c.page.locator(`[data-testid="presence-call-${trio.b.userId}"]`).click();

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
      await establishPrivateCall(trio.a, trio.b);

      await waitForBusyRow(trio.c.page, trio.b.userId);
      await trio.c.page.locator(`[data-testid="presence-call-${trio.b.userId}"]`).click();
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
