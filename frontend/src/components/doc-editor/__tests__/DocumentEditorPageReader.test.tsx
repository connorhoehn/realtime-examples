// The page's composer for a reader, as DocumentEditorPage wires it: the role
// comes from `accessRoleOf` (owner, the list's `editors`, a lifecycle 404) —
// the same role that locks the canvas — and `PageComposer` gets
// `canEdit={roleCanEdit(role)}`. The owner opens in Agent; a reader opens in
// Chat with Agent off and the reason, and no proposed-edit strip is drawn.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorShell } from '@connorhoehn/ui-components/doc-editor';
import type { ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import { READER_AGENT_REASON, accessRoleOf, roleCanEdit, type AccessEvidence } from '../documentAccess';

const h = vi.hoisted(() => ({ props: null as ContextComposerProps | null }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: ContextComposerProps) => { h.props = p; return <div data-testid={p['data-testid']} />; },
}));
vi.mock('../../../hooks/useAgentRunStatus', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAgentRunStatus: () => () => undefined,
}));

import { PageComposer, usePageProposalSlot } from '../DocumentEditorPage';

const requestEdit = vi.fn(async () => ({ runId: 'r1', pipelineId: 'document-agent-edit', documentId: 'd1', agent: { userId: 'agent:haiku', displayName: 'Haiku' } }));

function Page({ viewer, evidence }: { viewer: string; evidence: AccessEvidence }) {
  const slot = usePageProposalSlot();
  const role = accessRoleOf([viewer], { createdBy: 'dev-alice' }, evidence);
  return (
    <EditorShell
      title="Composer verify page"
      footer={(
        <PageComposer
          context={{ kind: 'document', id: 'd1', title: 'Composer verify page' }}
          documentId="d1" documentTitle="Composer verify page" idToken="tok" displayName={viewer}
          onChatSend={async () => true}
          requestEdit={requestEdit}
          canEdit={roleCanEdit(role)}
          onProposalsChange={slot.onProposalsChange}
        />
      )}
      {...(slot.proposal ? { proposal: slot.proposal } : {})}
    >
      <p>Body</p>
    </EditorShell>
  );
}

beforeEach(() => { h.props = null; requestEdit.mockClear(); });
afterEach(cleanup);

describe('DocumentEditorPage — a reader is not offered Agent mode', () => {
  it('the owner opens in Agent', () => {
    render(<Page viewer="dev-alice" evidence={{ editors: [] }} />);
    expect(h.props?.mode).toBe('agent');
    expect(h.props?.disabledModes).not.toContain('agent');
  });

  it('an editor on the list opens in Agent', () => {
    render(<Page viewer="dev-bob" evidence={{ editors: ['dev-bob'] }} />);
    expect(h.props?.mode).toBe('agent');
  });

  it.each([
    ['not in the editors list', { editors: ['dev-carol'] }],
    ['the lifecycle read answered 404', { editors: null, lifecycleUnavailable: true }],
  ])('a reader (%s) sees Chat, Agent disabled with the reason, and no strip', async (_why, evidence) => {
    render(<Page viewer="dev-bob" evidence={evidence} />);
    expect(h.props?.mode).toBe('chat');
    expect(h.props?.modes).toContain('agent');
    expect(h.props?.disabledModes).toContain('agent');
    expect(h.props?.modeUnavailableReasons?.agent).toBe(READER_AGENT_REASON);
    await act(async () => { await h.props!.onSend({ html: '', text: 'Add risks', mentions: [], privacy: 'visible', files: [] }, { mode: 'agent', context: { kind: 'document', id: 'd1', title: 'Composer verify page' } }); });
    expect(requestEdit).not.toHaveBeenCalled();
    expect(screen.queryByTestId('editor-shell-proposal')).toBeNull();
  });
});
