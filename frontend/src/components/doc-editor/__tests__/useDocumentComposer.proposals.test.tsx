// The page composer's Agent mode, answered as proposed edits: the mode it
// arrives in, and how an agent-edit run maps to `ProposedEditStrip` proposals
// — one streaming proposal while the run works, one ready proposal per change
// (the run's suggestion marks) once it completes, Apply / Discard through the
// suggestion registry's accept / reject (the Suggestions tab's path).
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import { DIAGRAM_AGENT_UNAVAILABLE } from '../../../chat/documentComposer';
import type { AgentRunStatus } from '../../../hooks/useAgentRunStatus';
import type { DocumentSuggestion, SuggestionResolveListener } from '../../../editor/suggestions/SuggestionModeContext';
import type { DocumentProposals } from '../useDocumentComposer';
import { DocumentComposerHarness as PageComposer } from './documentComposerHarness';

const h = vi.hoisted(() => ({
  props: null as ContextComposerProps | null,
  status: undefined as AgentRunStatus | undefined,
  suggestions: [] as DocumentSuggestion[],
  listeners: new Set<SuggestionResolveListener>(),
  acceptOne: vi.fn(),
  rejectOne: vi.fn(),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: ContextComposerProps) => { h.props = p; return <div data-testid={p['data-testid']}>{p.above}</div>; },
}));
vi.mock('../../../hooks/useAgentRunStatus', () => ({
  requestAgentEdit: vi.fn(),
  useAgentRunStatus: () => () => h.status,
}));
vi.mock('../../../editor/suggestions/SuggestionModeContext', () => {
  const registry = {
    suggestions: () => h.suggestions,
    acceptOne: (s: DocumentSuggestion) => h.acceptOne(s),
    rejectOne: (s: DocumentSuggestion) => h.rejectOne(s),
    onResolved: (fn: SuggestionResolveListener) => { h.listeners.add(fn); return () => { h.listeners.delete(fn); }; },
  };
  return {
    useSuggestionModeOptional: () => registry,
    useDocumentSuggestions: () => h.suggestions,
  };
});

const RUN = 'run-7';
const message = (text: string) => ({ html: '', text, mentions: [], privacy: 'visible' as const, files: [] });
const CTX = { mode: 'agent' as const, context: { kind: 'document' as const, id: 'd1', title: 'Plan' } };
const requestEdit = vi.fn(async () => ({ runId: RUN, pipelineId: 'document-agent-edit', documentId: 'd1', agent: { userId: 'agent:haiku', displayName: 'Haiku' } }));
const suggestion = (over: Partial<DocumentSuggestion>): DocumentSuggestion => ({
  id: { user: `agent:haiku~${RUN}`, username: 'Haiku', date: 1 },
  key: `agent:haiku~${RUN}@1`,
  kind: 'insert', from: 10, to: 30, insertedText: '', insertedBlocks: [], deletedText: '', sectionId: 'canvas:body',
  ...over,
});
/** Resolve in "the document" (the registry's accept/reject) and announce it, as the real registry does. */
function announce(s: DocumentSuggestion, decision: 'accept' | 'reject') {
  h.suggestions = h.suggestions.filter((x) => x !== s);
  for (const fn of h.listeners) fn({ suggestionKey: s.key, decision, sectionId: s.sectionId, partial: false });
}

let latest: DocumentProposals | null = null;
const onProposalsChange = vi.fn((p: DocumentProposals | null) => { latest = p; });
const ui = (extra: Record<string, unknown> = {}) => (
  <PageComposer documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" onChatSend={vi.fn(async () => true)} requestEdit={requestEdit} onProposalsChange={onProposalsChange} {...extra} />
);

beforeEach(() => {
  h.props = null; h.status = undefined; h.suggestions = []; h.listeners.clear();
  h.acceptOne.mockReset(); h.rejectOne.mockReset(); onProposalsChange.mockClear(); latest = null;
});
afterEach(cleanup);

describe('useDocumentComposer — Agent by default', () => {
  it('a page (and a work item) arrives in Agent mode with the agent placeholder, Chat still offered', () => {
    render(ui());
    expect(h.props?.mode).toBe('agent');
    expect(h.props?.disabledModes).not.toContain('chat');
    expect(h.props?.modePlaceholders?.agent).toMatch(/Tell the agent what to change in “Plan”/);
  });

  it('a diagram, whose preset turns Agent off, arrives in Chat with the reason on Agent', () => {
    render(ui({ surface: 'diagram', agentUnavailableReason: DIAGRAM_AGENT_UNAVAILABLE }));
    expect(h.props?.mode).toBe('chat');
    expect(h.props?.disabledModes).toEqual(['agent']);
    expect(h.props?.modeUnavailableReasons?.agent).toBe(DIAGRAM_AGENT_UNAVAILABLE);
  });
});

