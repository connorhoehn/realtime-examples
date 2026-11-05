// The All documents composer (WS-K, L3): chips are the shared prompt context,
// a drop adds to it, and Send with /workflow presentation-deck creates the deck
// and saves ONE run draft whose sources are every chip (it starts nothing).
// The hook's props go to a stubbed ContextComposer (what the page hands it);
// the real composite is in useAllDocumentsComposer.contextComposer.test.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import {
  promptContextStore,
  resetPromptContextStores,
  PROMPT_CONTEXT_DRAG_TYPE,
} from '@connorhoehn/ui-components/hooks';
import { AllDocumentsComposer } from '../useAllDocumentsComposer';
import { DocumentAsideContext, type DocumentAsideApi } from '../explorer/documentAside';

type ComposerProps = ContextComposerProps;
const h = vi.hoisted(() => ({ props: null as ComposerProps | null }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: ComposerProps) => { h.props = p; return <div data-testid={p['data-testid']}>{p.above}</div>; },
}));
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePipelineCatalog: () => ({ entries: [], summaries: [
    { id: 'presentation-deck', name: 'Presentation from documents', kind: 'presentation', workType: 'documents', status: 'published', mark: '▣' },
    { id: 'deck-revise', name: 'Presentation edit', kind: 'presentation', workType: 'documents', status: 'published', mark: '▣' },
  ], groups: () => [], loading: false, refresh: () => {} }),
}));

const puts: Array<{ url: string; body: { pipelineId: string; sources: unknown[] } }> = [];
beforeEach(() => {
  h.props = null; puts.length = 0; sessionStorage.clear(); resetPromptContextStores();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET').toUpperCase() === 'PUT') {
      const body = JSON.parse(String(init!.body));
      puts.push({ url, body });
      return new Response(JSON.stringify({ draft: { documentId: 'new1', draftId: 'x', organizationId: 'o', createdBy: 'u', pipelineId: body.pipelineId, instruction: body.instruction, status: 'draft', revision: 1, updatedAt: '2026-09-24T00:00:00Z' } }), { status: 201 });
    }
    return new Response('{}', { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderDock() {
  const open = vi.fn();
  const api: DocumentAsideApi = { host: null, hosts: {}, collapsed: true, activeId: null, close: vi.fn(), registerPanel: () => () => {}, open };
  const onOpenDocument = vi.fn();
  const createDocument = vi.fn((meta: { onCreated?: (doc: { id: string; title: string }) => void }) => meta.onCreated?.({ id: 'new1', title: 'T' }));
  render(
    <DocumentAsideContext.Provider value={api}>
      <AllDocumentsComposer idToken="tok" apiBaseUrl="http://api" searchDocuments={() => []} createDocument={createDocument as never} onOpenDocument={onOpenDocument} />
    </DocumentAsideContext.Provider>,
  );
  return { open, onOpenDocument, createDocument };
}

describe('useAllDocumentsComposer', () => {
  it('shows the prompt context as chips, offers only pipelines that build from documents, and takes drops', () => {
    promptContextStore().add({ id: 'a', title: 'audit-a' });
    renderDock();
    expect(h.props!.references).toEqual([{ id: 'a', label: 'audit-a', title: 'audit-a' }]);
    expect(h.props!.context).toEqual({ kind: 'search', id: 'all-documents', title: '' });
    expect(h.props!.workflows?.map((w) => w.id)).toEqual(['presentation-deck']);
    const dt = { types: [PROMPT_CONTEXT_DRAG_TYPE], getData: () => JSON.stringify([{ id: 'b', title: 'audit-b' }]) } as unknown as DataTransfer;
    act(() => { h.props!.referenceDrop!.onDrop(dt); });
    expect(promptContextStore().get().map((i) => i.id)).toEqual(['a', 'b']);
    // The old hint line is the empty placeholder now (above would hold the card open).
    expect(h.props!.above).toBeUndefined();
    expect(h.props!.modePlaceholders?.agent).toBe('/workflow to build something from these 2 documents…');
  });

  it('Send creates the deck and saves one run draft citing every document', async () => {
    promptContextStore().add({ id: 'a', title: 'audit-a' });
    promptContextStore().add({ id: 'b', title: 'audit-b' });
    const { open, onOpenDocument, createDocument } = renderDock();
    let ok: boolean | undefined;
    await act(async () => { ok = await h.props!.onSend({ html: '', text: '/workflow presentation-deck Make a review.', mentions: [], privacy: 'visible', files: [] } as never); });
    expect(ok).toBe(true);
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(puts).toHaveLength(1);
    expect(puts[0]!.url).toContain('/documents/new1/run-drafts/');
    expect(puts[0]!.body).toMatchObject({ pipelineId: 'presentation-deck', sources: [{ kind: 'document', id: 'a' }, { kind: 'document', id: 'b' }], provisionalTarget: true });
    expect(open).toHaveBeenCalledWith('run-draft');
    expect(onOpenDocument).toHaveBeenCalled();
  });

  it('refuses to send with no documents, or with a pipeline this page does not offer', async () => {
    renderDock();
    await act(async () => { await h.props!.onSend({ html: '', text: '/workflow presentation-deck Make it', mentions: [], privacy: 'visible', files: [] } as never); });
    expect(screen.getByTestId('alldocs-composer-error')).toHaveTextContent('Add at least one document');
    promptContextStore().add({ id: 'a', title: 'audit-a' });
    await act(async () => { await h.props!.onSend({ html: '', text: '/workflow deck-revise Make it', mentions: [], privacy: 'visible', files: [] } as never); });
    expect(screen.getByTestId('alldocs-composer-error')).toHaveTextContent('No pipeline called');
    expect(puts).toHaveLength(0);
  });
});
