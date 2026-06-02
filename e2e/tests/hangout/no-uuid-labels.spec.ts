// e2e/tests/hangout/no-uuid-labels.spec.ts
//
// Scenario: Hank + Carol join a hangout. Once both are connected, every
// rendered tile / overlay label MUST be a human display name — never a
// raw UUID-shaped string. Specifically:
//   - No text node anywhere on either page matches `/^[0-9a-f]{8}-/i`.
//   - Hank's overlay contains "Carol Johnson".
//   - Carol's overlay contains "Hank Anderson".
//
// Why this test exists: the SessionMember.displayName, surfaced over
// stage-WS by the LVS server, carries the human name from the JWT
// claims. If that emission races behind the initial member-joined
// event (or regresses to surfacing the raw memberId), the FE falls
// back to the participantId (a UUID). This shows up as raw UUIDs in
// tile labels — the most-reported "looks unfinished" bug from the
// design team. This test is the load-bearing guard against any such
// regression.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { Hangout } from '../../page-objects';

// Match a UUID v4-shaped string at the START of a text node.
const UUID_LEADING_RE = /^[0-9a-f]{8}-[0-9a-f]{4}/i;

test.describe('hangout/no-uuid-labels', () => {
  test.setTimeout(90_000);

  test('hank+carol see each other by display name; no UUID labels render', async ({
    browser,
  }) => {
    const ts = Date.now();
    const lobbyName = `dm:label-${ts}`;

    const pair = await createUserPair(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
    });

    try {
      const hankHangout = new Hangout(pair.a.page);
      const carolHangout = new Hangout(pair.b.page);

      // Stand up the call.
      await hankHangout.openHangout(lobbyName);
      await expect(carolHangout.acceptButton).toBeVisible({ timeout: 10_000 });
      await carolHangout.acceptIncomingCall();

      // Both sides see the other's remote tile.
      await hankHangout.waitForRemoteCount(1, 20_000);
      await carolHangout.waitForRemoteCount(1, 20_000);

      // Allow a short settle window for the displayName broadcast to
      // overwrite any initial UUID-placeholder render. The bug we're
      // guarding against is "UUID is the FINAL state", not "UUID flashes
      // for 50ms during connect".
      await pair.a.page.waitForTimeout(1_500);

      // Assertion 1: no text node on either page starts with a UUID.
      // Use locator('text=/regex/').count() per the spec ask. We scope
      // to the body to avoid <head>/<style> false positives.
      const hankUuidLocator = pair.a.page.locator('body').locator('text=/^[0-9a-f]{8}-/');
      const carolUuidLocator = pair.b.page.locator('body').locator('text=/^[0-9a-f]{8}-/');
      const hankUuidCount = await hankUuidLocator.count();
      const carolUuidCount = await carolUuidLocator.count();
      expect(
        hankUuidCount,
        `Hank's page has ${hankUuidCount} UUID-leading text nodes (expected 0)`
      ).toBe(0);
      expect(
        carolUuidCount,
        `Carol's page has ${carolUuidCount} UUID-leading text nodes (expected 0)`
      ).toBe(0);

      // Belt-and-braces: scan ALL text nodes via evaluate as a
      // secondary check (locator('text=/.../')'s exact-match semantics
      // can miss substring-only UUIDs depending on Playwright version).
      const collectOffenders = async (page: import('@playwright/test').Page) => {
        return page.evaluate((regexSrc) => {
          const re = new RegExp(regexSrc, 'i');
          const offenders: string[] = [];
          const walker = document.createTreeWalker(
            document.body,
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
      };
      const hankOffenders = await collectOffenders(pair.a.page);
      const carolOffenders = await collectOffenders(pair.b.page);
      expect(
        hankOffenders,
        `Hank page UUID offenders: ${hankOffenders.join(', ')}`
      ).toEqual([]);
      expect(
        carolOffenders,
        `Carol page UUID offenders: ${carolOffenders.join(', ')}`
      ).toEqual([]);

      // Assertion 2: Hank's overlay contains Carol's display name.
      const hankBodyText = await pair.a.page.locator('body').innerText();
      expect(hankBodyText).toContain(TEST_USERS.carol.name);

      // Assertion 3: Carol's overlay contains Hank's display name.
      const carolBodyText = await pair.b.page.locator('body').innerText();
      expect(carolBodyText).toContain(TEST_USERS.hank.name);
    } finally {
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
