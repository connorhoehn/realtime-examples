/**
 * Phase 12 identity utility — shared color and initials helpers.
 *
 * identityToColor: maps an identifier (email preferred for cross-session
 * stability, clientId as fallback) to a deterministic color from the palette.
 * Uses the same djb2 hash algorithm that was duplicated across all cursor
 * components so that colors remain consistent after the migration.
 *
 * identityToInitials: derives a two-character display abbreviation from a
 * displayName string. Parses "First Last" → "FL", single word → first two
 * chars, empty → "?".
 */

// ---------------------------------------------------------------------------
// Internal constants
// ---------------------------------------------------------------------------

const COLOR_PALETTE = [
  '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FECA57',
  '#FF9FF3', '#54A0FF', '#5F27CD', '#00D2D3', '#FF9F43',
  '#1DD1A1', '#F368E0', '#3742FA', '#2F3542', '#FF3838',
];

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

/**
 * Returns a deterministic color for an identifier (email or clientId).
 * Stable across sessions as long as the identifier is the same.
 */
export function identityToColor(identifier: string): string {
  let hash = 0;
  for (let i = 0; i < identifier.length; i++) {
    hash = identifier.charCodeAt(i) + ((hash << 5) - hash);
  }
  return COLOR_PALETTE[Math.abs(hash) % COLOR_PALETTE.length];
}

/**
 * The identifier a person's avatar colour MUST be hashed from.
 *
 * Presence rows arrive keyed by a per-WebSocket-session `clientId` that is a
 * fresh UUID on every tab, reload and reconnect. Hashing the colour off that
 * made ONE human render in a different colour in every row they appeared in
 * (audit 2026-08-25: Hank in three colours at once). Prefer the stable
 * Cognito sub, then the display name, and only fall back to clientId for
 * genuinely anonymous sessions.
 */
export function presenceColorKey(
  userId?: string | null,
  displayName?: string | null,
  clientId?: string | null,
): string {
  return userId || displayName || clientId || '';
}

/**
 * Short, human-readable handle for a user id. Auth subjects are namespaced
 * (`dev-carol`); the handle is what's left after the namespace (`carol`).
 */
export function userHandle(userId: string): string {
  return userId.replace(/^dev-/, '') || userId;
}

/**
 * True for the throwaway identities the e2e suite mints per run
 * (`dev-e2e-carol-zb6syn`). They carry the SAME display name as the real dev
 * user, so left in a people picker they read as a second, identical "Carol
 * Johnson" that nobody can tell apart — and messaging one goes nowhere,
 * because the identity dies with the test run.
 */
export function isEphemeralTestIdentity(userId: string): boolean {
  return /^dev-e2e-/.test(userId);
}

/**
 * Build display labels that stay unambiguous when two DIFFERENT people share a
 * display name. Only the colliding names get the ` (@handle)` suffix, so the
 * common case reads exactly as before.
 */
export function disambiguateDisplayNames(
  people: Array<{ userId: string; displayName: string }>,
): Map<string, string> {
  const idsByName = new Map<string, Set<string>>();
  for (const p of people) {
    const key = p.displayName.trim().toLowerCase();
    const bucket = idsByName.get(key) ?? new Set<string>();
    bucket.add(p.userId);
    idsByName.set(key, bucket);
  }

  const labels = new Map<string, string>();
  for (const p of people) {
    const collides = (idsByName.get(p.displayName.trim().toLowerCase())?.size ?? 0) > 1;
    labels.set(p.userId, collides ? `${p.displayName} (@${userHandle(p.userId)})` : p.displayName);
  }
  return labels;
}

/**
 * Returns a two-character uppercase initials string from a display name.
 *
 * Rules:
 * - Empty string → "?"
 * - Name with space → first char of first word + first char of last word
 * - Single word → first two characters (or just first if only one char)
 * - Always uppercase, max 2 chars
 *
 * Examples: "Jane Doe" → "JD", "jane" → "JA", "j" → "J", "" → "?"
 */
export function identityToInitials(displayName: string): string {
  if (!displayName) return '?';

  const parts = displayName.trim().split(/\s+/);
  if (parts.length >= 2) {
    const first = parts[0][0] ?? '';
    const last = parts[parts.length - 1][0] ?? '';
    return (first + last).toUpperCase();
  }

  // Single word: take first two characters
  return displayName.slice(0, 2).toUpperCase();
}
