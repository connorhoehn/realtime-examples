/**
 * Where the call goes when the pane is a whiteboard.
 *
 * `embedded` normally turns the document's video dock off, and rightly: a
 * document beside a conversation is a reading pane, and the call belongs to
 * the thread it is sitting next to. A whiteboard is the case that breaks the
 * rule — it takes the pane, the thread is off screen, and two people drawing
 * together are usually on a call while they do it. Without this the only dock
 * in reach was the floating widget over the board.
 */
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../doc-editor/DocumentEditorPage', () => ({
  default: (p: { documentId: string; embedded?: boolean; callDock?: boolean }) => (
    <div
      data-testid="doc-editor"
      data-document-id={p.documentId}
      data-embedded={p.embedded ? 'true' : 'false'}
      data-call-dock={p.callDock ? 'true' : 'false'}
    />
  ),
}));
vi.mock('../../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({ ws: {}, onMessage: () => () => {} }),
}));
vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob' }),
}));

const documents = [
  { id: 'doc-page', title: 'RFC', type: 'custom' },
  { id: 'doc-board', title: 'Sketch', type: 'diagram' },
];
vi.mock('../../../providers/DocumentsDomainProvider', () => ({
  useDocumentsDomainOptional: () => ({ documents, createDocument: vi.fn(), presence: {}, updateDocumentMeta: vi.fn() }),
}));

import { ChatSideDocument } from '../ChatSideDocument';

afterEach(cleanup);

const open = (documentId: string) =>
  render(
    <MemoryRouter>
      <ChatSideDocument documentId={documentId} onClose={vi.fn()} frameless />
    </MemoryRouter>,
  );

describe('the call dock in a side-panel document', () => {
  it('lets the call land in a whiteboard', () => {
    open('doc-board');
    expect(screen.getByTestId('doc-editor').getAttribute('data-call-dock')).toBe('true');
  });

  it('leaves it to the conversation for a written document', () => {
    open('doc-page');
    expect(screen.getByTestId('doc-editor').getAttribute('data-call-dock')).toBe('false');
  });

  // The dock is the only difference. Everything else about the embed — no
  // header of its own, the host frames it — is unchanged for both.
  it('is still an embed either way', () => {
    open('doc-board');
    expect(screen.getByTestId('doc-editor').getAttribute('data-embedded')).toBe('true');
  });
});
