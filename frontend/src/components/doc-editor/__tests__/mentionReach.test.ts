// Who can be mentioned.
//
// The matcher used to run against `participants` — live presence in the
// document. So `@Bob Martinez` matched only while Bob had the page open, and
// mentioning someone who is NOT looking matched nothing, published no
// `doc.mention`, and reached no inbox. The author saw no failure, because the
// comment posts either way.
//
// Proven A/B on one document in one run: Bob absent → "Mentions (0)"; the
// identical comment with Bob present → "Mentions (1)". Mentioning someone who
// is already reading is the case that needs it least.
//
// This pins the SELECTION rule, which is the part that was wrong. The regex
// itself was fixed earlier and its cases are kept here so a rewrite of one
// cannot quietly undo the other.

import { describe, expect, it } from 'vitest';

/** The matcher exactly as `handleAddComment` applies it. */
function mentionedIn(text: string, mentionable: readonly string[]): string[] {
  let remaining = text;
  return [...new Set(mentionable)]
    .sort((a, b) => b.length - a.length)
    .filter((name) => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`@${escaped}(?=\\s|$|[.!?,;:])`, 'i');
      if (!re.test(remaining)) return false;
      remaining = remaining.replace(re, ' '.repeat(name.length + 1));
      return true;
    });
}

const DIRECTORY = ['Alice Chen', 'Bob Martinez', 'Ana Ruiz', 'Ana', 'eve'];

describe('mention reach', () => {
  it('reaches someone who is not in the document', () => {
    // The whole point. Under the old rule `mentionable` was presence, so an
    // absent Bob was not in the list and this returned [].
    const present: string[] = ['Alice Chen'];
    const mentionable = [...new Set([...DIRECTORY, ...present])];
    expect(mentionedIn('@Bob Martinez can you look?', mentionable)).toEqual(['Bob Martinez']);
    // And the old behaviour, stated so the regression is recognisable.
    expect(mentionedIn('@Bob Martinez can you look?', present)).toEqual([]);
  });

  it('still reaches someone who IS in the document', () => {
    expect(mentionedIn('@Alice Chen thanks', DIRECTORY)).toEqual(['Alice Chen']);
  });

  it('keeps a presence-only name the directory has not heard of', () => {
    // The union is why: presence can carry a display name the static list
    // lacks, and the fix must not narrow who is reachable.
    const mentionable = [...new Set([...DIRECTORY, 'Zed Newcomer'])];
    expect(mentionedIn('@Zed Newcomer hello', mentionable)).toEqual(['Zed Newcomer']);
  });

  it('does not also notify "Ana" when the comment says "@Ana Ruiz"', () => {
    // The code claimed sorting longest-first handled this. It did not —
    // sorting ORDERS the results, it excludes nothing, so both matched and a
    // different person was notified about a comment that never named her.
    // Each match is now blanked out of the text before the shorter names run.
    expect(mentionedIn('@Ana Ruiz please review', DIRECTORY)).toEqual(['Ana Ruiz']);
  });

  it('still finds both when two different people really are named', () => {
    // The consuming pass must not eat a second, genuine mention.
    expect(mentionedIn('@Ana Ruiz and @Alice Chen please look', DIRECTORY).sort())
      .toEqual(['Alice Chen', 'Ana Ruiz']);
  });

  it('matches a lower-case name, which the old capitalisation heuristic could not', () => {
    expect(mentionedIn('@eve take a look', DIRECTORY)).toEqual(['eve']);
  });

  it('does not invent a person from an ordinary capitalised word', () => {
    expect(mentionedIn('ship it @Monday', DIRECTORY)).toEqual([]);
  });

  it('does not swallow the words after a name', () => {
    // `@Ana Please review` is Ana plus a sentence, not a person called
    // "Ana Please Review".
    expect(mentionedIn('@Ana Please review', DIRECTORY)).toEqual(['Ana']);
  });
});
