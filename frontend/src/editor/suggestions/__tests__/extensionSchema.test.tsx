// frontend/src/editor/suggestions/__tests__/extensionSchema.test.tsx
//
// The extension list a section editor is actually handed must produce a schema
// that CONTAINS the three suggestion marks.
//
// This is the test that was missing. `SuggestionModeContext.extensionsFor` once
// returned `SuggestChanges` alone, without the marks, and every existing test
// still passed: the provider tests drive a stand-in editor that has no schema at
// all, and the behaviour tests build their editor from a hand-written list that
// spread the marks in by hand. Nothing anywhere asserted that the list the
// PRODUCT uses and the list the TESTS use were the same list.
//
// The user-visible cost of that gap was not a missing feature. The suggestion
// plugin's `decorations` prop calls `getSuggestionMarks(state.schema)` on every
// render, so a schema without the marks threw before anyone typed a character
// and the whole Documents page rendered an error card.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, it, expect, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import type { Extensions } from '@tiptap/react';

import { SuggestionModeProvider, useSuggestionModeOptional } from '../SuggestionModeContext';
import {
  SUGGESTION_DELETE_MARK,
  SUGGESTION_INSERT_MARK,
  SUGGESTION_MODIFY_MARK,
} from '../../../vendor/prosemirror-suggest-changes';

const REQUIRED_MARKS = [SUGGESTION_INSERT_MARK, SUGGESTION_DELETE_MARK, SUGGESTION_MODIFY_MARK];

/** The extension array the real renderer passes to TiptapEditor for a section. */
function extensionsForSection(sectionId: string): Extensions {
  let extensions: Extensions | null = null;
  function Probe() {
    extensions = useSuggestionModeOptional()!.extensionsFor(sectionId);
    return null;
  }
  render(
    <SuggestionModeProvider user={{ id: 'user-ada', name: 'Ada Lovelace' }}>
      <Probe />
    </SuggestionModeProvider>,
  );
  if (!extensions) throw new Error('extensionsFor produced nothing');
  return extensions;
}

const built: Editor[] = [];
const elements: HTMLElement[] = [];

/**
 * A REAL editor, mounted on a real element, built from exactly what the
 * renderer passes down plus the base kit the host adapter supplies.
 *
 * Mounting matters: an unmounted editor never runs the plugin's decoration
 * pass, which is the thing that actually throws in the browser.
 */
function mountEditor(extensions: Extensions): Editor {
  const element = document.createElement('div');
  document.body.appendChild(element);
  elements.push(element);
  const editor = new Editor({
    element,
    content: '<p>Hello brave world</p>',
    extensions: [StarterKit, ...extensions],
  });
  built.push(editor);
  return editor;
}

afterEach(() => {
  while (built.length) built.pop()!.destroy();
  while (elements.length) elements.pop()!.remove();
});

describe('the extensions a section editor is given', () => {
  it('produce a schema containing all three suggestion marks', () => {
    const editor = mountEditor(extensionsForSection('sec-a'));
    for (const name of REQUIRED_MARKS) {
      expect(editor.schema.marks[name], `${name} missing from schema`).toBeTruthy();
    }
  });

  it('build an editor that renders instead of throwing', () => {
    // The production symptom, reproduced exactly: constructing the view runs
    // the plugin's decorations, which read the marks off the schema.
    expect(() => mountEditor(extensionsForSection('sec-a'))).not.toThrow();
  });

  it('let a tracked edit actually produce a suggestion mark', () => {
    // A schema with the marks in it is necessary but not sufficient — this is
    // the end-to-end claim: turn the mode on, type, get an insertion mark
    // attributed to the configured user.
    const editor = mountEditor(extensionsForSection('sec-a'));
    act(() => {
      editor.commands.setSuggestionMode(true);
      editor.commands.setTextSelection(1);
      editor.commands.insertContent('NEW ');
    });

    const insertions: Record<string, unknown>[] = [];
    editor.state.doc.descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name === SUGGESTION_INSERT_MARK) insertions.push(mark.attrs);
      }
      return true;
    });

    expect(insertions.length).toBeGreaterThan(0);
    expect(insertions[0]!['user']).toBe('user-ada');
    expect(editor.getText()).toContain('NEW');
  });
});

describe('the dev server must not duplicate ProseMirror', () => {
  // Vitest runs one module graph, so it cannot reproduce the browser failure
  // this guards. What it CAN do is pin the config line that prevents it.
  //
  // realtime-modules' tiptap adapter is CommonJS. Vite's optimizer inlines its
  // whole require graph into a single chunk, prosemirror-view included, while
  // the app's own `@tiptap/pm/*` imports get separate chunks — two copies of
  // every ProseMirror class. The suggestion plugin then hands the adapter's
  // editor a DecorationSet built by the app's copy, `DecorationGroup.from`
  // fails its `instanceof DecorationSet` check, flattens the foreign set
  // through a `.members` it does not have, and the editor dies on mount with
  // "Cannot read properties of undefined (reading 'localsInner')". Every
  // `step instanceof ReplaceStep` in the tracking code fails the same way, but
  // silently. Excluding these from pre-bundling is what keeps it to one copy.
  const REQUIRED_EXCLUDES = [
    '@tiptap/pm/model',
    '@tiptap/pm/state',
    '@tiptap/pm/transform',
    '@tiptap/pm/view',
  ];

  it('excludes @tiptap/pm from optimizeDeps so there is one copy of it', () => {
    const config = readFileSync(resolve(__dirname, '../../../../vite.config.ts'), 'utf8');
    const exclude = config.slice(config.indexOf('exclude: ['), config.indexOf('resolve: {'));
    for (const dep of REQUIRED_EXCLUDES) {
      expect(exclude, `${dep} must stay in optimizeDeps.exclude`).toContain(`'${dep}'`);
    }
  });
});
