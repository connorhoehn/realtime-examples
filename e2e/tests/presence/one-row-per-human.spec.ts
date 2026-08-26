// e2e/tests/presence/one-row-per-human.spec.ts
//
// REGRESSION GUARD — "the presence list shows the same human many times, and
// it gets worse the longer you sit there" (three independent UX audits,
// 2026-08-25: 13 rows for 4 real humans; one person in five different avatar
// colours; a peer who stayed "Online" for a 45-minute audit with no session).
//
// Presence is keyed by per-WebSocket `clientId`, so the wire legitimately
// carries one entry per tab. What must never leak to a people-rendering
// surface is more than ONE row per human. Two invariants here:
//
//   1. N tabs of one person → exactly one sidebar row, in one colour.
//   2. A peer who was online when you mounted still evicts when they leave.
//      (Before the fix that peer was pinned into the client's REST-snapshot
//      overlay forever, so eviction was 28ms for some peers and never for
//      others depending purely on join order.)

import { test, expect } from '@playwright/test';
import { createUser } from '../../fixtures';
import type { UserHandle } from '../../fixtures';
import { AppShell } from '../../page-objects/AppShell';

/** Rows plus the avatar colour, so colour-per-human is assertable. */
async function rosterOf(h: UserHandle) {
  return h.page
    .$$eval('[data-testid="presence-row"]', (els) =>
      els.map((el) => ({
        userId: el.getAttribute('data-presence-user-id') ?? '',
        name: el.getAttribute('data-presence-name') ?? '',
        color: (el.querySelector('span') as HTMLElement | null)?.style.background ?? '',
      })),
    )
    .catch(() => []);
}

test.describe('presence/one-row-per-human', () => {
  test.setTimeout(180_000);

  test('five tabs of one person render exactly one row, in one colour', async ({ browser }) => {
    const carol = await createUser(browser, { as: 'carol' });
    const hank = await createUser(browser, { as: 'hank' });
    const extraTabs = [];

    try {
      await Promise.all([
        new AppShell(carol.page).waitForConnected(20_000).catch(() => undefined),
        new AppShell(hank.page).waitForConnected(20_000).catch(() => undefined),
      ]);

      for (let i = 0; i < 4; i++) {
        const tab = await hank.context.newPage();
        await tab.goto(`/?as=${hank.asParam}`);
        await new AppShell(tab).waitForConnected(20_000).catch(() => undefined);
        extraTabs.push(tab);
      }

      // Wait for Hank to be visible at all, then hold the invariant for a
      // stretch — the pre-fix bug ACCRUED, so a single sample could pass.
      const deadline = Date.now() + 20_000;
      let seen = false;
      while (Date.now() < deadline) {
        if ((await rosterOf(carol)).some((r) => r.userId === hank.userId)) { seen = true; break; }
        await carol.page.waitForTimeout(250);
      }
      expect(seen, `Carol never saw Hank (${hank.userId}) in the roster`).toBe(true);

      for (let i = 0; i < 8; i++) {
        const roster = await rosterOf(carol);
        if (roster.length === 0) { await carol.page.waitForTimeout(2000); continue; }

        const hankRows = roster.filter((r) => r.userId === hank.userId);
        expect(
          hankRows.length,
          `Hank has 5 live tabs but rendered ${hankRows.length} rows: ${JSON.stringify(roster)}`,
        ).toBe(1);

        // No userId may appear twice, whoever else is on the channel.
        const counts = new Map<string, number>();
        for (const r of roster) counts.set(r.userId, (counts.get(r.userId) ?? 0) + 1);
        const dupes = [...counts.entries()].filter(([id, n]) => id && n > 1);
        expect(dupes, `duplicate rows for ${JSON.stringify(dupes)}`).toHaveLength(0);

        // One human, one colour.
        const coloursById = new Map<string, Set<string>>();
        for (const r of roster) {
          if (!r.userId) continue;
          const s = coloursById.get(r.userId) ?? new Set<string>();
          s.add(r.color);
          coloursById.set(r.userId, s);
        }
        for (const [id, colours] of coloursById) {
          expect([...colours], `${id} rendered in ${colours.size} colours`).toHaveLength(1);
        }

        await carol.page.waitForTimeout(2000);
      }
    } finally {
      await Promise.allSettled([...extraTabs.map((t) => t.close()), carol.dispose(), hank.dispose()]);
    }
  });

  test('a peer who was already online at mount still evicts when they leave', async ({ browser }) => {
    // Bob connects FIRST so he arrives via Carol's mount-time REST snapshot —
    // the path that used to pin a peer into the roster permanently.
    const bob = await createUser(browser, { as: 'bob' });
    await new AppShell(bob.page).waitForConnected(20_000).catch(() => undefined);
    await bob.page.waitForTimeout(3_000);

    const carol = await createUser(browser, { as: 'carol' });
    try {
      await new AppShell(carol.page).waitForConnected(20_000).catch(() => undefined);

      const appeared = Date.now() + 20_000;
      let seen = false;
      while (Date.now() < appeared) {
        if ((await rosterOf(carol)).some((r) => r.userId === bob.userId)) { seen = true; break; }
        await carol.page.waitForTimeout(250);
      }
      expect(seen, `Carol never saw Bob (${bob.userId})`).toBe(true);

      await bob.dispose();

      // Generous window: a clean close broadcasts `presence:offline` in
      // well under a second, and the client-side stale filter is the 90s
      // backstop. Anything inside 30s proves the row is not pinned.
      const deadline = Date.now() + 30_000;
      let gone = false;
      while (Date.now() < deadline) {
        const roster = await rosterOf(carol);
        if (roster.length > 0 && !roster.some((r) => r.userId === bob.userId)) { gone = true; break; }
        await carol.page.waitForTimeout(500);
      }
      expect(gone, 'Bob was still listed 30s after closing his tab').toBe(true);
    } finally {
      await Promise.allSettled([carol.dispose(), bob.dispose()]);
    }
  });
});
