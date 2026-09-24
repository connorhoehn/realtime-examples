// WS-J lane B: a margin comment handed to the page composer — Agent mode, the
// comment as a chip, the instruction prefilled, "Resolve when applied" on —
// and the send carries the comment to the agent-edit route.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { RichChatComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { DocumentComposerDock } from '../DocumentComposerDock';
import {
  clearCommentHandoff,
  commentHandoffFor,
  handOffComment,
  handoffChipLabel,
  handoffInstruction,
} from '../canvas/commentAgentHandoff';

type ComposerProps = ComponentProps<typeof RichChatComposer>;
const h = vi.hoisted(() => ({ props: null as ComposerProps | null, setContent: vi.fn() }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => {
  const react = await import('react');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    RichChatComposer: react.forwardRef((p: ComposerProps, ref) => {
      h.props = p;
      react.useImperativeHandle(ref, () => ({
        editor: { isDestroyed: false, chain: () => ({ setContent: (html: string) => { h.setContent(html); return { focus: () => ({ run: () => true }) }; } }) },
        focus: () => {},
        insertText: () => {},
      }));
      return <div data-testid={p['data-testid']} />;
    }),
  };
});
vi.mock('../../../hooks/useChatAttachmentUpload', () => ({ useChatAttachmentUpload: () => ({ uploadAll: vi.fn(), uploadOne: vi.fn() }) }));
vi.mock('../../../hooks/useAgentRunStatus', () => ({ requestAgentEdit: vi.fn(), useAgentRunStatus: () => () => undefined }));

const message = (text: string) => ({ html: '', text, mentions: [], privacy: 'visible' as const, files: [] });
const carol = { documentId: 'd1', commentId: 'c-1', author: 'carol@local.dev', text: 'Rollback procedure needs an owner — I can take it if nobody has.', quote: 'Publish the rollback procedure' };

beforeEach(() => { h.props = null; h.setContent.mockReset(); clearCommentHandoff('d1'); });
afterEach(cleanup);

describe('commentAgentHandoff helpers', () => {
  it('derives the instruction and the chip from the comment', () => {
    expect(handoffInstruction(carol)).toBe('Address carol’s comment: Rollback procedure needs an owner — I can take it if nobody has.');
    expect(handoffInstruction({ ...carol, instruction: 'make Carol the owner' })).toBe('make Carol the owner');
    expect(handoffChipLabel(carol)).toBe('carol on “Publish the rollback procedure”');
  });
});

describe('DocumentComposerDock — a comment handed over', () => {
  it('switches to Agent, adds the comment chip, prefills and sends with the comment', async () => {
    const requestEdit = vi.fn(async () => ({ runId: 'run-1', pipelineId: 'document-agent-edit', documentId: 'd1', agent: { userId: 'a', displayName: 'Haiku' } }));
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" requestEdit={requestEdit} />);
    act(() => { handOffComment(carol); });

    expect(h.props!.mode).toBe('agent');
    expect(h.props!.references).toEqual([
      { id: 'd1', label: 'Plan' },
      { id: 'comment:c-1', label: 'carol on “Publish the rollback procedure”' },
    ]);
    expect(h.setContent).toHaveBeenCalledWith('<p>Address carol’s comment: Rollback procedure needs an owner — I can take it if nobody has.</p>');
    expect(screen.getByTestId('page-composer-comment').textContent).toMatch(/Answering carol@local\.dev’s comment/);

    await act(async () => { await h.props!.onSend(message('Address carol’s comment: add Carol as the rollback owner')); });
    expect(requestEdit).toHaveBeenCalledWith('tok', expect.objectContaining({
      instruction: 'Address carol’s comment: add Carol as the rollback owner', commentId: 'c-1', resolveOnApply: true,
    }));
    expect(commentHandoffFor('d1')).toBeNull();
  });

  it('"Resolve when applied" off travels with the send; removing the chip drops the comment', async () => {
    const requestEdit = vi.fn(async () => ({ runId: 'run-1', pipelineId: 'p', documentId: 'd1', agent: { userId: 'a', displayName: 'Haiku' } }));
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" requestEdit={requestEdit} />);
    act(() => { handOffComment(carol); });
    fireEvent.click(screen.getByTestId('page-composer-comment-resolve'));
    await act(async () => { await h.props!.onSend(message('do it')); });
    expect(requestEdit).toHaveBeenLastCalledWith('tok', expect.objectContaining({ commentId: 'c-1', resolveOnApply: false }));

    act(() => { handOffComment(carol); });
    act(() => { h.props!.onRemoveReference!('comment:c-1'); });
    expect(commentHandoffFor('d1')).toBeNull();
    await act(async () => { await h.props!.onSend(message('plain edit')); });
    expect(requestEdit).toHaveBeenLastCalledWith('tok', expect.not.objectContaining({ commentId: expect.anything() }));
  });
});
