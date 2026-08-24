// frontend/src/utils/identityDisplay.ts
//
// UX audit 2026-08-24 (finding 2) — raw machine identifiers must never
// render in call surfaces (resume dialog chips, discovery-banner face
// piles, "You were in a call with X" copy). This module is the single
// definition of "looks like a raw id" shared by those surfaces.

/** UUID prefix — cognito subs / SFU participant ids. */
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** Raw machine ids: `dev-carol`, `user_abc123`, long hex — separator/hex
 *  shapes humans don't use as display names. */
const RAW_ID_RX = /^(dev-|user[-_]|u-|anon[-_])[\w-]+$|^[0-9a-f]{16,}$/i;

export function isRawId(value: string): boolean {
  return UUID_RX.test(value) || RAW_ID_RX.test(value);
}

/** Best displayable name from (name, fallbackId) — never a raw id. */
export function safeDisplayLabel(
  name: string | null | undefined,
  fallbackId: string | null | undefined,
): string {
  if (name && !isRawId(name)) return name;
  if (fallbackId && !isRawId(fallbackId)) return fallbackId;
  return 'Someone';
}
