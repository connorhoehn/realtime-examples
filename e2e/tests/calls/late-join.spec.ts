// e2e/tests/calls/late-join.spec.ts
//
// Scenario: Hank starts a hangout. Bob joins 5s later. Carol joins 5s
// after Bob. Carol's grid renders BOTH Hank and Bob with correct names
// within 2s of her join. This proves the lvs-react SessionMember list
// is fully populated for late joiners — the SFU's stage-WS emits each
// existing member's displayName + tracks[] on subscribe so a late
// joiner's `members[]` array matches the steady-state lobby roster.
//
// Why this test exists: when Carol joins late, the SFU already has Bob
// + Hank as members, but the stage-WS has to surface them with their
// displayNames so Carol's React state knows what to render. Without the
// authoritative replay, Carol's tiles end up named "Unknown" or with
// raw UUIDs.

import { expect, test } from '@playwright/test';
import { createUserTrio } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';

test.describe('calls/late-join', () => {
  test.setTimeout(60_000);

  test('carol joins last; sees hank + bob with correct names within 2s', async ({
    browser,
  }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });

    try {
      const hankHangout = new Hangout(trio.a.page);
      const carolHangout = new Hangout(trio.b.page);
      const bobHangout = new Hangout(trio.c.page);

      // T+0: Hank opens.
      await hankHangout.openHangout([trio.b, trio.c]);

      // T+5: Bob joins.
      await trio.a.page.waitForTimeout(5_000);
      await expect(bobHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await bobHangout.acceptIncomingCall();
      await hankHangout.waitForRemoteCount(1, 15_000);

      // T+10: Carol joins.
      await trio.a.page.waitForTimeout(5_000);
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 5_000 });
      await carolHangout.acceptIncomingCall();

      // Carol's grid should render both Hank + Bob with correct display
      // names within 2s of her join.
      await expect
        .poll(
          async () => {
            const tiles = await carolHangout.getRemoteTiles();
            const names = tiles.map((t) => t.name).join(' ');
            return {
              count: tiles.length,
              hasHank: names.includes(TEST_USERS.hank.name),
              hasBob: names.includes(TEST_USERS.bob.name),
            };
          },
          {
            message: 'Carol should see Hank + Bob within 2s of join',
            timeout: 2_000,
          }
        )
        .toEqual({ count: 2, hasHank: true, hasBob: true });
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
