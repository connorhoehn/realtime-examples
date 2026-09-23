// The deck editor inside the Documents shell (WS3): the editor's parts land in
// EditorShell's slots, Present shows the deck being edited without fetching a
// thing, the other tabs answer for a deck, and a notes-only edit costs no render.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_EDITOR_SHELL_TABS, type DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import { PresentationEditorPage, deckRenderKey, presentingRevisions } from '../PresentationEditorPage';
import { EditorShellBindingContext, type EditorShellBinding, type EditorShellTabId } from '../editorShellBinding';
import type { PresentationRevisionView } from '../presentationDocument';

const SOURCE = { documentId: 'plan', title: 'Planning call' };
const SPEC: DeckSpec = {
  title: 'audit-deck',
  theme: 'product',
  slides: [
    { id: 'cover', layout: 'title', title: 'audit-deck', sources: [SOURCE] },
    { id: 'plan', layout: 'bullets', title: 'Plan', bullets: ['Ship'], notes: 'Say it slowly', sources: [SOURCE] },
  ],
};
const REVISIONS: PresentationRevisionView[] = [
  { id: 'v1', label: 'v1', createdAt: '2026-09-21T10:00:00.000Z', createdBy: 'dev-connor', slideCount: 2, hasSpec: true, slides: [] },
  { id: 'v2', label: 'v2', createdAt: '2026-09-22T10:00:00.000Z', createdBy: 'dev-connor', slideCount: 2, hasSpec: true, slides: [] },
];
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/spec')) return json({ spec: SPEC });
    if (url.endsWith('/api/deck/preview')) {
      return json({ title: 'x', slideCount: 2, slides: [{ id: 'cover', index: 1, title: 'c', svg: SVG }, { id: 'plan', index: 2, title: 'p', svg: SVG }], warnings: [] });
    }
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function binding(tab: EditorShellTabId, setActiveTab = vi.fn(), openWorkbench = vi.fn()): EditorShellBinding {
  return {
    documentId: 'deck-1',
    kind: 'presentation',
    shell: { title: 'audit-deck-2355', kind: 'presentation', tabs: DEFAULT_EDITOR_SHELL_TABS, activeTab: tab, onTabChange: () => undefined, label: 'Presentation editor' },
    activeTab: tab,
    setActiveTab,
    openWorkbench,
    reportTask: () => undefined,
  };
}

function renderInShell(value: EditorShellBinding) {
  return render(
    <EditorShellBindingContext.Provider value={value}>
      <PresentationEditorPage documentId="deck-1" idToken="token" title="audit-deck" revisions={REVISIONS} reload={() => undefined} sources={[]} onDownloadRevision={() => undefined} />
    </EditorShellBindingContext.Provider>,
  );
}

const previewCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/deck/preview')).length;

describe('deckRenderKey', () => {
  it('ignores what the notes say, not whether there are any', () => {
    const edited = { ...SPEC, slides: [SPEC.slides[0]!, { ...SPEC.slides[1]!, notes: 'Different words' }] };
    expect(deckRenderKey(edited)).toBe(deckRenderKey(SPEC));
    const cleared = { ...SPEC, slides: [SPEC.slides[0]!, { ...SPEC.slides[1]!, notes: undefined }] };
    expect(deckRenderKey(cleared)).not.toBe(deckRenderKey(SPEC));
    const retitled = { ...SPEC, slides: [SPEC.slides[0]!, { ...SPEC.slides[1]!, title: 'Plan B' }] };
    expect(deckRenderKey(retitled)).not.toBe(deckRenderKey(SPEC));
  });
});

describe('presentingRevisions', () => {
  it('builds the view from the SVGs in hand, one per slide, nothing fetched', () => {
    const [revision] = presentingRevisions(SPEC, { slides: [{ id: 'cover', svg: SVG }] }, 'Current edits');
    expect(revision!.label).toBe('Current edits');
    expect(revision!.slides.map((slide) => slide.id)).toEqual(['cover', 'plan']);
    expect(revision!.slides[0]!.preview).toBeTruthy();
    // No render for this slide yet: absent, not a placeholder.
    expect(revision!.slides[1]!.preview).toBeUndefined();
  });

  it('presents the generated Sources slide after the deck\'s own, numbered on — the count the revision and the reader have', () => {
    const [revision] = presentingRevisions(SPEC, {
      slides: [{ id: 'cover', svg: SVG }, { id: 'plan', svg: SVG }, { id: 'sources', title: 'Sources', svg: SVG, generated: true }],
    }, 'Current edits');
    expect(revision!.slides.map((slide) => [slide.id, slide.index, slide.title])).toEqual([
      ['cover', 1, 'audit-deck'], ['plan', 2, 'Plan'], ['sources', 3, 'Sources'],
    ]);
    expect(revision!.slides[2]!.preview).toBeTruthy();
    // A stale render of a slide the deck no longer has is not presented.
    const [stale] = presentingRevisions(SPEC, { slides: [{ id: 'cover', svg: SVG }, { id: 'gone', svg: SVG }] }, 'x');
    expect(stale!.slides.map((slide) => slide.id)).toEqual(['cover', 'plan']);
  });
});

