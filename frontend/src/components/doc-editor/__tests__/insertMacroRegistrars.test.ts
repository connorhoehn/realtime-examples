// Registering an insert-macro callback must not RUN it.
//
// `setInsertDiagram(fn)` does not store `fn`: React reads a function argument
// as an updater and calls it. Handing the setter straight to
// `registerInsertDiagram` therefore meant that registering the callback
// inserted a diagram — every time the canvas editor mounted. Every new page
// was born with a drawing canvas in it, and a document reopened often enough
// collected one per mount; fourteen were measured in one real document. Grep
// found nothing, because the bug is in the shape of the call, not in a name.
//
// A second registrar (action items) is exactly the kind of thing that
// reintroduces it by copy-paste, so this pins the shape of every one of them.
// There are five now — diagram, action items, HITL, decision, typed field —
// and the fifth was written by copying the fourth, which is exactly the path
// this file exists to guard.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// `import.meta.url` is an http URL under this vite/jsdom setup for files the
// dev server owns, so resolve from the project root instead.
const page = readFileSync(
  join(process.cwd(), 'src/components/doc-editor/DocumentEditorPage.tsx'),
  'utf8',
);

const REGISTRARS = [
  'registerInsertDiagram',
  'registerInsertActionItems',
  'registerInsertHitl',
  'registerInsertDecision',
  'registerInsertField',
] as const;

describe('insert-macro registrars', () => {
  it.each(REGISTRARS)('%s wraps its setter rather than passing it', (prop) => {
    const line = page.split('\n').find((l) => l.includes(`${prop}={`));
    expect(line, `${prop} is not wired in DocumentEditorPage`).toBeDefined();

    // The safe shape: an arrow that returns the function as a VALUE.
    expect(line).toMatch(/\(fn\) => set\w+\(\(\) => fn\)/);
    // The unsafe shape: the setter itself, which React would invoke.
    expect(line).not.toMatch(/=\{set\w+\}/);
  });

  it('offers both macros in the menu, each with its own words', () => {
    // A generic "insert macro" row would make the library own the menu's copy.
    expect(page).toContain("id: 'insert-diagram', label: 'Insert diagram'");
    expect(page).toContain("id: 'insert-action-items', label: 'Insert action items'");
    // Renamed from 'Ask for a decision' when the Decision block landed: two
    // rows that both read as "decision" would be a coin flip. This one opens a
    // QUESTION, the next records an ANSWER, and the labels have to say so.
    expect(page).toContain("id: 'insert-hitl', label: 'Ask someone to decide'");
    expect(page).toContain("id: 'insert-decision', label: 'Record a decision'");
    // The typed field. Its own row on purpose: a checklist is a list of things
    // to do and a field is one answer, and folding them together would make
    // the author guess which one holds a budget.
    expect(page).toContain("id: 'insert-field', label: 'Insert a field'");
  });

  it('offers each only once a callback has been registered', () => {
    // The canvas registers on mount and unregisters on teardown, so a menu row
    // that rendered unconditionally would be dead on a sectioned document.
    for (const state of [
      'insertDiagram', 'insertActionItems', 'insertHitl', 'insertDecision', 'insertField',
    ]) {
      expect(page).toMatch(new RegExp(`\\.\\.\\.\\(${state}\\s*\\n?\\s*\\?`));
    }
  });

  it('gives the two decision-shaped rows labels nobody has to guess between', () => {
    // The failure this prevents is not a crash: it is a menu with two entries
    // that read the same, where picking wrong inserts the opposite block.
    const labels = [...page.matchAll(/id: 'insert-[a-z-]+', label: '([^']+)'/g)]
      .map((m) => m[1]!);
    expect(new Set(labels).size).toBe(labels.length);
    const hitl = labels.find((l) => /decide/i.test(l))!;
    const decision = labels.find((l) => /^Record a decision$/.test(l))!;
    expect(hitl).toBeDefined();
    expect(decision).toBeDefined();
    expect(hitl).not.toBe(decision);
  });
});
