// usePeopleDirectory — ONE people list for pickers: everyone we know
// about, online first.
//
// Sources, merged in priority order:
//   1. Presence roster (PresenceContext, optional) — online users. Rows
//      are keyed by per-tab clientId, so we dedupe by metadata.userId
//      (multi-tab users collapse to one entry). avatarUrl/lastSeen ride
//      presence metadata since 2026-08-25.
//   2. The static dev directory (DEV_USERS) — offline users. Directory
//      ids are bare ('alice') while auth subjects are 'dev-alice'; we
//      normalize to the auth namespace, which is what call.invite and
//      chat:dm: channels key on. (Same mismatch useMentionUsers papers
//      over with display-name matching — normalize here instead.)
//
// The self entry is excluded by default (pickers never offer "you").

import { useMemo } from 'react';
import { usePresenceContextOptional } from '../contexts/PresenceContext';
import { useOptionalIdentity } from '../contexts/IdentityContext';
import { DEV_USERS } from '../data/userDirectory';
import { disambiguateDisplayNames, isEphemeralTestIdentity } from '../utils/identity';

export interface PersonEntry {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  color?: string;
  online: boolean;
  /** Human label like "Last seen 14:32" — only for recently-seen users. */
  lastSeenLabel?: string;
}

function normalizeDirectoryId(bareId: string): string {
  return bareId.startsWith('dev-') ? bareId : `dev-${bareId}`;
}

export function usePeopleDirectory(
  opts: { includeSelf?: boolean; includeTestIdentities?: boolean } = {},
): PersonEntry[] {
  const presence = usePresenceContextOptional();
  // Optional, matching the presence read above. The only thing identity is
  // used for here is excluding "you" from a picker, and a tree with no
  // IdentityProvider has no "you" to exclude — that is a smaller list, not an
  // error. Throwing instead made this hook unusable from anything that has to
  // degrade in unit tests, which is why `useDocumentShare` hand-labelled DM
  // destinations with raw user ids rather than calling it.
  const identity = useOptionalIdentity();
  const presenceUsers = presence?.presenceUsers ?? [];
  const selfId = identity?.userId ?? null;
  const { includeSelf, includeTestIdentities } = opts;

  return useMemo(() => {
    const byId = new Map<string, PersonEntry>();

    for (const u of presenceUsers) {
      const userId = u.metadata?.userId as string | undefined;
      if (!userId) continue;
      if (!includeSelf && userId === selfId) continue;
      // Per-run e2e identities are indistinguishable from the real dev user
      // they impersonate and are dead by the time anyone clicks them. Never
      // offer them — unless we ARE one (an e2e run must still see its peers).
      if (
        !includeTestIdentities &&
        isEphemeralTestIdentity(userId) &&
        !(selfId && isEphemeralTestIdentity(selfId))
      ) {
        continue;
      }
      if (byId.has(userId)) continue;
      byId.set(userId, {
        userId,
        displayName: (u.metadata?.displayName as string | undefined) ?? userId,
        avatarUrl: (u.metadata?.avatarUrl as string | undefined) ?? undefined,
        online: true,
      });
    }

    for (const d of DEV_USERS) {
      const userId = normalizeDirectoryId(d.userId);
      if (!includeSelf && userId === selfId) continue;
      if (byId.has(userId)) continue;
      byId.set(userId, {
        userId,
        displayName: d.displayName,
        color: d.color,
        online: false,
      });
    }

    const all = [...byId.values()];

    // Two genuinely different people can share a display name (the audit found
    // two indistinguishable "Carol Johnson" rows). Suffix the handle on the
    // colliding rows only, so a picker never offers a choice you can't make.
    const labels = disambiguateDisplayNames(all);
    for (const p of all) {
      p.displayName = labels.get(p.userId) ?? p.displayName;
    }

    all.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });
    return all;
  }, [presenceUsers, selfId, includeSelf, includeTestIdentities]);
}