describe('useDocumentComposer — the agent-edit run as proposed edits', () => {
  it('nothing to propose before a send', () => {
    render(ui());
    expect(latest).toBeNull();
  });

  it('while the run works: one streaming proposal whose summary is the instruction', async () => {
    const { rerender } = render(ui());
    await act(async () => { await h.props!.onSend(message('Tighten the scope paragraph'), CTX); });
    expect(latest?.proposals).toEqual([{ id: `run:${RUN}`, kind: 'insert', anchor: 'cursor', content: {}, summary: 'Tighten the scope paragraph', status: 'streaming' }]);
    h.status = { phase: 'running', stepLabel: 'Planning the edit' } as AgentRunStatus;
    rerender(ui());
    expect(latest?.proposals.map((p) => p.status)).toEqual(['streaming']);
  });

  it('completed: one ready proposal per change — insert keeps its range, a replace or delete replaces it; summary is the instruction', async () => {
    const { rerender } = render(ui());
    await act(async () => { await h.props!.onSend(message('Tighten the scope'), CTX); });
    h.suggestions = [
      suggestion({ key: `agent:haiku~${RUN}@1`, kind: 'replace', from: 4, to: 40, insertedText: 'Scope: auth only.', insertedBlocks: ['Scope: auth only.'], deletedText: 'Scope is everything.' }),
      suggestion({ key: `agent:haiku~${RUN}.2@1`, kind: 'insert', from: 80, to: 120, insertedText: 'Risks', insertedBlocks: ['Risks', 'Token expiry'] }),
      suggestion({ key: `agent:haiku~${RUN}.3@1`, kind: 'delete', from: 130, to: 150, deletedText: 'TBD' }),
      // Another run's suggestion, and a person's: not this run's proposals.
      suggestion({ key: 'agent:haiku~other@1' }),
      suggestion({ key: 'u1@1', id: { user: 'u1', username: 'Ann', date: 1 } }),
    ];
    h.status = { phase: 'completed', detail: 'Suggested 3 changes', suggestion: { key: `agent:haiku~${RUN}@1`, applied: 3 } } as AgentRunStatus;
    rerender(ui());
    expect(latest?.proposals).toEqual([
      { id: `canvas:body::agent:haiku~${RUN}@1`, kind: 'replace', anchor: { from: 4, to: 40 }, content: { text: 'Scope: auth only.' }, summary: 'Tighten the scope', status: 'ready' },
      { id: `canvas:body::agent:haiku~${RUN}.2@1`, kind: 'insert', anchor: { from: 80, to: 120 }, content: { text: 'Risks\nToken expiry' }, summary: 'Tighten the scope', status: 'ready' },
      { id: `canvas:body::agent:haiku~${RUN}.3@1`, kind: 'replace', anchor: { from: 130, to: 150 }, content: { text: 'Removes “TBD”' }, summary: 'Tighten the scope', status: 'ready' },
    ]);
    expect(latest?.onApplyAll).toBeTypeOf('function');
    expect(latest?.onDiscardAll).toBeTypeOf('function');
  });

  it('Apply accepts the change through the registry (the Suggestions tab path) and shows it applied; Discard rejects it', async () => {
    const { rerender } = render(ui());
    await act(async () => { await h.props!.onSend(message('Fix it'), CTX); });
    const a = suggestion({ key: `agent:haiku~${RUN}@1`, insertedBlocks: ['A'] });
    const b = suggestion({ key: `agent:haiku~${RUN}.2@1`, insertedBlocks: ['B'] });
    h.suggestions = [a, b];
    h.status = { phase: 'completed', suggestion: { key: a.key, applied: 2 } } as AgentRunStatus;
    rerender(ui());
    h.acceptOne.mockImplementation((s: DocumentSuggestion) => announce(s, 'accept'));
    h.rejectOne.mockImplementation((s: DocumentSuggestion) => announce(s, 'reject'));

    await act(async () => { latest!.onApply(`canvas:body::${a.key}`); });
    expect(h.acceptOne).toHaveBeenCalledWith(a);
    rerender(ui());
    expect(latest?.proposals.map((p) => [p.id, p.status])).toEqual([[`canvas:body::${a.key}`, 'applied'], [`canvas:body::${b.key}`, 'ready']]);

    await act(async () => { latest!.onDiscard(`canvas:body::${b.key}`); });
    expect(h.rejectOne).toHaveBeenCalledWith(b);
    rerender(ui());
    expect(latest?.proposals.map((p) => p.status)).toEqual(['applied']);
  });

  it('a verdict in the Suggestions tab settles the same proposal (one source of truth)', async () => {
    const { rerender } = render(ui());
    await act(async () => { await h.props!.onSend(message('Fix it'), CTX); });
    const a = suggestion({ insertedBlocks: ['A'] });
    h.suggestions = [a];
    h.status = { phase: 'completed', suggestion: { key: a.key, applied: 1 } } as AgentRunStatus;
    rerender(ui());
    await act(async () => { announce(a, 'reject'); });
    rerender(ui());
    expect(latest).toBeNull();
  });

  it('a failed run proposes nothing (the task strip carries the failure)', async () => {
    const { rerender } = render(ui());
    await act(async () => { await h.props!.onSend(message('Fix it'), CTX); });
    h.status = { phase: 'failed', detail: 'Generation failed · inspect run' } as AgentRunStatus;
    rerender(ui());
    expect(latest).toBeNull();
  });

  it('Cancel on the streaming proposal hides it (there is no cancel route)', async () => {
    render(ui());
    await act(async () => { await h.props!.onSend(message('Fix it'), CTX); });
    await act(async () => { latest!.onDiscard(`run:${RUN}`); });
    expect(latest).toBeNull();
    expect(h.rejectOne).not.toHaveBeenCalled();
  });
});
