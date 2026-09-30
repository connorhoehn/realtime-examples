// A block the suggestion made WHOLE goes with it.
//
// The bug this pins (live, a DM `/doc make sure to add your basic recipe
// style` against an empty page): the document agent writes its proposal
// straight into the Y.Doc, so a proposed heading or list arrives as a new block
// whose TEXT carries the insertion mark — there is no anchor in the block
// before it, the way the editor marks a block it splits off itself. Reject
// deleted the text and left the block: an empty heading per proposed heading,
// and (because platform-api wrote lists bare) every bullet stayed. The card's
// Reject, the strip's Discard and the Suggestions tab all land here, through the
// registry's `rejectOne`, so the page must come back as it was.
//
// Content is seeded as the marks y-sync hands the editor (the `<ins>`/`<del>`
// parse rules), so what is tested is exactly what the agent's write looks like.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';

import { listSuggestions } from '..';
import { SuggestionModeProvider, useSuggestionModeOptional, type SuggestionModeValue } from '../SuggestionModeContext';
import { useRunSuggestionReview } from '../../../hooks/useRunSuggestionReview';
import type { AgentRunStatus } from '../../../hooks/useAgentRunStatus';
import { createTestEditor, type TestEditorHandle } from './testEditor';

const AGENT = 'agent:haiku~run-7';
const DATE = 1790770742992;
const ins = (text: string, user = AGENT) =>
  `<ins data-suggestion-user="${user}" data-suggestion-username="Alice Chen (powered by Haiku)" data-suggestion-date="${DATE}">${text}</ins>`;
const del = (text: string, user = AGENT) =>
  `<del data-suggestion-user="${user}" data-suggestion-username="Alice Chen (powered by Haiku)" data-suggestion-date="${DATE}">${text}</del>`;
const ZWS = '​';

/** The recipe run, as platform-api now writes it into a page that had an intro and an outro. */
const RECIPE = [
  '<p>Intro</p>',
  `<h2>${ins('Recipe Format')}</h2>`,
  `<ul><li><p>${ins('Ingredients (with quantities and units)')}</p></li><li><p>${ins('Instructions (numbered steps)')}</p></li></ul>`,
  // A replace into a block that was EMPTY: a delete-marked anchor, so it is a replace, not a new block.
  `<p>${del(ZWS)}${ins('Filled in')}</p>`,
  '<p>Outro</p>',
].join('');

/** Block kinds and their text, top to bottom. */
function shape(editor: Editor): string[] {
  const out: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isTextblock) { out.push(`${node.type.name}:${node.textContent}`); return false; }
    if (node.type.name !== 'listItem') out.push(node.type.name);
    return true;
  });
  return out;
}

let open: TestEditorHandle[] = [];
const editorWith = (content: string) => { const h = createTestEditor({ content }); open.push(h); return h.editor; };
const onlySuggestion = (editor: Editor) => {
  const all = listSuggestions(editor.state.doc);
  expect(all.map((s) => s.key)).toEqual([`${AGENT}@${DATE}`]);
  return all[0]!;
};

