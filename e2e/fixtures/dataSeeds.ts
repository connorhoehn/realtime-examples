// e2e/fixtures/dataSeeds.ts
//
// Pre-canned user + room fixtures + idempotent seed / teardown helpers.
// Scenario tests should reference these by name (e.g. TEST_ROOMS.lounge,
// TEST_USERS.hank) so any rename here cascades through the suite.
//
// All seed helpers are idempotent — calling ensureRoom() twice with the
// same name returns the existing room rather than 409'ing. Teardown is
// best-effort: tearDownRooms swallows per-slug failures so a missing room
// doesn't fail the suite's afterAll.

import type { RestClient, Room } from '../clients/restClient';
import { RestClientError } from '../clients/restClient';
import { subFor } from './runIdentity';

// ---------------------------------------------------------------------------
// Users — mirrors mintDevJwt + KNOWN_USERS in fixtures/identity.ts +
// fixtures/userContext.ts. The `userId` values here MUST equal the `sub`
// claim mintDevJwt produces — server-side routing keys off `sub`.
// ---------------------------------------------------------------------------

export interface TestUser {
  /** Friendly first-name key — what to pass to .withUser() / ?as=. */
  key: 'hank' | 'carol' | 'bob' | 'alice';
  /** Display name (Given Family). */
  name: string;
  /** Stable user id — must match mintDevJwt(key).sub. */
  userId: string;
}

// userIds derive from the run-identity policy (fixtures/runIdentity.ts):
// isolated per-run subjects by default, the legacy shared dev ids under
// E2E_KNOWN_IDENTITIES=1. Always equals mintDevJwt(key).sub.
export const TEST_USERS: Record<TestUser['key'], TestUser> = {
  hank: { key: 'hank', name: 'Hank Anderson', userId: subFor('hank') },
  carol: { key: 'carol', name: 'Carol Johnson', userId: subFor('carol') },
  bob: { key: 'bob', name: 'Bob Martinez', userId: subFor('bob') },
  alice: { key: 'alice', name: 'Alice Chen', userId: subFor('alice') },
};

// ---------------------------------------------------------------------------
// Rooms — small set covering the common feature gates the e2e suite exercises.
// ---------------------------------------------------------------------------

export interface TestRoomSpec {
  name: string;
  settings: {
    audioOnly: boolean;
    recordingEnabled: boolean;
  };
}

export const TEST_ROOMS = {
  lounge: {
    name: 'Lounge',
    settings: { audioOnly: false, recordingEnabled: false },
  },
  standup: {
    name: 'Standup',
    settings: { audioOnly: false, recordingEnabled: true },
  },
  audioRoom: {
    name: 'Audio Only',
    settings: { audioOnly: true, recordingEnabled: false },
  },
} as const satisfies Record<string, TestRoomSpec>;

// ---------------------------------------------------------------------------
// Seed / teardown helpers
// ---------------------------------------------------------------------------

/**
 * Slugify a room name the same way platform-api does (lowercase, spaces →
 * dashes, drop non-alphanumeric). Used to look up an existing room before
 * creating a new one (avoids 409 on re-runs).
 */
function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Ensure a room exists. Returns the existing room if one matches by name
 * (or slug), otherwise creates a new one.
 *
 * Caller MUST have bound a user via rest.withUser('hank') — the create
 * route is authenticated and the resulting room's ownerUserId comes from
 * the bound JWT.
 */
export async function ensureRoom(
  rest: RestClient,
  room: TestRoomSpec
): Promise<Room> {
  const desiredSlug = slugify(room.name);

  // Try direct slug lookup first — fastest path on re-runs.
  try {
    return await rest.rooms.get(desiredSlug);
  } catch (err) {
    if (!(err instanceof RestClientError) || err.status !== 404) {
      throw err;
    }
    // 404 — fall through to list + create.
  }

  // Fallback: search by name in case platform-api slugified differently.
  try {
    const existing = await rest.rooms.list({ q: room.name });
    const match = existing.find(
      (r) => r.name === room.name || r.slug === desiredSlug
    );
    if (match) return match;
  } catch {
    // List can fail with 401 if no user is bound — let the create attempt
    // surface the real error message.
  }

  return await rest.rooms.create({
    name: room.name,
    slug: desiredSlug,
    settings: room.settings,
  });
}

/**
 * Best-effort teardown. Swallows 404s (already-deleted) and logs other
 * errors to stderr without throwing — afterAll hooks shouldn't fail the
 * suite just because cleanup hit a transient.
 */
export async function tearDownRooms(
  rest: RestClient,
  slugs: string[]
): Promise<void> {
  await Promise.all(
    slugs.map(async (slug) => {
      try {
        await rest.rooms.archive(slug);
      } catch (err) {
        if (err instanceof RestClientError && err.status === 404) return;
        // eslint-disable-next-line no-console
        console.warn(
          `[tearDownRooms] failed to archive '${slug}':`,
          (err as Error).message
        );
      }
    })
  );
}

/**
 * Convenience: seed all TEST_ROOMS and return the slug-keyed map of the
 * resulting Room records. Use in a beforeAll hook.
 */
export async function ensureAllTestRooms(
  rest: RestClient
): Promise<Record<keyof typeof TEST_ROOMS, Room>> {
  const entries = await Promise.all(
    (Object.keys(TEST_ROOMS) as Array<keyof typeof TEST_ROOMS>).map(
      async (key) => [key, await ensureRoom(rest, TEST_ROOMS[key])] as const
    )
  );
  return Object.fromEntries(entries) as Record<keyof typeof TEST_ROOMS, Room>;
}
