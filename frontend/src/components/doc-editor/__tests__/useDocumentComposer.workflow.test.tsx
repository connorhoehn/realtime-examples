// The page composer's /workflow and Prepare run (WS-E, R6): the command lists
// only catalog pipelines, a `Workflow ⌄` pick writes the command line the chip
// names, and Send saves ONE run draft (one PUT) and starts nothing (zero
// triggers). The menu and the "Prepare run" label are ContextComposer's; the
// integration suite (useDocumentComposer.contextComposer) presses them.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import { RUN_DRAFT_PANEL_ID } from '../explorer/RunDraftPane';
import { DocumentComposerHarness } from './documentComposerHarness';
import { DocumentAsideContext, type DocumentAsideApi } from '../explorer/documentAside';

const h = vi.hoisted(() => ({ props: null as ContextComposerProps | null }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => {
  const react = await import('react');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    ContextComposer: (p: ContextComposerProps) => {
      h.props = p;
      react.useImperativeHandle(p.composerRef, () => ({
        editor: { isDestroyed: false, getHTML: () => '', commands: { focus: () => true }, chain: () => ({ focus: () => ({ run: () => true }) }) },
        focus: () => {},
        insertText: () => {},
      }) as never);
      return (
        <div data-testid={p['data-testid']}>
          {p.above}
          {p.strip}
          {p.replacement ?? <div data-testid={p.composerTestId} />}
        </div>
      );
    },
  };
});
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
const CTX = { mode: 'agent' as const, context: { kind: 'document' as const, id: 'd1', title: 'Plan' } };


const message = (text: string, command?: { trigger: string; argument?: { id: string; label: string } }) => ({
  html: '', text, mentions: [], privacy: 'visible' as const, files: [], ...(command ? { command } : {}),
});

function renderDock(aside?: Partial<DocumentAsideApi>) {
  const api: DocumentAsideApi = { host: null, hosts: {}, collapsed: true, activeId: null, close: vi.fn(), registerPanel: () => () => {}, open: vi.fn(), ...aside };
  render(
    <DocumentAsideContext.Provider value={api}>
      <DocumentComposerHarness context={{ kind: 'work-item', id: 'd1', title: 'Release plan' }} documentId="d1" documentTitle="Release plan" idToken="tok" displayName="Connor" workflows apiBaseUrl="http://api" />
    </DocumentAsideContext.Provider>,
  );
  return api;
}

describe('useDocumentComposer /workflow', () => {
  it('lists only catalog pipelines — this kind first, never archived or conversation work', async () => {
    renderDock();
    const cmd = h.props!.commands!.find((c) => c.trigger === '/workflow');
    expect(cmd).toBeDefined();
    const items = await cmd!.argument!.search('');
    expect(items.map((i) => i.id)).toEqual(['doc-summary', 'migration-plan', 'presentation-deck', 'audit-rollup-probe']);
    expect((await cmd!.argument!.search('deck')).map((i) => i.id)).toEqual(['presentation-deck']);
  });

  it('offers every catalog pipeline in Workflow ⌄', () => {
    renderDock();
    expect(h.props!.workflows?.map((w) => w.id)).toEqual(['doc-summary', 'migration-plan', 'presentation-deck', 'audit-rollup-probe']);
  });

  it('the context chip (a work item here) is the run draft source; removing it drops the source', async () => {
    renderDock();
    expect(h.props!.context.kind).toBe('work-item');
    await act(async () => { h.props!.onRemoveContext?.(); });
    await act(async () => { await h.props!.onSend(message('/workflow doc-summary summarise the risks'), CTX); });
    const put = calls.filter((c) => c.method === 'PUT')[0]!;
    expect(put.body).toMatchObject({ pipelineId: 'doc-summary', instruction: 'summarise the risks' });
    expect(put.body).not.toHaveProperty('sources');
  });

  it('a Workflow ⌄ pick writes the command line and the pick the chip names', async () => {
    renderDock();
    act(() => { h.props!.onWorkflow?.('presentation-deck'); });
    expect(h.props!.draft?.html).toBe('<p>/workflow presentation-deck</p><p></p>');
    expect(h.props!.draft?.command).toMatchObject({ trigger: '/workflow', argument: { id: 'presentation-deck' } });
  });

  it('Prepare run saves one draft (one PUT), starts nothing and opens the Run draft pane', async () => {
    const aside = renderDock();
    let sent: unknown;
    await act(async () => {
      sent = await h.props!.onSend(message('/agent /workflow presentation-deck Create a short release-readiness deck', { trigger: '/workflow', argument: { id: 'presentation-deck', label: 'presentation-deck' } }), CTX);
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
    await act(async () => { sent = await h.props!.onSend(message('/workflow nope do it'), CTX); });
    expect(sent).toBe(false);
    expect(screen.getByTestId('page-composer-error').textContent).toMatch(/No pipeline called “nope”/);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    await act(async () => { sent = await h.props!.onSend(message('/workflow doc-summary summarise the risks'), CTX); });
    expect(sent).toBe(true);
    expect(calls.filter((c) => c.method === 'PUT')[0]!.body).toMatchObject({ pipelineId: 'doc-summary', instruction: 'summarise the risks' });
  });

  it('a workflow with no instruction is refused, not saved', async () => {
    renderDock();
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('/workflow doc-summary'), CTX); });
    expect(sent).toBe(false);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });
});
