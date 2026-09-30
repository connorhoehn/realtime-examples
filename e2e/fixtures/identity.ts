// e2e/fixtures/identity.ts
//
// Mint dev-mode JWTs that the gateway + platform-api accept when SKIP_AUTH=true.
//
// Wire-format must match frontend/src/hooks/useAuth.ts → mintDevIdentity:
//   - alg = "none" header (`eyJhbGciOiJub25lIn0`)
//   - body is base64url-encoded JSON with: sub, email, given_name, family_name, exp
//   - signature segment is the literal string "dev"
//
// The gateway's auth-middleware (SKIP_AUTH branch) calls jwt.decode (no
// signature check) and trusts the `sub`. The same token is acceptable to
// platform-api because it shares the SKIP_AUTH bypass for local-dev.
//
// Keep this in lock-step with mintDevIdentity in useAuth.ts — if that ever
// changes (signed dev tokens, different alg, claim renames) update both
// sides together.

import { isolatedAs } from './runIdentity';

/** Result of minting one dev identity. */
export interface DevIdentity {
  /** The full `eyJ...` token to ship in Authorization / sec-websocket-protocol. */
  idToken: string;
  /** Stable user id — what the gateway populates as userContext.userId. */
  sub: string;
  /** Convenience: "Given Family" for displayName-driven assertions. */
  displayName: string;
  /** Convenience: same email shape the FE generates. */
  email: string;
}

/**
 * Per-known-user "Given" / "Family" pairs. Mirrors DEV_NAMES in
 * frontend/src/hooks/useAuth.ts so a `?as=hank` browser tab and a
 * mintDevJwt('hank') REST/WS request produce IDENTICAL `sub` + claims.
 *
 * Unknown names fall through to "<Cap>" / "User" which still produce a
 * valid token (just without matching the canonical 8 dev users).
 */
const KNOWN_DEV_NAMES: Record<string, { first: string; last: string }> = {
  alice: { first: 'Alice', last: 'Chen' },
  bob: { first: 'Bob', last: 'Martinez' },
  carol: { first: 'Carol', last: 'Johnson' },
  dave: { first: 'Dave', last: 'Williams' },
  eve: { first: 'Eve', last: 'Thompson' },
  frank: { first: 'Frank', last: 'Davis' },
  grace: { first: 'Grace', last: 'Wilson' },
  hank: { first: 'Hank', last: 'Anderson' },
};

/**
 * Base64url encode a JSON-serializable value the way the FE does:
 *   base64 → strip "=" padding → no URL-safe substitutions needed because
 *   the FE's mintDevIdentity also doesn't do the +/- _/ swap (alg=none + a
 *   pure ASCII JSON payload makes that a non-issue for the gateway decoder).
 *
 * We use Buffer here (Node) instead of btoa, but the output bytes are
 * identical for the JSON shapes we emit.
 */
function base64UrlEncodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8')
    .toString('base64')
    .replace(/=+$/g, '');
}

/**
 * Mint a dev-mode JWT for the given user name.
 *
 * @param userName  short name like 'hank' / 'carol' / 'alice'. Case-insensitive.
 * @returns idToken + sub + displayName + email
 *
 * Example:
 *   const { idToken, sub } = mintDevJwt('hank');
 *   // idToken === 'eyJhbGciOiJub25lIn0.<base64-payload>.dev'
 *   // sub === 'dev-hank'
 */
export function mintDevJwt(
  userName: string,
  opts: { isolated?: boolean } = {},
): DevIdentity {
  const key = userName.trim().toLowerCase();
  // Identity isolation (2026-08-25): the 8 base personas resolve to
  // per-run isolated subjects (`dev-e2e-<base>-<nonce>`) — the SAME
  // transform userContext applies to `?as=` — so a WS/REST client
  // minted as 'hank' and a browser fixture 'hank' share one sub, and
  // neither collides with the shared dev identities a human uses.
  // Friendly claims come from the BASE persona either way. An already-
  // isolated name (`e2e-hank-x`) resolves its base for the same claims.
  const baseKey = /^e2e-([a-z]+)(?:-[a-z0-9]+)*$/.exec(key)?.[1] ?? key;
  const fallback = {
    first: baseKey.charAt(0).toUpperCase() + baseKey.slice(1),
    last: 'User',
  };
  const { first, last } = KNOWN_DEV_NAMES[baseKey] ?? fallback;

  // opts.isolated === false forces the legacy SHARED subject (dev-<key>)
  // regardless of policy — for specs that must act as a real dev user
  // (e.g. asserting test artifacts are INVISIBLE to them).
  const sub = opts.isolated === false ? `dev-${key}` : `dev-${isolatedAs(key)}`;
  const email = `${first.toLowerCase()}.${last.toLowerCase()}@local.dev`;
  const displayName = `${first} ${last}`.trim();

  const payload = {
    sub,
    email,
    given_name: first,
    family_name: last,
    // Same tenant as the browser's dev identity (useAuth.ts mints
    // `org_id: VITE_DEV_ORGANIZATION_ID || 'dev-org'`). Without it
    // platform-api files REST-created rooms/recordings under its
    // `default-org`, where the browser user can never reach them (a room
    // made here 404'd on the browser's /api/rooms/<slug>/join).
    org_id: process.env.E2E_DEV_ORGANIZATION_ID ?? 'dev-org',
    // Far-future exp — matches mintDevIdentity in useAuth.ts.
    exp: 9999999999,
  };

  const header = 'eyJhbGciOiJub25lIn0'; // {"alg":"none"} base64url (no padding)
  const body = base64UrlEncodeJson(payload);
  const idToken = `${header}.${body}.dev`;

  return { idToken, sub, displayName, email };
}

/**
 * Decode the body of a dev JWT we minted (or that the FE minted). Returns
 * `null` if the token is malformed. Does NOT verify signatures — same
 * trust model as the gateway's SKIP_AUTH path.
 */
export function decodeDevJwt(idToken: string): Record<string, unknown> | null {
  const segments = idToken.split('.');
  if (segments.length < 2) return null;
  const body = segments[1];
  if (!body) return null;
  try {
    // Re-pad to a multiple of 4 for Buffer.from(base64) to be happy with
    // tokens that were stripped of their padding.
    const padded = body + '='.repeat((4 - (body.length % 4)) % 4);
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}
