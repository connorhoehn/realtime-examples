// frontend/src/components/doc-editor/mentionCandidates.ts
//
// Who the @-menu in a document comment may offer — and the reason it is a
// separate file from `useMentionUsers`.
//
// ## The picker and the matcher have to be the same list
//
// A document comment is stored as PLAIN TEXT. Nothing structured survives the
// send: `handleAddComment` re-derives who was mentioned by scanning the text
// for `@<name>` against `mentionableNames`, which since 19ef2096 comes from
// `usePeopleDirectory`. So the only thing that makes a mention reach anybody is
// the name in the text matching a name in THAT list, exactly.
//
// The pickers were fed from `useMentionUsers` instead, which is a different
// list built from different rules, and the two disagree in two ways that each
// silently cost the mention:
//
//   • Disambiguation. Two real people can share a display name — the dev
//     directory has two "Carol Johnson", and every `?as=` e2e identity collides
//     with the persona it impersonates. `usePeopleDirectory` suffixes the
//     colliding rows (`Carol Johnson (@carol2)`), so the matcher is looking for
//     that string. `useMentionUsers` de-dupes BY DISPLAY NAME instead — it
//     drops the second Carol outright — and inserts the bare "Carol Johnson",
//     which matches neither directory entry. Picking a colliding name from the
//     menu produced a comment that mentioned nobody.
//
//   • Groups. `useMentionUsers` offers `DEV_GROUPS` (`@engineering`). No group
//     name is in `mentionableNames` and nothing anywhere expands a group into
//     its members, so picking one wrote a mention that reached zero people and
//     said so nowhere. They are not offered here. A group mention is a real
//     feature and it needs a real expansion step; an entry in a menu is not it.
//
// The invariant this file exists to hold: **every name the picker can insert is
// a name the matcher can find.** `mentionReach.test.ts` pins it by running the
// real `insertMention` output back through the real matcher.
//
// `usePeopleDirectory` alone is enough — it already merges live presence over
// the static directory, so a person who is online is in it once, keyed by
// their auth subject, with the same label the matcher will look for.

import { useMemo } from 'react';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';
import type { MentionUser } from '../../hooks/useMentionUsers';

/**
 * The @-menu's candidates for any document comment surface.
 *
 * Shaped as `MentionUser` because that is what `MentionDropdown` and
 * `insertMention` already speak; the SOURCE is what changes, not the shape.
 */
export function useMentionCandidates(): MentionUser[] {
  // Self is excluded (a picker never offers "you") and so are e2e ghosts —
  // unless we are one, which is how the hook keeps a test run able to see its
  // own peers. Both are subsets of what the matcher accepts, which is the
  // direction that is safe: the picker may offer less than the matcher finds,
  // never more.
  const people = usePeopleDirectory();

  return useMemo(
    () =>
      people.map((p) => ({
        userId: p.userId,
        displayName: p.displayName,
        // `Avatar`'s own hash is a better fallback than a fixed grey: it gives
        // presence-only people a stable colour instead of making them all look
        // like the same person.
        color: p.color ?? '',
        online: p.online,
        mode: p.lastSeenLabel,
        type: 'user' as const,
      })),
    [people],
  );
}
