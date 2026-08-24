// e2e/tests/rooms/room-created-propagation.spec.ts
//
// UX audit 2026-08-24, finding 4 — a newly-created room must appear in
// OTHER users' sidebars without a reload, and its occupancy badge must
// track joins live.
//
// Mechanism under test: the creating client's REST create is relayed
// over WS via the new `room.announce` verb; the gateway's RoomService
// fans a `room.created` frame (full room entity passthrough) to every
// rooms:index subscriber, and useHangoutRooms merges it into the list.
// The occupancy leg additionally regression-guards the subscribe-index
// boot race (subscribe used to fire once at mount, before the WS was
// OPEN — most sessions were never index subscribers and every badge sat
// at 0 forever).

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout, RoomsSidebar } from '../../page-objects';
import { createRestClient } from '../../clients';

test.describe('rooms/room-created-propagation', () => {
  test.setTimeout(90_000);

  test('hank creates a room → carol sees it live; both badges hit 2 on join — no reloads', async ({
    browser,
  }) => {
    const roomName = `Audit Occ ${Date.now()}`;
    let slug: string | null = null;
    const rest = createRestClient().withUser('hank');

    // Unique identities per run: room creation is limited to 5 per
    // rolling HOUR per userId (hangoutRooms.ts CREATE_RATE_LIMIT_MAX —
    // whose own comment predicts exactly this false-429 for e2e). The
    // shared dev-hank budget was found exhausted after a day of testing;
    // a fresh subject gets a fresh bucket, same pattern as the pipeline
    // suite's useIsolatedIdentity.
    const runId = Date.now().toString(36);
    const pair = await createUserPair(browser, {
      a: { as: `roomprop-a-${runId}` },
      b: { as: `roomprop-b-${runId}` },
    });

    try {
      const hankSidebar = new RoomsSidebar(pair.a.page);
      const carolSidebar = new RoomsSidebar(pair.b.page);

      // Let both WS sessions settle (subscribe-index rides the
      // 'connected' transition now).
      await pair.a.page.waitForTimeout(1_000);
      await pair.b.page.waitForTimeout(1_000);

      // 1. Hank creates the room through the real sidebar UI.
      await hankSidebar.createRoom({ name: roomName });

      // Resolve the server-assigned slug from Hank's own row.
      const hankRow = pair.a.page.locator(`[data-room-name="${roomName}"]`).first();
      await expect(hankRow).toBeVisible({ timeout: 10_000 });
      slug = await hankRow.getAttribute('data-room-slug');
      expect(slug, 'created row must carry data-room-slug').toBeTruthy();

      // 2. GATE (finding 4b): Carol's sidebar gains the row WITHOUT any
      //    reload — the announce relay is the only path that can do this.
      const carolRow = pair.b.page.locator(`[data-room-slug="${slug}"]`).first();
      await expect(carolRow).toBeVisible({ timeout: 10_000 });

      // 3. Hank joins his new room (row click → room-mode overlay).
      await hankSidebar.joinRoom(slug!);
      await expect(
        pair.a.page.locator('[data-testid="hangout-overlay"]').first(),
      ).toBeVisible({ timeout: 20_000 });

      // 4. Carol's badge shows 1 (hank) live.
      await expect
        .poll(async () => (await carolSidebar.getRoomBadge(slug!)).count, {
          message: "Carol's badge should show 1 after Hank joins",
          timeout: 10_000,
        })
        .toBe(1);

      // 5. Carol joins too.
      await carolSidebar.joinRoom(slug!);
      await expect(
        pair.b.page.locator('[data-testid="hangout-overlay"]').first(),
      ).toBeVisible({ timeout: 20_000 });

      // 6. GATE (finding 4a): BOTH sidebars report 2 — live, no reload.
      await expect
        .poll(async () => (await hankSidebar.getRoomBadge(slug!)).count, {
          message: "Hank's badge should show 2",
          timeout: 10_000,
        })
        .toBe(2);
      await expect
        .poll(async () => (await carolSidebar.getRoomBadge(slug!)).count, {
          message: "Carol's badge should show 2",
          timeout: 10_000,
        })
        .toBe(2);
    } finally {
      for (const u of [pair.a, pair.b]) {
        try { await new Hangout(u.page).hangUp(); } catch { /* ignore */ }
      }
      await pair.disposeAll();
      if (slug) {
        try { await rest.rooms.archive(slug); } catch { /* ignore */ }
      }
    }
  });
});
