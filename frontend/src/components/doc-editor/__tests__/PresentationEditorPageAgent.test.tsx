// The page's agent wiring: the footer is WS4's composer dock, and an
// instruction starts a `deck-revise` pipeline run on the revision on screen
// (the run writes the next revision; the page never applies model output).
// Plus the source-label fix and the old preview helper's contract.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import { PresentationEditorPage } from '../PresentationEditorPage';
import { reviseDeck, reviseSourceRefs } from '../deckApi';
import type { PresentationRevisionView } from '../presentationDocument';

const SOURCE = { documentId: 'plan-transcript', title: 'Call with Connor & Frank' };
const SPEC: DeckSpec = {
  title: 'audit-deck',
  theme: 'product',
  slides: [
    { id: 'cover', layout: 'title', title: 'audit-deck', sources: [SOURCE] },
    { id: 'transcript', layout: 'bullets', title: 'What the planning call decided', bullets: ['Ship Thursday'], sources: [SOURCE] },
  ],
};
const EDITED: DeckSpec = {
  ...SPEC,
  slides: [SPEC.slides[0]!, { ...SPEC.slides[1]!, title: 'Call decisions', bullets: ['Ship Thursday', 'Risk: rollback has no owner'] }],
};

const REVISION: PresentationRevisionView = {
  id: 'v2', label: 'v2', createdAt: '2026-09-22T23:53:50.582Z', createdBy: 'dev-connor', slideCount: 2, hasSpec: true,
  sources: [{ ...SOURCE, kind: 'transcript' }], slides: [],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

let fetchMock: ReturnType<typeof vi.fn>;
let reviseAnswer: () => Response;
const svg = (id: string) => ({ id, index: 1, title: id, svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' });

beforeEach(() => {
  reviseAnswer = () => json({ spec: EDITED, summary: 'Shortened the title and added a risk bullet.', changedSlideIds: ['transcript'], warnings: [], source: 'model' });
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/revisions/v2/spec')) return json({ spec: SPEC });
    if (url.endsWith('/api/deck/preview')) return json({ title: 'x', slideCount: 2, slides: [svg('cover'), svg('transcript')], warnings: [] });
    if (url.endsWith('/api/deck/revise')) return reviseAnswer();
    if (url.endsWith('/api/deck/revise-run')) return json({ runId: 'run-1', pipelineId: 'deck-revise', documentId: 'doc-deck', requestId: 'r', replay: false }, 202);
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  return render(
    <PresentationEditorPage
      documentId="doc-deck"
      idToken="token"
      title="audit-deck"
      revisions={[REVISION]}
      reload={() => undefined}
      sources={[]}
    />,
  );
}

async function send(text: string) {
  const composer = await screen.findByTestId('presentation-composer', {}, { timeout: 5000 });
  const node = await waitFor(() => {
    const dom = composer.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    if (!dom?.editor || dom.editor.isDestroyed) throw new Error('editor not ready');
    return dom;
  });
  act(() => { node.editor!.commands.setContent(`<p>${text}</p>`); });
  fireEvent.click(screen.getByTestId('presentation-composer-send'));
}

function reviseBody(): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/deck/revise'));
  return JSON.parse(String((call![1] as RequestInit).body)) as Record<string, unknown>;
}

describe('PresentationEditorPage source labels', () => {
  it("names a source by the spec's citation, not the revision list's stale wire id", { timeout: 15000 }, async () => {
    const wire = { documentId: SOURCE.documentId, title: 'dm:dev-connor:dev-frank', kind: 'document' as const };
    render(
      <PresentationEditorPage
        documentId="doc-deck"
        idToken="token"
        title="audit-deck"
        revisions={[{ ...REVISION, sources: [wire] }]}
        reload={() => undefined}
        sources={[]}
      />,
    );
    const chips = await screen.findByTestId('presentation-editor-slide-source-chips', {}, { timeout: 4000 });
    expect(chips.textContent).toContain(SOURCE.title);
    expect(document.body.textContent).not.toContain('dm:dev-connor:dev-frank');
  });
});

// WS4: the footer is the composer dock, and an agent edit is a pipeline run —
// the page never applies a model answer itself.
describe('PresentationEditorPage composer dock', () => {
  it('mounts the dock in the footer and starts a slide-scoped run on the revision on screen', { timeout: 15000 }, async () => {
    renderPage();
    expect(await screen.findByTestId('presentation-composer-dock', {}, { timeout: 5000 })).toBeInTheDocument();
    fireEvent.click(await screen.findByTestId('presentation-editor-slide-select-transcript'));
    await send("make this slide's title shorter");

    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/deck/revise-run'))).toBe(true));
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/deck/revise-run'))!;
    const body = JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;
    expect(body).toMatchObject({ documentId: 'doc-deck', instruction: "make this slide's title shorter", slideId: 'transcript', baseRevisionId: 'v2', spec: SPEC, sources: [{ kind: 'transcript', id: 'plan-transcript' }] });
    // The old preview route is not how composer edits happen any more.
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/deck/revise'))).toBe(false);
    // Nothing applied locally: the slide still has its old title until the run's revision is opened.
    expect(within(screen.getByTestId('presentation-editor')).queryByText('Call decisions')).toBeNull();
  });
});

describe('reviseDeck / reviseSourceRefs', () => {
  it('names each source once, a kind-less one as a document', () => {
    expect(reviseSourceRefs([
      { documentId: 'a' }, { documentId: 'b', kind: 'transcript' }, { documentId: 'a', kind: 'transcript' },
    ])).toEqual([{ kind: 'document', id: 'a' }, { kind: 'transcript', id: 'b' }]);
  });

  it('throws the server\'s own sentence on a refusal', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "The agent's edit broke the deck's rules, so nothing was changed." }, 502));
    await expect(reviseDeck(SPEC, 'x', {}, 'token')).rejects.toThrow("broke the deck's rules");
  });

  it('sends a deck-wide edit with no slideId', async () => {
    fetchMock.mockResolvedValueOnce(json({ spec: SPEC, summary: 's', changedSlideIds: [], warnings: [], source: 'model' }));
    await reviseDeck(SPEC, 'tighten it', { sources: [] }, 'token');
    const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body)) as Record<string, unknown>;
    expect('slideId' in body).toBe(false);
    expect(body.instruction).toBe('tighten it');
  });
});
