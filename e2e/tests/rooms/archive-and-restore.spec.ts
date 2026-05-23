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

const ROOM_NAME = 'ArchiveTestRoom';
const ROOM_SLUG = 'archivetestroom';

test.describe('rooms/archive-and-restore', () => {
  test.setTimeout(60_000);

  test('archived room: hidden from default list, visible in archived list', async () => {
    const rest = createRestClient().withUser('hank');

    // Defensive cleanup — a half-completed prior run can leave a stale
    // active row. Best-effort.
    await rest.rooms.archive(ROOM_SLUG).catch(() => {
      /* ignore — fine if missing */
    });

    try {
      // 1. Create the room.
      const created = await rest.rooms.create({
        name: ROOM_NAME,
        slug: ROOM_SLUG,
        settings: { audioOnly: false, recordingEnabled: false },
      });
      expect(created.name).toBe(ROOM_NAME);
      // Some platform-api versions don't echo `slug`; guard against undef.
      if (created.slug) {
        expect(created.slug).toBe(ROOM_SLUG);
      }

      // 2. Archive it.
      await rest.rooms.archive(ROOM_SLUG);

      // 3. Default list (state=active implicit) does NOT include it.
      const activeRooms = await rest.rooms.list();
      const activeSlugs = activeRooms.map((r) => r.slug ?? r.name);
      expect(activeSlugs).not.toContain(ROOM_SLUG);
      expect(activeRooms.find((r) => r.name === ROOM_NAME)).toBeUndefined();

      // 4. Archived list DOES include it.
      const archivedRooms = await rest.rooms.list({ state: 'archived' });
      const archivedSlugs = archivedRooms.map((r) => r.slug ?? r.name);
      const archivedMatch = archivedRooms.find(
        (r) => r.slug === ROOM_SLUG || r.name === ROOM_NAME
      );
      expect(
        archivedMatch,
        `archived list should include ${ROOM_SLUG}; got slugs=${JSON.stringify(archivedSlugs)}`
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