describe('reject / accept of a suggestion that made whole blocks', () => {
  afterEach(() => { open.forEach((h) => h.destroy()); open = []; });

  it('reject removes the proposed heading and list, keeps the replaced-into block empty, and leaves nothing marked', () => {
    const editor = editorWith(RECIPE);
    expect(shape(editor)).toEqual([
      'paragraph:Intro', 'heading:Recipe Format', 'bulletList',
      'paragraph:Ingredients (with quantities and units)', 'paragraph:Instructions (numbered steps)',
      `paragraph:${ZWS}Filled in`, 'paragraph:Outro',
    ]);
    editor.commands.rejectSuggestion(onlySuggestion(editor).id);
    expect(shape(editor)).toEqual(['paragraph:Intro', 'paragraph:', 'paragraph:Outro']);
    expect(listSuggestions(editor.state.doc)).toEqual([]);
  });

  it('accept keeps every block, unmarked, and drops the anchor', () => {
    const editor = editorWith(RECIPE);
    editor.commands.acceptSuggestion(onlySuggestion(editor).id);
    expect(shape(editor)).toEqual([
      'paragraph:Intro', 'heading:Recipe Format', 'bulletList',
      'paragraph:Ingredients (with quantities and units)', 'paragraph:Instructions (numbered steps)',
      'paragraph:Filled in', 'paragraph:Outro',
    ]);
    expect(listSuggestions(editor.state.doc)).toEqual([]);
  });

  it('accepting a proposed deletion of a whole block removes the block, not just its text', () => {
    const editor = editorWith(`<p>Keep</p><p>${del('Drop this')}</p><p>Also keep</p>`);
    editor.commands.acceptSuggestion(onlySuggestion(editor).id);
    expect(shape(editor)).toEqual(['paragraph:Keep', 'paragraph:Also keep']);
  });

  it('another author\'s item in the same list stays when this run is rejected', () => {
    const editor = editorWith(`<p>Intro</p><ul><li><p>${ins('Agent item')}</p></li><li><p>${ins('Bo item', 'user-bo')}</p></li></ul>`);
    const agent = listSuggestions(editor.state.doc).find((s) => s.key.startsWith(AGENT))!;
    editor.commands.rejectSuggestion(agent.id);
    // (The trailing empty paragraph is StarterKit's TrailingNode, after a document that ends in a list.)
    expect(shape(editor)).toEqual(['paragraph:Intro', 'bulletList', 'paragraph:Bo item', 'paragraph:']);
  });

  it('a proposal that is the whole document leaves an empty page — one empty paragraph, as it started', () => {
    for (const content of [
      `<ul><li><p>${ins('Only item')}</p></li></ul>`,
      `<h1>${ins('Recipe Style')}</h1><ul><li><p>${ins('Simple ingredients')}</p></li></ul><p>${ins('Prep time:')}</p>`,
      `<p>${ins('Only paragraph')}</p>`,
    ]) {
      const editor = editorWith(content);
      expect(() => editor.commands.rejectSuggestion(onlySuggestion(editor).id)).not.toThrow();
      expect(shape(editor)).toEqual(['paragraph:']);
      expect(listSuggestions(editor.state.doc)).toEqual([]);
    }
  });

  it('the editor\'s own split-and-type suggestion still rejects cleanly', () => {
    const editor = editorWith('<p>Hello</p>');
    editor.commands.setSuggestionMode(true);
    editor.commands.setTextSelection(6);
    editor.commands.splitBlock();
    editor.commands.insertContent('World');
    const [s] = listSuggestions(editor.state.doc);
    editor.commands.rejectSuggestion(s!.id);
    expect(shape(editor)).toEqual(['paragraph:Hello']);
  });
});

// The run card in the conversation: its Reject resolves the marks in the open
// document through the registry — the same `rejectOne` — and the page is empty again.
describe('the DM run card\'s Reject', () => {
  let ctx: SuggestionModeValue | null = null;
  let cardReject: ((key: string) => void) | null = null;
  let runStatus: AgentRunStatus | undefined;
  const built: Editor[] = [];
  const elements: HTMLElement[] = [];

  function Harness() {
    ctx = useSuggestionModeOptional();
    const review = useRunSuggestionReview({
      runs: [{ runId: 'run-7', pipelineId: 'document-agent-edit', documentId: 'doc-1' }],
      statusFor: () => runStatus,
      idToken: 'tok',
      byName: 'Alice',
      documentId: 'doc-1',
    });
    cardReject = (key) => review('run-7', 'reject', { key, documentId: 'doc-1' });
    return null;
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ review: { decision: 'reject' } }), { status: 200 })));
  });
  afterEach(() => {
    cleanup();
    while (built.length) built.pop()!.destroy();
    while (elements.length) elements.pop()!.remove();
    vi.unstubAllGlobals();
  });

  it('takes the run\'s heading and bullets back out of an empty page', async () => {
    render(<SuggestionModeProvider user={{ id: 'dev-alice', name: 'Alice' }}><Harness /></SuggestionModeProvider>);
    const element = document.createElement('div');
    document.body.appendChild(element);
    elements.push(element);
    let editor!: Editor;
    act(() => {
      editor = new Editor({
        element,
        content: `<h2>${ins('Recipe Format')}</h2><ul><li><p>${ins('Simple ingredients')}</p></li><li><p>${ins('Easy steps')}</p></li></ul><p></p>`,
        extensions: [StarterKit, ...ctx!.extensionsFor('canvas')],
      });
    });
    built.push(editor);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const key = `${AGENT}@${DATE}`;
    expect(ctx!.suggestionsWithKey(key)).toHaveLength(1);
    runStatus = { phase: 'completed', suggestion: { key, documentId: 'doc-1', applied: 3 } };

    await act(async () => { cardReject!(key); });

    expect(shape(editor)).toEqual(['paragraph:']);
    expect(ctx!.suggestions()).toEqual([]);
  });
});
