// The docked card's strip with the REAL composer (no mock): the mockup's
// `/ commands` hint and paperclip render from what the dock passes.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentComposerDock } from '../DocumentComposerDock';

vi.mock('../../../hooks/useAgentRunStatus', () => ({
  requestAgentEdit: vi.fn(),
  useAgentRunStatus: () => () => undefined,
}));
vi.mock('../../../hooks/useChatAttachmentUpload', () => ({
  useChatAttachmentUpload: () => ({ uploadAll: vi.fn(), uploadOne: vi.fn() }),
}));

afterEach(cleanup);

describe('DocumentComposerDock strip (real composer)', () => {
  it('Chat mode with a conversation: B, I, link, list, the paperclip and the muted "/ commands"', () => {
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onChatSend={vi.fn(async () => true)} chatChannel="doc:d1" />);
    expect(screen.getByTestId('page-composer-commands-hint').textContent).toBe('/ commands');
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy();
  });

  it('Agent mode (no conversation): "/ commands" stays, the paperclip is absent — not disabled', () => {
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" />);
    expect(screen.getByTestId('page-composer-commands-hint').textContent).toBe('/ commands');
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
  });
});