describe('PresentationEditorPage inside the Documents shell', () => {
  it('puts the toolbar, Save and the surface into EditorShell', async () => {
    renderInShell(binding('editor'));
    const toolbar = await screen.findByTestId('editor-shell-toolbar');
    expect(within(toolbar).getByTestId('presentation-editor-toolbar-new-slide')).toBeInTheDocument();
    expect(within(screen.getByTestId('editor-shell-actions')).getByTestId('presentation-editor-save')).toHaveTextContent('Save as v3');
    expect(within(screen.getByTestId('editor-shell-scroller')).getByTestId('presentation-editor-stage')).toBeInTheDocument();
    expect(screen.getByTestId('editor-shell-title')).toHaveTextContent('audit-deck-2355');
    expect(screen.getByTestId('document-save-status')).toHaveTextContent('Saved as v2');
  });

  it('Present shows the deck being edited without a request, and Back returns to the editor', async () => {
    renderInShell(binding('editor'));
    await waitFor(() => expect(screen.getByTestId('presentation-editor-slide-thumb-plan')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('presentation-editor-slide-select-plan'));
    const before = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByTestId('presentation-editor-toolbar-present'));
    expect(await screen.findByTestId('presentation-presenting')).toBeInTheDocument();
    expect(screen.getByTestId('presentation-presenting-position')).toHaveTextContent('Slide 2 of 2');
    // Focused on entry, so ← pages without a click first (live 2026-09-23).
    expect(document.activeElement).toBe(screen.getByTestId('presentation-presenting'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.getByTestId('presentation-presenting-position')).toHaveTextContent('Slide 1 of 2');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(fetchMock.mock.calls.length).toBe(before);
    fireEvent.click(screen.getByTestId('presentation-back-to-editing'));
    expect(await screen.findByTestId('presentation-editor-stage')).toBeInTheDocument();
    expect(screen.getByTestId('presentation-editor-position')).toHaveTextContent('Slide 2 of 2');
  });

  it('a speaker-notes edit changes the save state but asks for no render', async () => {
    renderInShell(binding('editor'));
    await waitFor(() => expect(previewCalls()).toBe(1));
    fireEvent.click(await screen.findByTestId('presentation-editor-slide-select-plan'));
    fireEvent.change(screen.getByTestId('presentation-editor-slide-notes'), { target: { value: 'Pause here' } });
    expect(screen.getByTestId('document-save-status')).toHaveTextContent('Unsaved changes');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(previewCalls()).toBe(1);
  });

  it('lists versions on the Versions tab and opens one in the editor', async () => {
    const setActiveTab = vi.fn();
    renderInShell(binding('versions', setActiveTab));
    const rows = await screen.findAllByTestId('presentation-version-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('v2 · open in the editor');
    fireEvent.click(screen.getByTestId('presentation-version-edit-v1'));
    expect(setActiveTab).toHaveBeenCalledWith('editor');
  });

  it('says decks have no comments yet, and sends History to the workbench activity', async () => {
    const openWorkbench = vi.fn();
    const { unmount } = renderInShell(binding('comments'));
    expect(await screen.findByTestId('presentation-comments-tab')).toHaveTextContent('Comments on decks are not available yet');
    unmount();
    renderInShell(binding('history', vi.fn(), openWorkbench));
    fireEvent.click(within(await screen.findByTestId('presentation-history-tab')).getByRole('button', { name: 'Open activity' }));
    expect(openWorkbench).toHaveBeenCalledWith('activity');
  });
});

describe('a link to a revision and slide (Active Now → Open presentation)', () => {
  it('opens that revision with that slide on the stage, not the newest on slide 1', async () => {
    render(
      <EditorShellBindingContext.Provider value={binding('editor')}>
        <PresentationEditorPage documentId="deck-1" idToken="token" title="audit-deck" revisions={REVISIONS} reload={() => undefined} sources={[]} onDownloadRevision={() => undefined} initialRevisionId="v1" initialSlideId="plan" />
      </EditorShellBindingContext.Provider>,
    );
    await waitFor(() => expect(screen.getByTestId('presentation-editor-position')).toHaveTextContent('Slide 2 of 2'));
    const specReads = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.endsWith('/spec'));
    expect(specReads.every((url) => url.includes('/revisions/v1/spec'))).toBe(true);
    expect(specReads.length).toBeGreaterThan(0);
  });

  it('an unknown revision falls back to the newest', async () => {
    render(
      <EditorShellBindingContext.Provider value={binding('editor')}>
        <PresentationEditorPage documentId="deck-1" idToken="token" title="audit-deck" revisions={REVISIONS} reload={() => undefined} sources={[]} onDownloadRevision={() => undefined} initialRevisionId="v9" initialSlideId={null} />
      </EditorShellBindingContext.Provider>,
    );
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/revisions/v2/spec'))).toBe(true));
    expect(screen.getByTestId('presentation-editor-position')).toHaveTextContent('Slide 1 of 2');
  });
});
