// e2e/tests/calls/leave-eviction.spec.ts
//
// GATE: when a peer leaves, their tile must disappear from the survivors'
// grids promptly.
//
// Operator-reported: "I dropped and Alice still showed in the other tabs,
// frozen — it took like 30 seconds for her to disappear." Measured at the
// time: gateway `call.user-status: left` arrived at +13ms, the SFU's
// `producer.removed` not until +45,005ms (ICE consent timeout), and the tile
// finally cleared at +46,584ms. The client was waiting on the slow signal
// while the fast one had been sitting on the wire the whole time. After the
// fix: 169ms.
//
// Three peers, not two: a departure only produces `user-status: left` when
// the call CONTINUES for the others. With two peers the gateway emits a
// synthetic `ended` instead, which is a different code path and would not
// exercise this.
//
// The overlay assertion matters as much as the tile count — "0 remote tiles"
// must not be achievable by the survivor's overlay unmounting.

import { expect, test } from '@playwright/test';
import { createUserTrio } from '../../fixtures';
import { Hangout } from '../../page-objects';

/** Overlay-aware count. -1 distinguishes "overlay gone" from "no tiles". */
function countRemoteTiles(): number {
  const overlay = document.querySelector(
    '[data-testid="hangout-overlay"], [role="dialog"][aria-label*="hangout" i]',
  );
  if (!overlay) return -1;
  return overlay.querySelectorAll('[data-testid="remote-tile"]').length;
}

// Generous against the 169ms the fix measures, decisive against the ~46s bug.
// Sized so this fails loudly if the fast path regresses to the SFU's timeout
// rather than nagging on ordinary jitter.
const EVICTION_BUDGET_MS = 8_000;

test.describe('calls/leave-eviction', () => {
  test.setTimeout(120_000);

  test('a departed peer stops being rendered within seconds, not the SFU timeout', async ({
    browser,
  }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });

    try {
      const hank = new Hangout(trio.a.page);
      const carol = new Hangout(trio.b.page);
      const bob = new Hangout(trio.c.page);

      await hank.openHangout();
      await carol.acceptIncomingCall();
      await bob.acceptIncomingCall();

      // All three connected: hank sees carol + bob.
      await hank.waitForRemoteCount(2, 25_000);

      // Bob's tab goes away hard — the OS closes his gateway socket, while
      // his WebRTC flows just stop. That asymmetry is the whole bug.
      const departedAt = Date.now();
      await trio.c.dispose();

      let elapsed = -1;
      let sawOverlayDisappear = false;
      const deadline = departedAt + EVICTION_BUDGET_MS;
      while (Date.now() < deadline) {
        const tiles = await trio.a.page.evaluate(countRemoteTiles);
        if (tiles === -1) {
          sawOverlayDisappear = true;
          break;
        }
        if (tiles <= 1) {
          elapsed = Date.now() - departedAt;
          break;
        }
        await trio.a.page.waitForTimeout(100);
      }

      expect(
        sawOverlayDisappear,
        'survivor overlay unmounted — a tile count of 0 would be meaningless',
      ).toBe(false);
      expect(
        elapsed,
        `departed peer still rendered after ${EVICTION_BUDGET_MS}ms — the fast `
          + 'gateway signal is not driving eviction (regressed to the SFU timeout?)',
      ).toBeGreaterThanOrEqual(0);
      console.log(`[leave-eviction] tile cleared in ${elapsed}ms`);

      // The call goes on for the two who stayed.
      await expect(trio.a.page.locator('[data-testid="hangout-overlay"]')).toHaveCount(1);
      await hank.waitForRemoteCount(1, 10_000);
    } finally {
      await trio.disposeAll();
    }
  });
});
