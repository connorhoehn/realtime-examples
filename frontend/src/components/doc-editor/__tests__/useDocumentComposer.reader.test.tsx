// A reader (read but not edit on the page) is not offered Agent mode:
// /agent-edit needs document:edit. The composer opens in Chat, Agent is
// listed but off with the reason, no edit is started, and a margin card's
// Reply still works. An editor keeps Agent as the default.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import { TERMINAL_UNAVAILABLE_REASON } from '../../../chat/composerModes';
import { READER_AGENT_REASON } from '../documentAccess';
import { clearCommentReply, startCommentReply } from '../canvas/commentAgentHandoff';
import { DocumentComposerHarness as PageComposer } from './documentComposerHarness';

const h = vi.hoisted(() => ({ props: null as ContextComposerProps | null, field: null as Record<string, unknown> | null }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: ContextComposerProps) => {
    h.props = p;
    return <div data-testid={p['data-testid']}>{p.above}{p.strip}{p.replacement ?? <div data-testid={p.composerTestId} />}</div>;
  },
}));
vi.mock('../canvas/CommentReplyField', () => ({
  CommentReplyField: (p: Record<string, unknown>) => { h.field = p; return <div data-testid={p['data-testid'] as string} />; },
}));
vi.mock('../../../hooks/useChatAttachmentUpload', () => ({ useChatAttachmentUpload: () => ({ uploadAll: vi.fn(), uploadOne: vi.fn() }) }));
vi.mock('../../../hooks/useAgentRunStatus', () => ({ requestAgentEdit: vi.fn(), useAgentRunStatus: () => () => undefined }));

const message = (text: string) => ({ html: '', text, mentions: [], privacy: 'visible' as const, files: [] });
const CTX = { mode: 'agent' as const, context: { kind: 'document' as const, id: 'd1', title: 'Plan' } };

beforeEach(() => { h.props = null; h.field = null; clearCommentReply('d1'); });
afterEach(cleanup);

describe('useDocumentComposer — editor vs reader', () => {
  it('an editor gets Agent by default, on', () => {
    render(<PageComposer canEdit documentId="d1" documentTitle="Plan" idToken="tok" displayName="Alice" onChatSend={vi.fn(async () => true)} />);
    expect(h.props?.mode).toBe('agent');
    expect(h.props?.modes).toEqual(['chat', 'agent', 'terminal']);
    expect(h.props?.disabledModes).toEqual(['terminal']);
    expect(h.props?.modeUnavailableReasons?.agent).toBeUndefined();
  });

  it('a reader gets Chat by default; Agent is listed but off with the reason', () => {
    render(<PageComposer canEdit={false} documentId="d1" documentTitle="Plan" idToken="tok" displayName="Bob" onChatSend={vi.fn(async () => true)} />);
    expect(h.props?.mode).toBe('chat');
    expect(h.props?.modes).toEqual(['chat', 'agent', 'terminal']);
    expect(h.props?.disabledModes).toEqual(['terminal', 'agent']);
    expect(h.props?.modeUnavailableReasons).toMatchObject({ agent: READER_AGENT_REASON, terminal: TERMINAL_UNAVAILABLE_REASON });
    expect(READER_AGENT_REASON).toBe('You can read this page — ask an editor to run the agent.');
    // /doc is the agent too: listed off with the same reason.
    expect(h.props?.commands?.find((c) => c.trigger === '/doc')).toMatchObject({ disabled: true, hint: READER_AGENT_REASON });
  });

  it('a reader switching to Agent stays in Chat, and no edit is started', async () => {
    const onChatSend = vi.fn(async () => true);
    const requestEdit = vi.fn();
    const onProposalsChange = vi.fn();
    render(<PageComposer canEdit={false} documentId="d1" documentTitle="Plan" idToken="tok" displayName="Bob" onChatSend={onChatSend} requestEdit={requestEdit} onProposalsChange={onProposalsChange} />);
    await act(async () => { h.props!.onModeChange?.('agent'); });
    expect(h.props?.mode).toBe('chat');
    await act(async () => { await h.props!.onSend(message('what does this mean?'), CTX); });
    expect(onChatSend).toHaveBeenCalledWith('what does this mean?', undefined);
    expect(requestEdit).not.toHaveBeenCalled();
    expect(onProposalsChange.mock.calls.every(([p]) => p === null)).toBe(true);
  });

  it("a reader can still answer a margin card's Reply", () => {
    const submit = vi.fn();
    render(<PageComposer canEdit={false} documentId="d1" documentTitle="Plan" idToken="tok" displayName="Bob" onChatSend={vi.fn(async () => true)} />);
    act(() => { startCommentReply({ documentId: 'd1', commentId: 'c-1', threadId: 'c-1', author: 'alice@local.dev', quote: 'Scope', mentionUsers: [], submit, assign: vi.fn(), resolve: vi.fn() }); });
    expect(screen.getByTestId('page-composer-reply')).toBeTruthy();
    act(() => { (h.field!.submit as (t: string) => void)('Agreed'); });
    expect(submit).toHaveBeenCalledWith('Agreed');
    expect(h.props!.mode).toBe('chat');
  });
});
