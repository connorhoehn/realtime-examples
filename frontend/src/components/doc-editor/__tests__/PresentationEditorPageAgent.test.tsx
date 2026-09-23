// The page's agent box wiring: an instruction posts the current spec, the
// slide on the stage and the deck's sources to /api/deck/revise; the answer
// is applied like a keystroke (preview redraws, nothing is saved); a refusal
// is shown in the server's words; and Undo puts the pre-edit spec back.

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
  const composer = await screen.findByTestId('presentation-editor-agent-composer', {}, { timeout: 5000 });
  const node = await waitFor(() => {
    const dom = composer.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    if (!dom?.editor || dom.editor.isDestroyed) throw new Error('editor not ready');
    return dom;
  });
  act(() => { node.editor!.commands.setContent(`<p>${text}</p>`); });
  fireEvent.click(screen.getByTestId('presentation-editor-agent-composer-send'));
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
    // The picker's option for the same id carries the spec's title, not the wire id.
    fireEvent.click(screen.getByTestId('presentation-editor-slide-add-source'));
    const option = await screen.findByTestId(`presentation-editor-slide-source-option-${SOURCE.documentId}`);
    expect(option.textContent).toContain(SOURCE.title);
    expect(document.body.textContent).not.toContain('dm:dev-connor:dev-frank');
  });
});

describe('PresentationEditorPage agent box', () => {
  it('posts the spec, the slide on the stage and the sources, then applies the edit without saving', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('presentation-editor-slide-select-transcript'));
    await send("make this slide's title shorter");

    await waitFor(() => expect(screen.getByTestId('presentation-editor-agent-summary')).toHaveTextContent('Shortened the title'));
    const body = reviseBody();
    expect(body.instruction).toBe("make this slide's title shorter");
    expect(body.slideId).toBe('transcript');
    expect(body.spec).toEqual(SPEC);
    expect(body.sources).toEqual([{ kind: 'transcript', id: 'plan-transcript' }]);

    // Applied like a keystroke: the rail shows the new title and marks it.
    const row = screen.getByTestId('presentation-editor-slide-row-transcript');
    expect(within(row).getByText('Call decisions')).toBeInTheDocument();
    expect(screen.getByTestId('presentation-editor-slide-changed-transcript')).toBeInTheDocument();
    // Nothing was saved.
    expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith('/revisions') && (init as RequestInit)?.method === 'POST')).toBe(false);
  });

  it('shows the server refusal and leaves the deck as it was', async () => {
    reviseAnswer = () => json({ error: 'The agent could not answer, so nothing was changed.', reason: 'credentials expired' }, 503);
    renderPage();
    await send('add a risks slide');
    expect(await screen.findByTestId('presentation-editor-agent-error')).toHaveTextContent('nothing was changed');
    expect(within(screen.getByTestId('presentation-editor-slide-row-transcript')).getByText('What the planning call decided')).toBeInTheDocument();
  });

  it('undoes the last agent edit in one step', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('presentation-editor-slide-select-transcript'));
    await send('shorter');
    fireEvent.click(await screen.findByTestId('presentation-editor-agent-undo'));
    expect(within(screen.getByTestId('presentation-editor-slide-row-transcript')).getByText('What the planning call decided')).toBeInTheDocument();
    expect(screen.queryByTestId('presentation-editor-agent-undo')).toBeNull();
  });

  it('keeps the big slide form folded away by default', async () => {
    renderPage();
    const details = await screen.findByTestId('presentation-editor-details');
    expect(details).not.toHaveAttribute('open');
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
