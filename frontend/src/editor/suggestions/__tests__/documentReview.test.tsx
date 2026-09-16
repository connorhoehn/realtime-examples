// The connected feature, end to end: a control that turns suggesting on, a
// document-wide list of what has been proposed, and accept/reject that changes
// the right section's text.
//
// Everything here drives REAL Tiptap editors built from `extensionsFor` — the
// same array the section renderer passes down — because the feature IS the
// transaction rewrite and a stand-in editor would assert nothing. The provider
// tests next door drive a stand-in on purpose (they pin the fan-out); this file
// pins the outcome.

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import { useState } from 'react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';

import {
  SuggestionModeProvider,
  useSuggestionModeOptional,
  type SuggestionModeValue,
} from '../SuggestionModeContext';
import SuggestionModeBar from '../SuggestionModeBar';
import DocumentSuggestionsPane from '../DocumentSuggestionsPane';
import {
  isSuggestChangesEnabled,
  SUGGESTION_INSERT_MARK,
} from '../../../vendor/prosemirror-suggest-changes';
import type { ViewMode } from '../../../types/document';

let ctx: SuggestionModeValue | null = null;
const built: Editor[] = [];
const elements: HTMLElement[] = [];

function Probe() {
  ctx = useSuggestionModeOptional();
  return null;
}

/** The whole surface: the mode pill, the review list, and a live view mode. */
function Harness({ initialMode = 'editor' as ViewMode }) {
  const [viewMode, setViewMode] = useState<ViewMode>(initialMode);
  return (
    <SuggestionModeProvider user={{ id: 'user-ada', name: 'Ada Lovelace' }}>
      <Probe />
      <SuggestionModeBar viewMode={viewMode} onViewModeChange={setViewMode} />
      <span data-testid="view-mode">{viewMode}</span>
      <DocumentSuggestionsPane />
    </SuggestionModeProvider>
  );
}

/**
 * A real editor for `sectionId`, registered with the provider by construction.
 *
 * The registration is not done here: `SuggestChanges.onCreate` calls the
 * `register` callback baked into the extension by `extensionsFor`. Building the
 * editor IS the registration, which is exactly the production path.
 */
async function mountSection(sectionId: string, content: string): Promise<Editor> {
  const element = document.createElement('div');
  document.body.appendChild(element);
  elements.push(element);
  let editor!: Editor;
  act(() => {
    editor = new Editor({
      element,
      content,
      extensions: [StarterKit, ...ctx!.extensionsFor(sectionId)],
    });
  });
  built.push(editor);
  // Tiptap emits `create` from a setTimeout, and `create` is what runs the
  // extension's `register` hook. So a section editor is NOT in the registry on
  // the tick it was constructed — in the app that gap is invisible (the mode is
  // applied at registration either way), but a test that reads the registry
  // synchronously sees an empty document and passes for the wrong reason.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return editor;
}

/** Type `text` at position 1 of `editor`, as a user would. */
function typeInto(editor: Editor, text: string) {
  act(() => {
    editor.commands.setTextSelection(1);
    editor.commands.insertContent(text);
  });
}

/** Select `length` characters from position 1 and delete them. */
function deleteFrom(editor: Editor, from: number, to: number) {
  act(() => {
    editor.commands.setTextSelection({ from, to });
    editor.commands.deleteSelection();
  });
}

afterEach(() => {
  cleanup();
  while (built.length) built.pop()!.destroy();
  while (elements.length) elements.pop()!.remove();
  ctx = null;
});

// ---------------------------------------------------------------------------
// The control
// ---------------------------------------------------------------------------

