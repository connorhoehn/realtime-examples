// Resolving a suggestion in the MARGIN records the verdict on the run that
// proposed it — so the card in the conversation cannot go on to claim the
// opposite.
//
// The bug this pins: accepting or rejecting in the gutter was a purely local
// editor transaction that told nobody. The run's `review` field is written only
// by `POST /api/pipelines/:id/runs/:runId/review`, and the only callers were
// the two run-card handlers. So a rejected suggestion left a card still
// offering Accept, and pressing it recorded an ACCEPTANCE of a change that was
// no longer in the document and started a pipeline run to apply marks that were
// already gone.
//
// Real Tiptap editors throughout: the join runs on the suggestion KEY the marks
// actually carry (`${user}@${bucket}`), and a stand-in editor would let the test
// agree with itself about what that key is.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';

import {
  SuggestionModeProvider,
  useSuggestionModeOptional,
  type SuggestionModeValue,
} from '../SuggestionModeContext';
import { authorSuggestionsAs } from '../SuggestChanges';
import { useRunSuggestionReview, PARTIAL_REVIEW_NOTE } from '../../../hooks/useRunSuggestionReview';
import type { AgentRunStatus, AgentRunSuggestion } from '../../../hooks/useAgentRunStatus';
import { PLATFORM_API_URL } from '../../../utils/platformApi';

const RUN_ID = 'run-7';
const PIPELINE_ID = 'document-agent-edit';
const DOCUMENT_ID = 'doc-1';
/** The agent whose edits these are — the `user` half of every suggestion key it writes. */
const AGENT = 'agent:haiku';

let ctx: SuggestionModeValue | null = null;
/** The card's Accept / Reject, as the conversation panel would call it. */
let cardReview: ((decision: 'accept' | 'reject', suggestion: Pick<AgentRunSuggestion, 'key' | 'documentId'>) => void) | null = null;
/** What the run's status says right now — the card's view of the world. */
let runStatus: AgentRunStatus | undefined;
/** Everything the reader was told, and how loudly. */
let notices: Array<[string, 'success' | 'info' | 'error']> = [];

const built: Editor[] = [];
const elements: HTMLElement[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

function Harness() {
  ctx = useSuggestionModeOptional();
  const review = useRunSuggestionReview({
    runs: [{ runId: RUN_ID, pipelineId: PIPELINE_ID, documentId: DOCUMENT_ID }],
    statusFor: () => runStatus,
    idToken: 'tok',
    byName: 'Grace',
    documentId: DOCUMENT_ID,
    notify: (message, type) => { notices.push([message, type]); },
  });
  cardReview = (decision, suggestion) => review(RUN_ID, decision, suggestion);
  return null;
}

/** The document and its conversation under one registry, as a page mounts them. */
function Page() {
  return (
    <SuggestionModeProvider user={{ id: 'u-grace', name: 'Grace' }}>
      <Harness />
    </SuggestionModeProvider>
  );
}

/**
 * A section editor holding one suggestion written by the agent, exactly as the
 * pipeline's `mode: 'suggest'` apply step writes it: suggestion mode on, the
 * author overridden to the agent, then an insertion.
 */
async function mountSectionWithAgentSuggestion(sectionId: string, text: string): Promise<Editor> {
  const element = document.createElement('div');
  document.body.appendChild(element);
  elements.push(element);
  let editor!: Editor;
  act(() => {
    editor = new Editor({ element, content: '<p>Existing text.</p>', extensions: [StarterKit, ...ctx!.extensionsFor(sectionId)] });
  });
  built.push(editor);
  // Tiptap emits `create` from a setTimeout, and `create` runs the `register`
  // hook — the editor is not in the provider's registry until it has fired.
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  act(() => {
    authorSuggestionsAs(editor, { id: AGENT, name: 'Grace (powered by Haiku)' }, () => {
      editor.commands.setTextSelection(1);
      editor.commands.insertContent(text);
    });
  });
  return editor;
}

function reviewCalls(): Array<{ url: string; body: Record<string, unknown> }> {
  return fetchMock.mock.calls
    .map(([url, init]) => ({ url: String(url), init: init as RequestInit }))
    .filter(({ url }) => url.endsWith(`/runs/${RUN_ID}/review`))
    .map(({ url, init }) => ({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> }));
}

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ runId: RUN_ID, pipelineId: PIPELINE_ID, review: { decision: 'reject', by: 'u-grace', at: 't' } }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  runStatus = undefined;
  notices = [];
});

afterEach(() => {
  cleanup();
  while (built.length) built.pop()!.destroy();
  while (elements.length) elements.pop()!.remove();
  ctx = null;
  cardReview = null;
  vi.unstubAllGlobals();
});

