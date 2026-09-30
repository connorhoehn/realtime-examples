// e2e/tests/hangout/no-ghost-tiles.spec.ts
//
// Scenario: 3 users (hank, carol, alice) are in a hangout. Alice's
// browser is force-closed WITHOUT triggering the FE leave() path — i.e.
// no `call.leave` ever reaches the gateway. The server must detect the
// drop (WS-close → presence cleanup → SessionMember eviction → stage-WS
// member.left fanout) and surface "2 in call" to the remaining peers
// within ~6s.
//
// Why this test exists: ghost tiles happen when the server doesn't
// propagate a peer's WS-close to the rest of the lobby. The dead peer's
// last SessionMember entry lingers; remaining clients keep rendering
// the tile (often with a UUID label because the displayName was never
// surfaced). This test guards both legs:
//   - participant count text matches "2 in call" (not "3 in call").
//   - no rendered tile carries a UUID-looking label (e.g. the dead
//     peer's memberId leaking through after the displayName state was
//     evicted).

import { expect, test } from '@playwright/test';
import { createUserTrio } from '../../fixtures';
import { Hangout } from '../../page-objects';

// Match a leading UUID (e.g. "a1b2c3d4-1234-..."). Tile labels should
// be human display names, never raw IDs.
const UUID_LEADING_RE = /^[0-9a-f]{8}-[0-9a-f]{4}/i;

test.describe('hangout/no-ghost-tiles', () => {
  test.setTimeout(90_000);

  test('alice force-closes her tab; hank sees 2-in-call within 6s, no UUID tiles', async ({
    browser,
  }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'alice' },
    });

    let aliceClosed = false;

    try {
      const hankHangout = new Hangout(trio.a.page);
      const carolHangout = new Hangout(trio.b.page);
      const aliceHangout = new Hangout(trio.c.page);

      // Hank opens the call, Carol + Alice accept.
      // Expanded: the window chrome carries the "<n> in call" count.
      await hankHangout.openHangout([trio.b, trio.c], { chrome: 'expanded' });

      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 10_000 });
      await carolHangout.acceptIncomingCall();

      await expect(aliceHangout.acceptButton).toBeVisible({ timeout: 10_000 });
      await aliceHangout.acceptIncomingCall();

      // Wait for 3 tiles total (the local tile + 2 remotes) on Hank's
      // side. waitForRemoteCount probes the remote-tile selector set
      // (skips the local self-view), so we want count == 2.
      await hankHangout.waitForRemoteCount(2, 20_000);
      await carolHangout.waitForRemoteCount(2, 20_000);

      // Force-kill Alice's page WITHOUT runBeforeUnload. This skips
      // window.onbeforeunload + the FE's `leave()` cleanup — closest
      // approximation to a hard browser kill (tab crash, machine
      // hibernate, network yanked, etc.).
      await trio.c.page.close({ runBeforeUnload: false });
      aliceClosed = true;

      // Server-side ghost-cleanup: presence TTL + participant-state
      // purge typically settle within a few seconds. Give it 6s.
      await trio.a.page.waitForTimeout(6_000);

      // Hank should now see exactly 1 remote tile (carol).
      await expect
        .poll(
          async () => (await hankHangout.getRemoteTiles()).length,
          {
            message: "Hank should see 1 remote tile after Alice ghost-leaves",
            timeout: 10_000,
          }
        )
        .toBe(1);

      // Participant-count text on Hank's page should read "2 in call"
      // (not "3 in call"). Use a regex anchored to "in call" — the text
      // template lives in HangoutDemoPage / VideoCallPanel as
      // `${count} in call`.
      const countMatch = await trio.a.page.evaluate(() => {
        const overlay = document.querySelector(
          '[data-testid="hangout-overlay"]'
        );
        const scope: ParentNode = overlay ?? document;
        // Search every descendant text node for "<n> in call".
        const walker = document.createTreeWalker(
          scope as Node,
          NodeFilter.SHOW_TEXT,
          null
        );
        let node: Node | null;
        // eslint-disable-next-line no-cond-assign
        while ((node = walker.nextNode())) {
          const txt = (node.textContent ?? '').trim();
          const m = txt.match(/(\d+)\s+in call/i);
          if (m) return { count: Number(m[1]), text: txt };
        }
        return null;
      });
      expect(countMatch, '"N in call" text not found on Hank page').not.toBeNull();
      expect(countMatch!.count).toBe(2);

      // No rendered tile label should be a raw UUID. Scrape every text
      // node inside Hank's overlay and assert none match the UUID head.
      const uuidLabels = await trio.a.page.evaluate((regexSrc) => {
        const overlay = document.querySelector(
          '[data-testid="hangout-overlay"]'
        );
        if (!overlay) return [];
        const re = new RegExp(regexSrc, 'i');
        const offenders: string[] = [];
        const walker = document.createTreeWalker(
          overlay,
          NodeFilter.SHOW_TEXT,
          null
        );
        let node: Node | null;
        // eslint-disable-next-line no-cond-assign
        while ((node = walker.nextNode())) {
          const t = (node.textContent ?? '').trim();
          if (t && re.test(t)) offenders.push(t);
        }
        return offenders;
      }, UUID_LEADING_RE.source);
      expect(uuidLabels, `UUID-looking labels found: ${uuidLabels.join(', ')}`).toEqual([]);
    } finally {
      try {
        await new Hangout(trio.a.page).hangUp();
      } catch {
        /* ignore */
      }
      try {
        await new Hangout(trio.b.page).hangUp();
      } catch {
        /* ignore */
      }
      if (!aliceClosed) {
        try {
          await new Hangout(trio.c.page).hangUp();
        } catch {
          /* ignore */
        }
      }
      await trio.disposeAll();
    }
  });
});
