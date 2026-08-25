// e2e/fixtures/runIdentity.ts
//
// ONE identity-isolation policy for the whole suite (2026-08-25 audit).
//
// Problem: the suite used to run as the SAME eight shared dev identities
// a human uses in this browser (dev-hank, dev-carol, …). Every artifact
// that is participant-gated — call RECORDINGS above all — therefore
// showed up in the operator's own lists ("Past Calls" full of fake-camera
// HANK/CAROL test clips), and rate-limit buckets collided (the 429 class
// of flakes).
//
// Policy: specs run as per-worker ISOLATED subjects `dev-e2e-<base>-<nonce>`
// while keeping the base persona's friendly display name, so tiles still
// say "Hank Anderson" and name-asserting specs are untouched. Browser
// fixtures (userContext) and raw WS/REST identities (identity.ts,
// dataSeeds TEST_USERS) all derive from THIS module so a browser hank and
// a mintDevJwt('hank') WS client resolve to the SAME sub within a run.
//
// Escape hatches:
//   - per-call: createUser({ knownIdentity: true })
//   - global:   E2E_KNOWN_IDENTITIES=1 (restores the legacy shared ids)
//   - pin the nonce across processes: E2E_RUN_NONCE=<token>

export const USE_KNOWN_IDENTITIES = process.env.E2E_KNOWN_IDENTITIES === '1';

export const RUN_NONCE =
  process.env.E2E_RUN_NONCE ?? Math.random().toString(36).slice(2, 8);

/** The eight base personas the frontend's dev-auth knows by name. */
export const BASE_PERSONAS = [
  'alice', 'bob', 'carol', 'dave', 'eve', 'frank', 'grace', 'hank',
] as const;

/** `?as=` value for a base persona under the current policy. */
export function isolatedAs(base: string): string {
  const key = base.trim().toLowerCase();
  if (USE_KNOWN_IDENTITIES) return key;
  if (!(BASE_PERSONAS as readonly string[]).includes(key)) return key;
  return `e2e-${key}-${RUN_NONCE}`;
}

/** Canonical subject (`sub` claim / userId) for a base persona. */
export function subFor(base: string): string {
  return `dev-${isolatedAs(base)}`;
}