describe('a verdict reached in the margin', () => {
  it('records itself on the run that wrote the suggestion, without sending an agent back in', async () => {
    render(<Page />);
    await mountSectionWithAgentSuggestion('sec-a', 'A proposed sentence. ');

    const [suggestion] = ctx!.suggestions();
    expect(suggestion).toBeDefined();
    expect(suggestion!.key.startsWith(`${AGENT}@`)).toBe(true);
    // The card is looking at the same run, and its status names that key.
    runStatus = { phase: 'completed', suggestion: { key: suggestion!.key, documentId: DOCUMENT_ID, applied: 1 } };

    await act(async () => { ctx!.rejectOne(suggestion!); });

    const calls = reviewCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${PLATFORM_API_URL}/api/pipelines/${PIPELINE_ID}/runs/${RUN_ID}/review`);
    expect(calls[0]!.body).toMatchObject({ decision: 'reject', suggestionKey: suggestion!.key, documentId: DOCUMENT_ID, byName: 'Grace' });
    // The marks were resolved by the editor. Asking platform-api to resolve
    // them again is what left a no-op run joining the document as a
    // collaborator and leaving.
    expect(calls[0]!.body.applyServerSide).toBeUndefined();
    // And it is really gone from the document, so the margin agrees.
    expect(ctx!.suggestions()).toHaveLength(0);
  });

  it('leaves the card unable to claim the opposite decision, and says so calmly', async () => {
    render(<Page />);
    await mountSectionWithAgentSuggestion('sec-a', 'A proposed sentence. ');
    const [suggestion] = ctx!.suggestions();
    const key = suggestion!.key;
    runStatus = { phase: 'completed', suggestion: { key, documentId: DOCUMENT_ID, applied: 1 } };

    await act(async () => { ctx!.rejectOne(suggestion!); });
    expect(reviewCalls()).toHaveLength(1);
    expect(reviewCalls()[0]!.body.decision).toBe('reject');

    // The race: the card was pressed before the reviewed frame reached it, so
    // its status still offers both buttons and this Accept is in flight against
    // a record that already says "reject". The server refuses it (409) — the
    // record is NOT overwritten.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'These suggestions were already rejected by Grace, so they are no longer in the document.' }), { status: 409 }),
    );
    await act(async () => { cardReview!('accept', { key, documentId: DOCUMENT_ID }); });
    await act(async () => { await Promise.resolve(); });

    const calls = reviewCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toMatchObject({ decision: 'accept', suggestionKey: key });
    // The reader did nothing wrong — they pressed what the card offered — so
    // what they hear is what actually happened, not a failure.
    expect(notices).toContainEqual(['These suggestions were already rejected by Grace, so they are no longer in the document.', 'info']);
    expect(notices.some(([, type]) => type === 'error')).toBe(false);
  });

  it('does not report a run whose verdict is already recorded', async () => {
    render(<Page />);
    await mountSectionWithAgentSuggestion('sec-a', 'A proposed sentence. ');
    const [suggestion] = ctx!.suggestions();
    runStatus = {
      phase: 'completed',
      suggestion: { key: suggestion!.key, documentId: DOCUMENT_ID, applied: 1 },
      review: { decision: 'accept', by: 'u-bob', byName: 'Bob', at: 't' },
    };

    await act(async () => { ctx!.rejectOne(suggestion!); });

    // Bob's record stands. A later resolve of leftover marks must not overwrite
    // it — the first verdict is the one that counts, here and on the server.
    expect(reviewCalls()).toHaveLength(0);
  });

  it('marks a verdict partial while the run’s change survives in another section', async () => {
    render(<Page />);
    // Same author, same ten-minute bucket, two sections: ONE suggestion key,
    // two rows in the margin, resolved separately.
    await mountSectionWithAgentSuggestion('sec-a', 'First proposal. ');
    await mountSectionWithAgentSuggestion('sec-b', 'Second proposal. ');
    const all = ctx!.suggestions();
    expect(all).toHaveLength(2);
    expect(all[0]!.key).toBe(all[1]!.key);
    runStatus = { phase: 'completed', suggestion: { key: all[0]!.key, documentId: DOCUMENT_ID, applied: 2 } };

    await act(async () => { ctx!.acceptOne(all[0]!); });
    const first = reviewCalls();
    expect(first).toHaveLength(1);
    expect(first[0]!.body.decision).toBe('accept');
    // `decision` has no value for "half of it" — see the note in
    // useRunSuggestionReview — so the record says so in its comment.
    expect(first[0]!.body.comment).toBe(PARTIAL_REVIEW_NOTE);

    // The other section rejected: the run's change went both ways. The record
    // keeps the first verdict; the second is refused by the server's guard.
    runStatus = { ...runStatus, review: { decision: 'accept', by: 'u-grace', at: 't' } };
    await act(async () => { ctx!.rejectOne(ctx!.suggestions()[0]!); });
    expect(reviewCalls()).toHaveLength(1);
  });
});
