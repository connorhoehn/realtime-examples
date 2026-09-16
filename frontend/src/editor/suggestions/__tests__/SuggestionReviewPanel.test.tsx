// frontend/src/editor/suggestions/__tests__/SuggestionReviewPanel.test.tsx

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import SuggestionReviewPanel from '../SuggestionReviewPanel';
import { listSuggestions } from '../listSuggestions';
import { authorSuggestionsAs } from '../SuggestChanges';
import { formatSuggestionAuthor } from '../suggestionAuthor';
import { AUTHOR_A, createTestEditor, textOf, type TestEditorHandle } from './testEditor';

const HELLO = '<p>Hello brave world</p>';

let handle: TestEditorHandle | null = null;

afterEach(() => {
  cleanup();
  handle?.destroy();
  handle = null;
});

function setup() {
  handle = createTestEditor({ content: HELLO });
  const { editor } = handle;
  render(<SuggestionReviewPanel editor={editor} />);
  return editor;
}

describe('SuggestionReviewPanel', () => {
  it('invites the reader to turn the mode on when there is nothing to review', () => {
    setup();
    expect(screen.getByText(/Turn on suggestion mode/i)).toBeInTheDocument();
  });

  it('turns suggestion mode on from the switch', async () => {
    const user = userEvent.setup();
    const editor = setup();

    await user.click(screen.getByTestId('suggestion-mode-switch'));

    await act(async () => {
      editor.commands.deleteRange({ from: 7, to: 13 });
    });

    // The edit became a suggestion rather than a deletion.
    expect(textOf(editor)).toBe('Hello brave world');
    // Scoped to the panel: the editor's own <del> is in the document too.
    const list = within(screen.getByTestId('suggestion-review-panel-list'));
    expect(list.getByText(AUTHOR_A.name)).toBeInTheDocument();
    // The row previews the words the author proposes removing.
    expect(list.getByText(/brave/)).toBeInTheDocument();
  });

  it('accepts a single suggestion from its row', async () => {
    const user = userEvent.setup();
    const editor = setup();

    await act(async () => {
      editor.commands.setSuggestionMode(true);
      editor.commands.deleteRange({ from: 7, to: 13 });
    });

    const [suggestion] = listSuggestions(editor.state.doc);
    await user.click(screen.getByTestId(`suggestion-${suggestion!.key}-accept`));

    expect(textOf(editor)).toBe('Hello world');
    expect(screen.queryByTestId('suggestion-review-panel-list')).not.toBeInTheDocument();
  });

  it('rejects everything at once', async () => {
    const user = userEvent.setup();
    const editor = setup();

    await act(async () => {
      editor.commands.setSuggestionMode(true);
      editor.commands.deleteRange({ from: 7, to: 13 });
      editor.commands.insertContentAt(6, ' bold');
    });

    await user.click(screen.getByTestId('suggestion-review-panel-reject-all'));

    expect(textOf(editor)).toBe('Hello brave world');
    expect(listSuggestions(editor.state.doc)).toHaveLength(0);
  });

  // An agent run's marks carry the agent as their user id, but the NAME on them
  // is the person who asked for the edit — they are who a reviewer needs to
  // talk to. "Haiku" says which engine ran, which is not a question anybody
  // reviewing a document is asking.
  it('attributes a suggestion from an agent run to the person who triggered it', () => {
    handle = createTestEditor({ content: HELLO });
    const { editor } = handle;
    act(() => {
      authorSuggestionsAs(
        editor,
        {
          id: 'agent:haiku',
          name: formatSuggestionAuthor({ person: 'Eve', model: 'Haiku' }),
        },
        () => {
          editor.commands.insertContentAt(6, 'brief ');
        },
      );
    });

    render(<SuggestionReviewPanel editor={editor} />);

    const author = screen.getByTestId(
      `suggestion-${listSuggestions(editor.state.doc)[0]!.key}-author`,
    );
    expect(author).toHaveTextContent('Eve');
    // Person first, so the card's truncation spends itself on the model.
    expect(author.textContent?.startsWith('Eve')).toBe(true);
    expect(author.textContent?.startsWith('Haiku')).toBe(false);
  });

  // The card clips the author row in CSS, so the name has to be in the DOM
  // whole — that is what keeps it readable to a screen reader and recoverable
  // on hover. The failure this guards is a name shortened in JS, where the
  // person is gone for good and no amount of width brings them back.
  it('keeps a long person name intact for the card to truncate', () => {
    const person = 'Evangelina Marchetti-Okonkwo';
    handle = createTestEditor({ content: HELLO });
    const { editor } = handle;
    act(() => {
      authorSuggestionsAs(
        editor,
        { id: 'agent:haiku', name: formatSuggestionAuthor({ person, model: 'Haiku' }) },
        () => {
          editor.commands.insertContentAt(6, 'brief ');
        },
      );
    });

    render(<SuggestionReviewPanel editor={editor} />);

    const author = screen.getByTestId(
      `suggestion-${listSuggestions(editor.state.doc)[0]!.key}-author`,
    );
    expect(author.textContent).toContain(person);
    expect(author.textContent?.indexOf(person)).toBe(0);
  });

  it('hides the resolve controls when the reader cannot resolve', async () => {
    handle = createTestEditor({ content: HELLO });
    const { editor } = handle;
    act(() => {
      editor.commands.setSuggestionMode(true);
      editor.commands.deleteRange({ from: 7, to: 13 });
    });

    render(<SuggestionReviewPanel editor={editor} canResolve={false} />);

    expect(screen.getByTestId('suggestion-review-panel-list')).toBeInTheDocument();
    expect(screen.queryByTestId('suggestion-review-panel-accept-all')).not.toBeInTheDocument();
  });
});
