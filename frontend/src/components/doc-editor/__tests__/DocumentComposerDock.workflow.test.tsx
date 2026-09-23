// The docked composer's /workflow and Prepare run (WS-E, R6): the command lists
// only catalog pipelines, "Workflow ▾" writes the command line the chip names,
// and Send saves ONE run draft (one PUT) and starts nothing (zero triggers).
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { RichChatComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { DocumentComposerDock, RUN_DRAFT_PANEL_ID } from '../DocumentComposerDock';
import { DocumentAsideContext, type DocumentAsideApi } from '../explorer/documentAside';

type ComposerProps = ComponentProps<typeof RichChatComposer>;
const h = vi.hoisted(() => ({ props: null as ComposerProps | null }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  RichChatComposer: (p: ComposerProps) => {
    h.props = p;
    return <div data-testid={p['data-testid']}>{p.toolbarExtras}</div>;
  },
}));
vi.mock('../../../hooks/useChatAttachmentUpload', () => ({ useChatAttachmentUpload: () => ({ uploadAll: vi.fn(), uploadOne: vi.fn() }) }));
vi.mock('../../../hooks/useAgentRunStatus', () => ({ requestAgentEdit: vi.fn(), useAgentRunStatus: () => () => undefined }));

const SUMMARIES = [
  { id: 'presentation-deck', name: 'Presentation deck', kind: 'presentation', workType: 'documents', status: 'published', mark: '▣' },
  { id: 'migration-plan', name: 'Migration plan', kind: 'agent', workType: 'agents', status: 'published', mark: '✦' },
  { id: 'doc-summary', name: 'Summarise', kind: 'document', workType: 'documents', status: 'published', mark: '▤' },
  { id: 'old-thing', name: 'Old', kind: 'document', workType: 'documents', status: 'archived', mark: '▤' },
  { id: 'call-notes', name: 'Call notes', kind: 'call', workType: 'conversations', status: 'published', mark: '☎' },
  { id: 'audit-rollup-probe', name: 'Rollup probe', kind: 'other', workType: 'other', status: 'published', mark: '·' },
];
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePipelineCatalog: () => ({ entries: [], summaries: SUMMARIES, groups: () => [], loading: false, refresh: () => {} }),
}));

const calls: Array<{ method: string; url: string; body?: unknown }> = [];
beforeEach(() => {
  h.props = null;
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (method === 'PUT') {
      return new Response(JSON.stringify({ draft: { documentId: 'd1', draftId: url.split('/').pop(), organizationId: 'o', createdBy: 'u', pipelineId: body.pipelineId, instruction: body.instruction, status: 'draft', revision: 1, updatedAt: '2026-09-23T00:00:00Z' }, replayed: false }), { status: 201 });
    }
    return new Response(JSON.stringify({ drafts: [] }), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const message = (text: string, command?: { trigger: string; argument?: { id: string; label: string } }) => ({
  html: '', text, mentions: [], privacy: 'visible' as const, files: [], ...(command ? { command } : {}),
});

function renderDock(aside?: Partial<DocumentAsideApi>) {
  const api: DocumentAsideApi = { host: null, hosts: {}, collapsed: true, activeId: null, close: vi.fn(), registerPanel: () => () => {}, open: vi.fn(), ...aside };
  render(
    <DocumentAsideContext.Provider value={api}>
      <DocumentComposerDock documentId="d1" documentTitle="Release plan" idToken="tok" displayName="Connor" workflows referenceLabel="This work item" apiBaseUrl="http://api" />
    </DocumentAsideContext.Provider>,
  );
  return api;
}

describe('DocumentComposerDock /workflow', () => {
  it('lists only catalog pipelines — this kind first, never archived or conversation work', async () => {
    renderDock();
    const cmd = h.props!.commands!.find((c) => c.trigger === '/workflow');
    expect(cmd).toBeDefined();
    const items = await cmd!.argument!.search('');
    expect(items.map((i) => i.id)).toEqual(['doc-summary', 'migration-plan', 'presentation-deck', 'audit-rollup-probe']);
    expect((await cmd!.argument!.search('deck')).map((i) => i.id)).toEqual(['presentation-deck']);
  });

  it('names the context chip and lets it be removed', async () => {
    renderDock();
    expect(h.props!.references).toEqual([{ id: 'd1', label: 'This work item' }]);
    await act(async () => { h.props!.onRemoveReference?.('d1'); });
    expect(h.props!.references).toEqual([]);
  });

  it('"Workflow ▾" writes the command line and the pick the chip names; Send reads Prepare run', async () => {
    renderDock();
    fireEvent.click(screen.getByTestId('page-composer-workflow'));
    fireEvent.click(await screen.findByTestId('page-composer-workflow-presentation-deck'));
    expect(h.props!.draft?.html).toBe('<p>/workflow presentation-deck</p><p></p>');
    expect(h.props!.draft?.command).toMatchObject({ trigger: '/workflow', argument: { id: 'presentation-deck' } });
    expect(h.props!.submitLabel).toBe('Prepare run');
  });

  it('Prepare run saves one draft (one PUT), starts nothing and opens the Run draft pane', async () => {
    const aside = renderDock();
    let sent: unknown;
    await act(async () => {
      sent = await h.props!.onSend(message('/agent /workflow presentation-deck Create a short release-readiness deck', { trigger: '/workflow', argument: { id: 'presentation-deck', label: 'presentation-deck' } }));
    });
    expect(sent).toBe(true);
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0]!.url).toMatch(/^http:\/\/api\/api\/documents\/d1\/run-drafts\//);
    expect(puts[0]!.body).toMatchObject({ pipelineId: 'presentation-deck', instruction: 'Create a short release-readiness deck', sources: [{ kind: 'document', id: 'd1' }] });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(calls.some((c) => /\/dispatch|\/runs\b/.test(c.url))).toBe(false);
    expect(aside.open).toHaveBeenCalledWith(RUN_DRAFT_PANEL_ID);
  });

  it('a typed pipeline id works without the menu; an unknown one is refused with the reason', async () => {
    renderDock();
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('/workflow nope do it')); });
    expect(sent).toBe(false);
    expect(screen.getByTestId('page-composer-error').textContent).toMatch(/No pipeline called “nope”/);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    await act(async () => { sent = await h.props!.onSend(message('/workflow doc-summary summarise the risks')); });
    expect(sent).toBe(true);
    expect(calls.filter((c) => c.method === 'PUT')[0]!.body).toMatchObject({ pipelineId: 'doc-summary', instruction: 'summarise the risks' });
  });

  it('a workflow with no instruction is refused, not saved', async () => {
    renderDock();
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('/workflow doc-summary')); });
    expect(sent).toBe(false);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });
});
