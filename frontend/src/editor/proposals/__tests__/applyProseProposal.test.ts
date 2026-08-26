// frontend/src/editor/proposals/__tests__/applyProseProposal.test.ts
//
// Staging an AI proposal into real prose, through the real Tiptap dispatch path.
//
// The headline case is the LAST describe block: two AI proposals drafted inside
// the same ten-minute window must stay two separable suggestions. Suggestion
// identity is `user@date` with the date bucketed to ten minutes — deliberately,
// so a human's burst of typing reads as one change — and that same bucketing
// would silently fuse two unrelated AI proposals into one blob a reviewer could
// only accept or reject wholesale.

import { describe, it, expect, afterEach } from 'vitest';

import { listSuggestions } from '../../suggestions';
import {
  createTestEditor,
  textOf,
  T0,
  type TestEditorHandle,
} from '../../suggestions/__tests__/testEditor';
import {
  stageProseProposal,
  findQuoteRanges,
  editorPlainText,
  describeProseStageFailure,
  type ProseProposal,
} from '../applyProseProposal';

let open: TestEditorHandle[] = [];
function editorFor(options: Parameters<typeof createTestEditor>[0] = {}) {
  const handle = createTestEditor(options);
  open.push(handle);
  return handle;
}
afterEach(() => {
  open.forEach((h) => h.destroy());
  open = [];
});

function proposal(over: Partial<ProseProposal> = {}): ProseProposal {
  return {
    kind: 'prose',
    proposalId: 'p-1',
    sectionId: 'sec-a',
    edits: [{ anchorQuote: 'brave', replacement: 'bold' }],
    ...over,
  };
}

describe('quote resolution', () => {
  it('finds a quote and reports the range it occupies', () => {
    const { editor } = editorFor({ content: '<p>Hello brave world</p>' });
    const ranges = findQuoteRanges(editor, 'brave');
    expect(ranges).toHaveLength(1);
    expect(editor.state.doc.textBetween(ranges[0]!.from, ranges[0]!.to)).toBe('brave');
  });

  it('resolves a quote that spans a paragraph boundary', () => {
    const { editor } = editorFor({ content: '<p>first line</p><p>second line</p>' });
    // The snapshot the model reads joins blocks with a newline, so a quote it
    // copies across the seam must resolve here too.
    expect(editorPlainText(editor)).toBe('first line\nsecond line');
    expect(findQuoteRanges(editor, 'line\nsecond')).toHaveLength(1);
  });

  it('reports EVERY occurrence rather than picking one', () => {
    const { editor } = editorFor({ content: '<p>the cat sat on the mat</p>' });
    expect(findQuoteRanges(editor, 'the ')).toHaveLength(2);
  });
});

describe('staging a proposal', () => {
  it('marks the change as a suggestion instead of making it', () => {
    const { editor } = editorFor({ content: '<p>Hello brave world</p>' });

    const result = stageProseProposal(editor, proposal());

    expect(result).toMatchObject({ ok: true, editsApplied: 1 });
    // The original text is still there — marked, not removed. That is what makes
    // this reviewable rather than an unreviewed AI rewrite.
    expect(textOf(editor)).toContain('brave');
    expect(textOf(editor)).toContain('bold');

    const suggestions = listSuggestions(editor.state.doc);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.kind).toBe('replace');
  });

  it('attributes the marks to the PROPOSAL, not to the human whose editor applied it', () => {
    const { editor } = editorFor({ content: '<p>Hello brave world</p>' });
    stageProseProposal(editor, proposal({ proposalId: 'abc-123' }));

    const [suggestion] = listSuggestions(editor.state.doc);
    // Without this the document would show a person proposing an edit they
    // never wrote — and unreviewed marks are visible to every collaborator.
    expect(suggestion!.id.user).toBe('ai:abc-123');
    expect(suggestion!.id.user).not.toBe('user-ada');
  });

  it('leaves the editor in the mode it found it in', () => {
    const { editor } = editorFor({ content: '<p>Hello brave world</p>' });
    stageProseProposal(editor, proposal());

    // Suggestion mode was off; staging turned it on and must have put it back,
    // or the user's next keystroke silently becomes a tracked change.
    editor.commands.insertContentAt(1, 'X');
    const authors = listSuggestions(editor.state.doc).map((s) => s.id.user);
    expect(authors).not.toContain('user-ada');
  });

  it('applies multiple edits without invalidating each other', () => {
    const { editor } = editorFor({ content: '<p>alpha beta gamma</p>' });

    const result = stageProseProposal(
      editor,
      proposal({
        edits: [
          { anchorQuote: 'alpha', replacement: 'ALPHA' },
          { anchorQuote: 'gamma', replacement: 'GAMMA' },
        ],
      }),
    );

    expect(result).toMatchObject({ ok: true, editsApplied: 2 });
    expect(textOf(editor)).toContain('ALPHA');
    expect(textOf(editor)).toContain('GAMMA');
  });
});