describe('the mode control', () => {
  it('starts in Editing — the document is not silently tracking', async () => {
    render(<Harness />);
    expect(screen.getByTestId('suggestion-mode-bar')).toHaveAttribute('data-mode', 'editing');
  });

  it('turns suggestion mode on in EVERY section, not just the focused one', async () => {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    const b = await mountSection('sec-b', '<p>Beta section</p>');

    act(() => {
      fireEvent.click(screen.getByText('Suggesting'));
    });

    expect(screen.getByTestId('suggestion-mode-bar')).toHaveAttribute('data-mode', 'suggesting');
    expect(isSuggestChangesEnabled(a.state)).toBe(true);
    expect(isSuggestChangesEnabled(b.state)).toBe(true);
  });

  it('brings a section that mounts LATER up in the same mode', async () => {
    render(<Harness />);
    act(() => {
      fireEvent.click(screen.getByText('Suggesting'));
    });
    const late = await mountSection('sec-late', '<p>Arrived late</p>');
    expect(isSuggestChangesEnabled(late.state)).toBe(true);
  });

  it('goes back to Editing and stops tracking', async () => {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    act(() => {
      fireEvent.click(screen.getByText('Suggesting'));
    });
    act(() => {
      fireEvent.click(screen.getByText('Editing'));
    });
    expect(isSuggestChangesEnabled(a.state)).toBe(false);
  });

  // Two axes, one pill. Viewing changes the SURFACE and clears tracking; if it
  // only cleared tracking the reader would still be sitting in the editor.
  it('Viewing switches the document to the reader and clears tracking', async () => {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    act(() => {
      fireEvent.click(screen.getByText('Suggesting'));
    });

    act(() => {
      fireEvent.click(screen.getByText('Viewing'));
    });

    expect(screen.getByTestId('view-mode')).toHaveTextContent('reader');
    expect(isSuggestChangesEnabled(a.state)).toBe(false);
    expect(screen.getByTestId('suggestion-mode-bar')).toHaveAttribute('data-mode', 'viewing');
  });

  it('Suggesting from the reader returns to a surface you can type on', async () => {
    render(<Harness initialMode={'reader' as ViewMode} />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    act(() => {
      fireEvent.click(screen.getByText('Suggesting'));
    });
    expect(screen.getByTestId('view-mode')).toHaveTextContent('editor');
    expect(isSuggestChangesEnabled(a.state)).toBe(true);
  });

  it('hides itself when the document cannot be edited', async () => {
    render(
      <SuggestionModeProvider user={{ id: 'user-ada', name: 'Ada Lovelace' }}>
        <SuggestionModeBar viewMode={'editor' as ViewMode} canEdit={false} />
      </SuggestionModeProvider>,
    );
    expect(screen.queryByTestId('suggestion-mode-bar')).toBeNull();
  });

  // A segment that cannot be honoured is the exact failure this task exists to
  // remove, so a host with nowhere to switch to does not get the segment.
  it('hides Viewing when the host cannot change surface', async () => {
    render(
      <SuggestionModeProvider user={{ id: 'user-ada', name: 'Ada Lovelace' }}>
        <SuggestionModeBar viewMode={'editor' as ViewMode} />
      </SuggestionModeProvider>,
    );
    expect(screen.queryByText('Viewing')).toBeNull();
    expect(screen.getByText('Suggesting')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

describe('the document-wide review list', () => {
  it('shows nothing to review before anyone suggests anything', async () => {
    render(<Harness />);
    await mountSection('sec-a', '<p>Alpha section</p>');
    expect(screen.queryAllByTestId('document-suggestions-pane-item')).toHaveLength(0);
  });

  it('renders no panel at all while the queue is empty', async () => {
    // The pane lives in the margin column beside the page. It used to render a
    // full "No suggestions" card the whole time the editor was open, so an
    // empty review queue permanently cost the document ~290px of width to
    // report that nothing had happened -- while SuggestionModeBar, directly
    // above it, was already saying whether Suggesting was on. Absent, not
    // empty: that is what gives the page its width back.
    render(<Harness />);
    await mountSection('sec-a', '<p>Alpha section</p>');

    expect(screen.queryByTestId('document-suggestions-pane')).toBeNull();
    expect(screen.queryByText('No suggestions')).toBeNull();
    // The mode control is NOT part of the pane and must survive its absence --
    // it is the thing that still tells the reader which mode they are in.
    expect(screen.getByText('Suggesting')).toBeTruthy();
  });

  it('brings the panel back as soon as there is something in it', async () => {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    expect(screen.queryByTestId('document-suggestions-pane')).toBeNull();

    act(() => {
      fireEvent.click(screen.getByText('Suggesting'));
    });
    typeInto(a, 'NEW ');

    expect(screen.getByTestId('document-suggestions-pane')).toBeTruthy();
    expect(screen.getAllByTestId('document-suggestions-pane-item').length).toBeGreaterThan(0);
  });

  it('lists a suggestion from ANY section, attributed to its author', async () => {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    const b = await mountSection('sec-b', '<p>Beta section</p>');
    act(() => {
      fireEvent.click(screen.getByText('Suggesting'));
    });

    typeInto(a, 'NEW ');
    typeInto(b, 'ALSO ');

    expect(screen.getAllByTestId('document-suggestions-pane-item')).toHaveLength(2);
    const authors = screen
      .getAllByTestId('document-suggestions-pane-suggestion-author')
      .map((el) => el.textContent);
    expect(authors).toEqual(['Ada Lovelace', 'Ada Lovelace']);
  });

  // The reason it is document-wide: with a per-editor panel a reviewer had to
  // visit each section to discover that a change had been proposed in it.
  it('an untracked edit produces no suggestion', async () => {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    typeInto(a, 'DIRECT ');
    expect(screen.queryAllByTestId('document-suggestions-pane-item')).toHaveLength(0);
    expect(a.getText()).toContain('DIRECT');
  });
});

// ---------------------------------------------------------------------------
// Accept / reject — the part that must apply the RIGHT change
// ---------------------------------------------------------------------------

describe('accept and reject from the list', () => {
  async function setupTwoSections() {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    const b = await mountSection('sec-b', '<p>Beta section</p>');
    act(() => {
      fireEvent.click(screen.getByText('Suggesting'));
    });
    return { a, b };
  }

  it('accepting an insertion keeps the text and clears the mark', async () => {
    const { a } = await setupTwoSections();
    typeInto(a, 'NEW ');

    act(() => {
      fireEvent.click(screen.getByText('Accept'));
    });

    expect(a.getText()).toContain('NEW');
    expect(screen.queryAllByTestId('document-suggestions-pane-item')).toHaveLength(0);
  });

  it('rejecting an insertion removes the text again', async () => {
    const { a } = await setupTwoSections();
    typeInto(a, 'NEW ');

    act(() => {
      fireEvent.click(screen.getByText('Reject'));
    });

    expect(a.getText()).not.toContain('NEW');
    expect(a.getText()).toContain('Alpha section');
    expect(screen.queryAllByTestId('document-suggestions-pane-item')).toHaveLength(0);
  });

  it('accepting a deletion actually removes the words', async () => {
    const { a } = await setupTwoSections();
    // "Alpha section" — drop "Alpha " (doc positions are 1-based).
    deleteFrom(a, 1, 7);
    expect(a.getText()).toContain('Alpha'); // still there: only SUGGESTED gone

    act(() => {
      fireEvent.click(screen.getByText('Accept'));
    });
    expect(a.getText()).not.toContain('Alpha');
  });

  it('rejecting a deletion restores the words', async () => {
    const { a } = await setupTwoSections();
    deleteFrom(a, 1, 7);

    act(() => {
      fireEvent.click(screen.getByText('Reject'));
    });
    expect(a.getText()).toContain('Alpha section');
  });

  // The routing claim. Two sections, two suggestions, one editor each: resolving
  // one must not reach into the other. A single-editor panel could not get this
  // wrong because it had nowhere else to go; a document-wide one can.
  it('resolves in the section that holds the suggestion, and only there', async () => {
    const { a, b } = await setupTwoSections();
    typeInto(a, 'AAA ');
    typeInto(b, 'BBB ');

    const items = screen.getAllByTestId('document-suggestions-pane-item');
    expect(items).toHaveLength(2);

    // Accept whichever row carries the sec-b text; assert by content rather
    // than by index, so a change of ordering does not quietly test nothing.
    const bRow = items.find((el) => el.textContent?.includes('BBB'));
    expect(bRow, 'no row for the sec-b suggestion').toBeTruthy();
    act(() => {
      fireEvent.click(bRow!.querySelector('[data-testid="document-suggestions-pane-suggestion-accept"]')!);
    });

    expect(b.getText()).toContain('BBB');
    // sec-a untouched: still one open suggestion, still marked.
    expect(screen.getAllByTestId('document-suggestions-pane-item')).toHaveLength(1);
    expect(a.getText()).toContain('AAA');
  });

  it('accept all clears every section at once', async () => {
    const { a, b } = await setupTwoSections();
    typeInto(a, 'AAA ');
    typeInto(b, 'BBB ');

    act(() => {
      fireEvent.click(screen.getByTestId('document-suggestions-pane-accept-all'));
    });

    expect(screen.queryAllByTestId('document-suggestions-pane-item')).toHaveLength(0);
    expect(a.getText()).toContain('AAA');
    expect(b.getText()).toContain('BBB');
  });

  it('reject all returns every section to what it said before', async () => {
    const { a, b } = await setupTwoSections();
    typeInto(a, 'AAA ');
    typeInto(b, 'BBB ');

    act(() => {
      fireEvent.click(screen.getByTestId('document-suggestions-pane-reject-all'));
    });

    expect(screen.queryAllByTestId('document-suggestions-pane-item')).toHaveLength(0);
    expect(a.getText()).toBe('Alpha section');
    expect(b.getText()).toBe('Beta section');
  });

  // When a section unmounts, its suggestions leave the list with it — a
  // collapsed section, a section scrolled out of a virtualised list. That is
  // correct: they are not gone, they are unreachable, and offering a button
  // that cannot act is the failure this surface exists to remove.
  it('drops the rows for a section that is no longer mounted', async () => {
    const { a } = await setupTwoSections();
    typeInto(a, 'AAA ');
    expect(screen.getAllByTestId('document-suggestions-pane-item')).toHaveLength(1);

    act(() => {
      a.destroy();
    });

    expect(screen.queryAllByTestId('document-suggestions-pane-item')).toHaveLength(0);
  });

  // And a caller holding a snapshot from before that gets an error, not a
  // silent no-op. The AI-proposal path resolves suggestions this way.
  it('refuses to resolve a suggestion whose section has gone', async () => {
    const { a } = await setupTwoSections();
    typeInto(a, 'AAA ');
    const stale = ctx!.suggestions().find((s) => s.sectionId === 'sec-a');
    expect(stale, 'no suggestion to go stale').toBeTruthy();

    act(() => {
      a.destroy();
    });

    expect(() => ctx!.acceptOne(stale!)).toThrow(/not mounted/i);
    expect(() => ctx!.rejectOne(stale!)).toThrow(/not mounted/i);
  });
});

// ---------------------------------------------------------------------------
// Collaboration
// ---------------------------------------------------------------------------

describe('suggestions from other people', () => {
  // The CRDT-safety claim, at the level this suite can reach: a suggestion that
  // arrives on a section editor without going through the local dispatch path
  // still shows up in the list, with the OTHER author's name on it. That is the
  // shape a y-prosemirror update has — an ordinary transaction applied to the
  // local state — and it is why the list re-reads per transaction instead of
  // being told about local edits.
  it('lists a peer’s suggestion, attributed to the peer', async () => {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');

    act(() => {
      const mark = a.schema.marks[SUGGESTION_INSERT_MARK]!.create({
        user: 'user-bo',
        username: 'Bo Chen',
        date: Date.now(),
      });
      const tr = a.state.tr.insert(1, a.schema.text('PEER ', [mark]));
      a.view.dispatch(tr);
    });

    const rows = screen.getAllByTestId('document-suggestions-pane-item');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain('Bo Chen');
    expect(rows[0]!.textContent).toContain('PEER');
  });

  it('lets me accept a peer’s suggestion', async () => {
    render(<Harness />);
    const a = await mountSection('sec-a', '<p>Alpha section</p>');
    act(() => {
      const mark = a.schema.marks[SUGGESTION_INSERT_MARK]!.create({
        user: 'user-bo',
        username: 'Bo Chen',
        date: Date.now(),
      });
      a.view.dispatch(a.state.tr.insert(1, a.schema.text('PEER ', [mark])));
    });

    act(() => {
      fireEvent.click(screen.getByText('Accept'));
    });

    expect(a.getText()).toContain('PEER');
    expect(screen.queryAllByTestId('document-suggestions-pane-item')).toHaveLength(0);
  });
});
