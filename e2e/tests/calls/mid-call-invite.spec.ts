// e2e/tests/calls/mid-call-invite.spec.ts
//
// Scenario: two people are already on a call and want to pull in a
// third. Operator-reported gap (2026-08-23): "two people on a call and
// then asking someone to join — there is no way to do that."
//
// Every other direction was already covered — starting a call, being
// rung, discovering one in progress, resuming after refresh — but once
// you were IN a call the roster was frozen.
//
// Bob deliberately comes online AFTER the call is up. That's what makes
// this test about the invite and not about broadcast fan-out: the
// header's hangout button rings everyone who is online at the moment it
// is pressed, so a Bob who was present from the start would have been
// rung by that and the assertion would prove nothing.
//
// Asserts:
//   1. The picker lists Bob as invitable and Carol as already-in-call.
//   2. Confirming rings Bob — a real incoming-call toast, not the
//      passive discovery banner.
//   3. Bob lands in the SAME lobby, so all three see two remotes.

import { expect, test } from '@playwright/test';
import { createUser, createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';

test.describe('calls/mid-call-invite', () => {
  test.setTimeout(90_000);

  test('hank invites bob into a call already in progress with carol', async ({
    browser,
  }) => {
    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });
    let bob: Awaited<ReturnType<typeof createUser>> | null = null;

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // ── Hank + Carol get a call running ───────────────────────────
      await hankHangout.openHangout();
      await carolHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 20_000);

      // ── Bob arrives afterwards, so he was never rung ──────────────
      bob = await createUser(browser, { as: 'bob' });
      const bobHangout = new Hangout(bob.page);
      await expect(bobHangout.acceptButton).toHaveCount(0);

      // The control must be SEEN, not merely present. The first cut of
      // this feature shipped a ghost IconButton that painted #0f172a ink
      // on the widget's black surface: present in the DOM, focusable,
      // clickable, and invisible to a human. toBeVisible() passed it.
      // So compare the button's ink to what is actually behind it.
      const contrast = await pair.a.page.evaluate(() => {
        const el = document.querySelector('[data-testid="invite-to-call-open"]');
        if (!el) return null;
        const lum = (c: string) => {
          const m = c.match(/\d+(\.\d+)?/g);
          if (!m || m.length < 3) return null;
          const [r, g, b] = m.slice(0, 3).map(Number);
          return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        };
        // Walk up for the first non-transparent background.
        let bg: string | null = null;
        for (let node: Element | null = el; node; node = node.parentElement) {
          const c = getComputedStyle(node).backgroundColor;
          if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) { bg = c; break; }
        }
        const fg = getComputedStyle(el).color;
        const lf = lum(fg);
        const lb = bg ? lum(bg) : null;
        if (lf === null || lb === null) return null;
        return Math.abs(lf - lb);
      });
      expect(
        contrast,
        'add-people control has no measurable contrast against the call chrome',
      ).not.toBeNull();
      expect(contrast!).toBeGreaterThan(0.25);

      // Hank's picker has to see Bob before he can be invited — presence
      // propagation is a round trip through the gateway.
      await expect(async () => {
        await hankHangout.openInviteDialog();
        await expect(
          hankHangout.inviteCandidate(TEST_USERS.bob.userId),
        ).toBeVisible({ timeout: 1_000 });
      }).toPass({ timeout: 15_000 });

      // Carol is on the call already: listed, but not selectable.
      const carolRow = hankHangout.inviteCandidate(TEST_USERS.carol.userId);
      await expect(carolRow).toHaveAttribute('data-already-in-call', 'true');
      await expect(carolRow).toBeDisabled();

      // Hank never appears in his own picker.
      await expect(
        hankHangout.inviteCandidate(TEST_USERS.hank.userId),
      ).toHaveCount(0);

      // ── Invite Bob ────────────────────────────────────────────────
      await hankHangout.inviteCandidate(TEST_USERS.bob.userId).click();
      await pair.a.page
        .locator('[data-testid="invite-to-call-confirm"]')
        .click();

      // Bob is RUNG (toast), not merely offered a discovery banner.
      await expect(bobHangout.acceptButton).toBeVisible({ timeout: 10_000 });
      await bobHangout.acceptIncomingCall();

      // ── Same lobby: everyone sees the other two ───────────────────
      await hankHangout.waitForRemoteCount(2, 25_000);
      await carolHangout.waitForRemoteCount(2, 25_000);
      await bobHangout.waitForRemoteCount(2, 25_000);

      const names = (
        await Promise.all([
          hankHangout.getRemoteTiles(),
          carolHangout.getRemoteTiles(),
          bobHangout.getRemoteTiles(),
        ])
      )
        .flat()
        .map((t) => t.name)
        .join(' ');
      expect(names).toContain(TEST_USERS.bob.name);
      expect(names).toContain(TEST_USERS.carol.name);
      expect(names).toContain(TEST_USERS.hank.name);
    } finally {
      await pair.disposeAll();
      await bob?.dispose();
    }
  });
});