describe('staging refuses rather than guessing', () => {
  it('refuses when the section has no mounted editor', () => {
    const result = stageProseProposal(null, proposal());
    expect(result).toMatchObject({ ok: false, reason: 'no-editor' });
    expect(describeProseStageFailure(result)).toContain('sec-a');
  });

  it('refuses when the quoted text is gone, instead of editing something else', () => {
    const { editor } = editorFor({ content: '<p>Hello world</p>' });
    const result = stageProseProposal(editor, proposal());
    expect(result).toMatchObject({ ok: false, reason: 'not-found' });
    expect(textOf(editor)).toBe('Hello world');
  });

  it('refuses an ambiguous quote rather than picking an occurrence', () => {
    const { editor } = editorFor({ content: '<p>the cat sat on the mat</p>' });
    const result = stageProseProposal(editor, proposal({ edits: [{ anchorQuote: 'the ', replacement: 'a ' }] }));
    expect(result).toMatchObject({ ok: false, reason: 'ambiguous', occurrences: 2 });
    expect(textOf(editor)).toBe('the cat sat on the mat');
  });

  it('applies NOTHING when only some edits resolve', () => {
    const { editor } = editorFor({ content: '<p>alpha beta gamma</p>' });
    const before = textOf(editor);

    const result = stageProseProposal(
      editor,
      proposal({
        edits: [
          { anchorQuote: 'alpha', replacement: 'ALPHA' },
          { anchorQuote: 'not in the document', replacement: 'x' },
        ],
      }),
    );

    expect(result.ok).toBe(false);
    // A half-applied proposal shows a partial change with no sign the rest was
    // dropped, which is worse than refusing outright.
    expect(textOf(editor)).toBe(before);
    expect(listSuggestions(editor.state.doc)).toHaveLength(0);
  });
});

describe('two AI proposals never merge into one', () => {
  it('stays separable inside the same ten-minute identity bucket', () => {
    const { editor, setNow } = editorFor({ content: '<p>alpha beta gamma</p>' });

    setNow(T0);
    stageProseProposal(editor, proposal({ proposalId: 'first', edits: [{ anchorQuote: 'alpha', replacement: 'ALPHA' }] }));

    // Eight minutes later — the SAME ten-minute bucket. A shared author id here
    // would produce one identity, one suggestion, and a reviewer who accepted
    // one change would silently accept the other too.
    setNow(T0 + 8 * 60 * 1000);
    stageProseProposal(editor, proposal({ proposalId: 'second', edits: [{ anchorQuote: 'gamma', replacement: 'GAMMA' }] }));

    const suggestions = listSuggestions(editor.state.doc);
    expect(suggestions).toHaveLength(2);
    expect(new Set(suggestions.map((s) => s.id.user))).toEqual(
      new Set(['ai:first', 'ai:second']),
    );
    expect(new Set(suggestions.map((s) => s.key)).size).toBe(2);
  });

  it('lets a human accept one AI proposal without accepting the other', () => {
    const { editor, setNow } = editorFor({ content: '<p>alpha beta gamma</p>' });

    setNow(T0);
    stageProseProposal(editor, proposal({ proposalId: 'first', edits: [{ anchorQuote: 'alpha', replacement: 'ALPHA' }] }));
    setNow(T0 + 60 * 1000);
    stageProseProposal(editor, proposal({ proposalId: 'second', edits: [{ anchorQuote: 'gamma', replacement: 'GAMMA' }] }));

    const first = listSuggestions(editor.state.doc).find((s) => s.id.user === 'ai:first')!;
    editor.commands.acceptSuggestion(first.id);

    const text = textOf(editor);
    expect(text).toContain('ALPHA');
    expect(text).not.toContain('alpha');
    // The second proposal is untouched: still a suggestion, both texts present.
    expect(text).toContain('gamma');
    expect(text).toContain('GAMMA');
    expect(listSuggestions(editor.state.doc).map((s) => s.id.user)).toEqual(['ai:second']);
  });
});
