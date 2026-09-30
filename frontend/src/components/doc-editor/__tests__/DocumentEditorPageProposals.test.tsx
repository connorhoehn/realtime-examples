// The page's proposed-edit strip as DocumentEditorPage wires it: its
// `PageComposer` reports the agent's proposals, `usePageProposalSlot` hands
// them to the library EditorShell's `proposal` slot — between the page and
// the dock — with one item per change, and Apply goes to the suggestion
// registry's `acceptOne`, the same function the Suggestions tab calls.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorShell } from '@connorhoehn/ui-components/doc-editor';
import type { ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import type { AgentRunStatus } from '../../../hooks/useAgentRunStatus';
import type { DocumentSuggestion } from '../../../editor/suggestions/SuggestionModeContext';

const h = vi.hoisted(() => ({
  props: null as ContextComposerProps | null,
  status: undefined as AgentRunStatus | undefined,
  suggestions: [] as DocumentSuggestion[],
  acceptOne: vi.fn(),
  rejectOne: vi.fn(),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: ContextComposerProps) => { h.props = p; return <div data-testid={p['data-testid']} />; },
}));
vi.mock('../../../hooks/useAgentRunStatus', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAgentRunStatus: () => () => h.status,
}));
vi.mock('../../../editor/suggestions/SuggestionModeContext', async (importOriginal) => {
  const registry = {
    suggestions: () => h.suggestions,
    acceptOne: (s: DocumentSuggestion) => h.acceptOne(s),
    rejectOne: (s: DocumentSuggestion) => h.rejectOne(s),
    onResolved: () => () => {},
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useSuggestionModeOptional: () => registry,
    useDocumentSuggestions: () => h.suggestions,
  };
});

import { PageComposer, usePageProposalSlot } from '../DocumentEditorPage';

const RUN = 'run-9';
const requestEdit = vi.fn(async () => ({ runId: RUN, pipelineId: 'document-agent-edit', documentId: 'd1', agent: { userId: 'agent:haiku', displayName: 'Haiku' } }));
const change = (n: number, text: string): DocumentSuggestion => ({
  id: { user: `agent:haiku~${RUN}.${n}`, username: 'Haiku', date: 1 },
  key: `agent:haiku~${RUN}.${n}@1`,
  kind: 'insert', from: n * 10, to: n * 10 + 5, insertedText: text, insertedBlocks: [text], deletedText: '', sectionId: 'canvas:body',
});

function Page() {
  const slot = usePageProposalSlot();
  return (
    <EditorShell
      title="Plan"
      footer={(
        <PageComposer
          context={{ kind: 'document', id: 'd1', title: 'Plan' }}
          documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor"
          requestEdit={requestEdit}
          onProposalsChange={slot.onProposalsChange}
        />
      )}
      {...(slot.proposal ? { proposal: slot.proposal } : {})}
    >
      <p>Body</p>
    </EditorShell>
  );
}

beforeEach(() => { h.props = null; h.status = undefined; h.suggestions = []; h.acceptOne.mockReset(); h.rejectOne.mockReset(); });
afterEach(cleanup);

describe('DocumentEditorPage — the proposed-edit strip', () => {
  it('draws no proposal slot until the agent is asked', () => {
    render(<Page />);
    expect(screen.queryByTestId('editor-shell-proposal')).toBeNull();
    expect(h.props?.mode).toBe('agent');
  });

  it('renders in editor-shell-proposal: streaming while the run works, then one item per change; Apply calls the shared accept', async () => {
    const { rerender } = render(<Page />);
    await act(async () => { await h.props!.onSend({ html: '', text: 'Add risks', mentions: [], privacy: 'visible', files: [] }, { mode: 'agent', context: { kind: 'document', id: 'd1', title: 'Plan' } }); });
    const slot = () => screen.getByTestId('editor-shell-proposal');
    expect(within(slot()).getAllByTestId('proposed-edit-strip-item').map((el) => el.getAttribute('data-status'))).toEqual(['streaming']);

    const a = change(1, 'Risks'), b = change(2, 'Token expiry');
    h.suggestions = [a, b];
    h.status = { phase: 'completed', detail: 'Suggested 2 changes', suggestion: { key: a.key, applied: 2 } } as AgentRunStatus;
    rerender(<Page />);
    const items = within(slot()).getAllByTestId('proposed-edit-strip-item');
    expect(items.map((el) => [el.getAttribute('data-proposal-id'), el.getAttribute('data-status')])).toEqual([
      [`canvas:body::${a.key}`, 'ready'],
      [`canvas:body::${b.key}`, 'ready'],
    ]);
    expect(within(slot()).getByTestId('proposed-edit-strip-apply-all')).toBeTruthy();

    fireEvent.click(within(items[1]!).getByTestId('proposed-edit-strip-apply'));
    expect(h.acceptOne).toHaveBeenCalledTimes(1);
    expect(h.acceptOne).toHaveBeenCalledWith(b);
  });
});
