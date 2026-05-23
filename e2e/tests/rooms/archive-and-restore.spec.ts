// e2e/tests/rooms/archive-and-restore.spec.ts
//
// Scenario: room lifecycle via REST.
//   1. Create a room "ArchiveTestRoom".
//   2. Archive it (DELETE → state=archived).
//   3. GET /api/rooms (default state filter) does NOT include it.
//   4. GET /api/rooms?state=archived DOES include it.
//
// Why this test exists: room archival is a soft-delete. The default
// list filter is `state=active`; if the gateway/platform-api ever
// regresses to a hard delete, the archived-state list would silently
// drop the row and the audit trail would break.

import { expect, test } from '@playwright/test';
import { createRestClient } from '../../clients';

// Use a per-run unique suffix so the platform-api's slug-uniqueness
// check + 3-retry suffix loop doesn't trip 409 when previous runs left
// archivetestroom-1/-2/-3 in DDB (archive is soft-delete; the row keeps
// reserving its slug).
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const ROOM_NAME = `ArchiveTestRoom-${RUN_ID}`;
const ROOM_SLUG = `archivetestroom-${RUN_ID}`;

test.describe('rooms/archive-and-restore', () => {
  test.setTimeout(60_000);

  test('archived room: hidden from default list, visible in archived list', async () => {
    const rest = createRestClient().withUser('hank');

    // Defensive cleanup — a half-completed prior run (or a prior test
    // that left collisions like archivetestroom-2/-3) can leave stale
    // active rows. Walk the full list and archive every match by name
    // OR slug-prefix so the create below always lands a clean row.
    const existing = await rest.rooms.list().catch(() => []);
    const collisions = existing.filter(
      (r) =>
        r.name === ROOM_NAME ||
        r.slug === ROOM_SLUG ||
        (r.slug?.startsWith(`${ROOM_SLUG}-`) ?? false),
    );
    for (const stale of collisions) {
      if (stale.slug) {
        await rest.rooms.archive(stale.slug).catch(() => {
          /* best-effort */
        });
      }
    }

    try {
      // 1. Create the room. Tolerate the platform-api appending a
      //    `-N` suffix when the base slug is already taken by an
      //    archived row (the unique-key check ignores state on some
      //    platform-api versions). We capture the actual created slug
      //    and use it for the subsequent archive + list assertions
      //    rather than the literal ROOM_SLUG.
      const created = await rest.rooms.create({
        name: ROOM_NAME,
        slug: ROOM_SLUG,
        settings: { audioOnly: false, recordingEnabled: false },
      });
      expect(created.name).toBe(ROOM_NAME);
      const createdSlug = created.slug ?? ROOM_SLUG;

      // 2. Archive it.
      await rest.rooms.archive(createdSlug);

      // 3. Default list (state=active implicit) does NOT include it.
      const activeRooms = await rest.rooms.list();
      const activeSlugs = activeRooms.map((r) => r.slug ?? r.name);
      expect(activeSlugs).not.toContain(createdSlug);

      // 4. Archived list DOES include it.
      const archivedRooms = await rest.rooms.list({ state: 'archived' });
      const archivedSlugs = archivedRooms.map((r) => r.slug ?? r.name);
      const archivedMatch = archivedRooms.find(
        (r) => r.slug === createdSlug || r.name === ROOM_NAME
      );
      expect(
        archivedMatch,
        `archived list should include ${createdSlug}; got slugs=${JSON.stringify(archivedSlugs)}`
      ).toBeDefined();
      // The matched row should be in archived state.
      if (archivedMatch && archivedMatch.state !== undefined) {
        expect(archivedMatch.state).toBe('archived');
      }
    } finally {
      // No leak — leave the row archived (idempotent next-run start).
      // Hard cleanup isn't supported through the REST surface, so the
      // soft-archive is the right end state.
    }
  });
});
