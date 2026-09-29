// A margin card's Reply puts the page composer into Reply mode: the reply bar,
// the reply field (dock variant) with "Reply to frank…", Send posting to the
// card's thread, and Escape / × returning to the mode the composer had. The
// field is ContextComposer's `replacement`; the rows above it stay.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import { DocumentComposerHarness as PageComposer } from './documentComposerHarness';
import { clearCommentReply, commentReplyFor, handOffComment, replyPlaceholder, startCommentReply } from '../canvas/commentAgentHandoff';

const h = vi.hoisted(() => ({ props: null as ContextComposerProps | null, field: null as Record<string, unknown> | null }));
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
vi.mock('../canvas/CommentReplyField', () => ({
  CommentReplyField: (p: Record<string, unknown>) => { h.field = p; return <div data-testid={p['data-testid'] as string} />; },
}));
vi.mock('../../../hooks/useChatAttachmentUpload', () => ({ useChatAttachmentUpload: () => ({ uploadAll: vi.fn(), uploadOne: vi.fn() }) }));
vi.mock('../../../hooks/useAgentRunStatus', () => ({ requestAgentEdit: vi.fn(), useAgentRunStatus: () => () => undefined }));

const submit = vi.fn();
const frank = {
  documentId: 'd1', commentId: 'c-1', threadId: 'c-1', author: 'frank@local.dev', quote: 'Validate the migration in staging',
  mentionUsers: [], submit, assign: vi.fn(), resolve: vi.fn(),
};

beforeEach(() => { h.props = null; h.field = null; submit.mockReset(); clearCommentReply('d1'); });
afterEach(cleanup);

describe('useDocumentComposer — Reply mode', () => {
  it('swaps the agent composer for the reply field, and Send posts to the thread', () => {
    render(<PageComposer documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" />);
    act(() => { h.props!.onModeChange?.('agent'); });
    act(() => { startCommentReply(frank); });

    expect(screen.queryByTestId('page-composer')).toBeNull();
    expect(screen.getByTestId('page-composer-reply').textContent).toMatch(/Replying to frank@local\.dev on “Validate the migration in staging”/);
    expect(h.field!.variant).toBe('dock');
    expect(h.field!.placeholder).toBe('Reply to frank…');
    expect(replyPlaceholder('frank@local.dev')).toBe('Reply to frank…');

    act(() => { (h.field!.submit as (t: string) => void)('On it'); });
    expect(submit).toHaveBeenCalledWith('On it');
    expect(commentReplyFor('d1')).toBeNull();
    // Back to the mode it had.
    expect(screen.getByTestId('page-composer')).toBeTruthy();
    expect(h.props!.mode).toBe('agent');
  });

  it('× (and Escape, via close) returns without posting; Ask agent takes over from Reply', () => {
    render(<PageComposer documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" />);
    act(() => { startCommentReply(frank); });
    fireEvent.click(screen.getByTestId('page-composer-reply-dismiss'));
    expect(commentReplyFor('d1')).toBeNull();
    expect(submit).not.toHaveBeenCalled();

    act(() => { startCommentReply(frank); });
    act(() => { (h.field!.close as () => void)(); });
    expect(screen.getByTestId('page-composer')).toBeTruthy();

    act(() => { startCommentReply(frank); });
    act(() => { handOffComment({ documentId: 'd1', commentId: 'c-1', author: 'frank@local.dev', text: 'x' }); });
    expect(commentReplyFor('d1')).toBeNull();
    expect(h.props!.mode).toBe('agent');
  });
});
