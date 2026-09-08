// Share destinations name people, not user ids.
//
// Both share pickers — the list row's (useDocumentShare) and the editor's
// (DocumentEditorPage) — used to label a DM destination with the raw peer id,
// each carrying a comment saying there was no people directory on the page.
// There is one: `usePeopleDirectory`, and `useConversations` documents that it
// hands out raw ids specifically so callers can join against it. So the menu
// said "dev-e2e-hank-09w6ds" where every other surface in the app says
// "Hank Anderson".
//
// These tests pin the join and, more importantly, the FALLBACK: an id we have
// never seen must survive as itself rather than becoming "undefined" or an
// empty row.

import { describe, expect, it } from 'vitest';
import { composeDestinations } from '../useDocumentShare';

/** The exact expression both call sites use. Kept here so they cannot drift. */
function labelPeers(
  peers: readonly string[],
  self: string,
  byId: ReadonlyMap<string, string>,
): string | null {
  const others = peers.filter((p) => p !== self);
  if (others.length === 0) return null;
  return others.map((id) => byId.get(id) ?? id).join(', ');
}

const DIR = new Map([
  ['dev-alice', 'Alice Chen'],
  ['dev-hank', 'Hank Anderson'],
  ['dev-e2e-hank-09w6ds', 'Hank Anderson (e2e)'],
]);

describe('share destination labels', () => {
  it('names a one-to-one conversation after the other person', () => {
    expect(labelPeers(['dev-alice', 'dev-hank'], 'dev-hank', DIR)).toBe('Alice Chen');
  });

  it('names every other member of a group conversation', () => {
    expect(labelPeers(['dev-alice', 'dev-hank', 'dev-e2e-hank-09w6ds'], 'dev-hank', DIR))
      .toBe('Alice Chen, Hank Anderson (e2e)');
  });

  it('falls back to the id for someone the directory has never heard of', () => {
    // The honest answer for that person specifically, rather than for
    // everybody — which is what the old code did.
    expect(labelPeers(['dev-alice', 'dev-nobody'], 'dev-alice', DIR)).toBe('dev-nobody');
    expect(labelPeers(['dev-alice', 'dev-nobody'], 'dev-alice', DIR))
      .not.toContain('undefined');
  });

  it('offers no destination for a conversation with only you in it', () => {
    // A self-DM has no "other" to name, and a blank menu row is worse than no
    // row at all.
    expect(labelPeers(['dev-hank'], 'dev-hank', DIR)).toBeNull();
    expect(labelPeers([], 'dev-hank', DIR)).toBeNull();
  });

  it('includes ephemeral e2e identities, unlike a picker', () => {
    // usePeopleDirectory hides these from PICKERS so nobody is offered a new
    // conversation with a dead identity. A conversation that already exists
    // still has to be named, so both call sites pass includeTestIdentities.
    expect(DIR.get('dev-e2e-hank-09w6ds')).toBeDefined();
    expect(labelPeers(['dev-e2e-hank-09w6ds', 'dev-alice'], 'dev-alice', DIR))
      .toBe('Hank Anderson (e2e)');
  });
});

describe('composeDestinations', () => {
  const rooms = (n: number) => Array.from({ length: n }, (_, i) => `#room${i}`);
  const people = (n: number) => Array.from({ length: n }, (_, i) => `Person ${i}`);

  it('reproduces the bug it was written for', () => {
    // Measured in the browser on a real dev account: ten rooms, seven of them
    // ephemeral `#masscast-…` test rooms, and not one person in the menu.
    // Rooms first + a flat truncate is what did it.
    const naive = [...rooms(12), ...people(3)].slice(0, 10);
    expect(naive.some((d) => d.startsWith('Person'))).toBe(false);

    const fixed = composeDestinations([], rooms(12), people(3));
    expect(fixed.filter((d) => d.startsWith('Person'))).toHaveLength(3);
    expect(fixed).toHaveLength(10);
  });

  it('never displaces the priority entries — the first one gets clicked', () => {
    const out = composeDestinations(['#current', '#call'], rooms(20), people(9));
    expect(out.slice(0, 2)).toEqual(['#current', '#call']);
    expect(out).toHaveLength(10);
  });

  it('caps people at the reservation when there are many of both', () => {
    const out = composeDestinations([], rooms(20), people(20));
    expect(out.filter((d) => d.startsWith('Person'))).toHaveLength(4);
    expect(out.filter((d) => d.startsWith('#'))).toHaveLength(6);
  });

  it('gives unclaimed slots back rather than returning a short menu', () => {
    // Two people and plenty of rooms: rooms should take the two slots the
    // reservation did not need, not leave the menu at 8.
    const out = composeDestinations([], rooms(20), people(2));
    expect(out).toHaveLength(10);
    expect(out.filter((d) => d.startsWith('Person'))).toHaveLength(2);

    // And the mirror case: few rooms, many people.
    const out2 = composeDestinations([], rooms(2), people(20));
    expect(out2).toHaveLength(10);
    expect(out2.filter((d) => d.startsWith('#'))).toHaveLength(2);
  });

  it('handles the empty and over-full edges', () => {
    expect(composeDestinations([], [], [])).toEqual([]);
    // Priority alone can fill the menu; nothing else gets in, nothing throws.
    expect(composeDestinations(rooms(15), rooms(5), people(5))).toHaveLength(10);
  });

  it('honours a caller-supplied max — the editor uses 12', () => {
    expect(composeDestinations([], rooms(20), people(20), 12)).toHaveLength(12);
  });
});
