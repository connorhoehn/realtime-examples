// frontend/src/chat/roomNames.ts
//
// What a channel is CALLED, as opposed to what it is keyed by.
//
// A room channel is `room:<slug>`, and the rail showed the slug —
// "embedded-chat-audit" for a room whose name is "Embedded chat audit". The
// slug is a URL-safe derivation of the name at the moment the room was made;
// it is not the name, it never updates when the name changes, and after a
// rename it is actively wrong. Teams and Slack both show the name and keep
// the slug in the address bar, which is the split this restores.
//
// Pure, and keyed off a map the caller assembles once, so the rail can call it
// per row without a lookup cost and a test can call it without a provider.

/** The slug inside a `room:<slug>` channel, or null for anything else. */
export function roomSlugOf(channel: string): string | null {
  return channel.startsWith('room:') ? channel.slice('room:'.length) || null : null;
}

/**
 * The name to show for `channel`.
 *
 * Falls back to the slug rather than to something apologetic: a room we have
 * not loaded yet is still recognisable by its slug, and "Unknown room" would
 * be less true and less useful. A DM or a plain channel is returned unchanged
 * — it has no separate name to look up.
 */
export function channelDisplayName(
  channel: string,
  namesBySlug?: ReadonlyMap<string, string> | null,
): string {
  const slug = roomSlugOf(channel);
  if (!slug) return channel;
  const named = namesBySlug?.get(slug);
  // An empty or blank name is not a name. The server trims on write, but a
  // room created before that rule could still hold one.
  return named && named.trim() ? named : slug;
}

/** slug → name, from whatever the rooms provider has loaded. */
export function roomNameIndex(
  rooms: ReadonlyArray<{ slug?: string | null; name?: string | null }> | null | undefined,
): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of rooms ?? []) {
    if (r.slug && r.name && r.name.trim()) m.set(r.slug, r.name.trim());
  }
  return m;
}
