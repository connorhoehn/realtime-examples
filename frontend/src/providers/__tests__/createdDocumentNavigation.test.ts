// A document you just created must open as the thing you asked for.
//
// The editor's template effect is gated on `documentType`, which arrives
// either as a `?type=` query param or, later, over CRDT sync. Opening a
// document from the LIST always carried the param; the navigation that runs
// straight after CREATING one did not. So for the first seconds of a brand-new
// typed document the editor rendered its empty state — "No document content
// yet" — over a single button offering to load an unrelated Q2 Sprint Planning
// sample into it.
//
// On the headline flow that is the whole first impression: search "retro",
// press Enter, and see an empty page inviting you to fill it with someone
// else's document. Verified in a browser before the fix (empty at 4.5s) and
// after (13 sections in the first 1.2s sample, and at every sample after).
//
// This pins the two navigations against each other, since the bug was that
// they disagreed.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** Every `/documents/:id` navigation target built in a file. */
function documentNavTargets(src: string): string[] {
  return [...src.matchAll(/`\/documents\/\$\{[^`]*`/g)].map((m) => m[0]);
}

describe('opening a document you just created', () => {
  const provider = read('../DocumentsDomainProvider.tsx');
  const app = read('../../app/App.tsx');

  it('carries the type, like the list route already did', () => {
    const targets = documentNavTargets(provider);
    expect(targets.length).toBeGreaterThan(0);
    for (const t of targets) {
      expect(t, `post-create navigation lost the type param: ${t}`).toMatch(/\$\{q\}/);
    }
    expect(provider).toContain("?type=${encodeURIComponent(type)}");
  });

  it('uses the same param name the editor reads and the list writes', () => {
    // Three places have to agree on the word "type". They did not, silently.
    expect(app).toContain('?type=${encodeURIComponent(doc.type)}');
    expect(provider).toContain('?type=${encodeURIComponent(type)}');
  });

  it('still opens a conversation-born document in a new tab, with the type', () => {
    // A document created FROM a thread deliberately does not yank the tab.
    // That path needed the param too, and it is the easier one to forget.
    const openCall = provider.slice(provider.indexOf('window.open'), provider.indexOf('window.open') + 120);
    expect(openCall).toContain('${q}');
    expect(openCall).toContain('noopener');
  });
});
