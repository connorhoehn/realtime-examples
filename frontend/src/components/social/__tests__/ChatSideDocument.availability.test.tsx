/**
 * A document chip outlives its document. Opening one whose document was
 * deleted mounted the editor on an id nothing answers for — an empty pane.
 * The pane now asks platform-api once and says which of three things is true.
 */
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../doc-editor/DocumentEditorPage', () => ({
  default: (p: { documentId: string }) => <div data-testid="doc-editor" data-document-id={p.documentId} />,
}));
vi.mock('../../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({ ws: {}, onMessage: () => () => {} }),
}));
vi.mock('../../../contexts/IdentityContext', () => {
  const identity = { userId: 'dev-dave', displayName: 'Dave', idToken: 'tok-dave' };
  return { useIdentityContext: () => identity };
});

const documents = [
  { id: 'doc-live', title: 'RFC', type: 'custom', createdBy: 'dev-eve' },
  { id: 'doc-eves-private', title: 'Eve notes', type: 'custom', createdBy: 'dev-eve' },
  { id: 'doc-daves-new', title: 'Fresh', type: 'custom', createdBy: 'dev-dave' },
];
vi.mock('../../../providers/DocumentsDomainProvider', () => ({
  useDocumentsDomainOptional: () => ({ documents, trashedDocuments: [], presence: {} }),
}));

import { ChatSideDocument } from '../ChatSideDocument';
import { resetDocumentProbes } from '../../../hooks/useDocumentAvailability';

const statusFor: Record<string, number> = {
  'doc-live': 200,
  'doc-eves-private': 404, // platform-api 404s an unshared document too
  'doc-daves-new': 404, // no platform-api row yet
  'audit-171-own-1790219591853': 404,
  'doc-refused': 403,
};
const fetchMock = vi.fn(async (url: string) => {
  const id = decodeURIComponent(String(url).split('/api/documents/')[1].split('/')[0]);
  const status = statusFor[id] ?? 500;
  return new Response(JSON.stringify(status === 200 ? { lifecycle: { status: 'draft' } } : { error: 'Document not found' }), { status });
});

beforeEach(() => {
  resetDocumentProbes();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (documentId: string, onClose = vi.fn()) => {
  render(
    <MemoryRouter>
      <ChatSideDocument documentId={documentId} onClose={onClose} frameless />
    </MemoryRouter>,
  );
  return onClose;
};

describe('a document beside the chat, by availability', () => {
  it('present: a readable document opens in the editor', async () => {
    open('doc-live');
    expect(screen.getByTestId('doc-editor')).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('doc-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-side-document-unavailable')).toBeNull();
  });

  it('404, not in the list: says it is no longer available, and Close closes', async () => {
    const onClose = open('audit-171-own-1790219591853');
    // Not listed, so the editor is not mounted on a guess.
    expect(screen.queryByTestId('doc-editor')).toBeNull();
    const empty = await screen.findByTestId('chat-side-document-unavailable');
    expect(empty).toHaveTextContent('This document is no longer available');
    expect(screen.getByTestId('chat-side-document')).toHaveAttribute('data-availability', 'gone');
    fireEvent.click(screen.getByTestId('chat-side-document-unavailable-close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('403: says you do not have access', async () => {
    open('doc-refused');
    expect(await screen.findByTestId('chat-side-document-unavailable')).toHaveTextContent('You don’t have access to this document');
    expect(screen.queryByTestId('doc-editor')).toBeNull();
  });

  it('404 on a document the list still carries (another owner, not shared): no access', async () => {
    open('doc-eves-private');
    expect(await screen.findByTestId('chat-side-document-unavailable')).toHaveTextContent('You don’t have access to this document');
    expect(screen.queryByTestId('doc-editor')).toBeNull();
  });

  it('404 on a listed document you created (no server row yet): still opens', async () => {
    open('doc-daves-new');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('doc-editor')).toBeInTheDocument();
  });

  it('a server blip does not block the document', async () => {
    open('doc-unknown-5xx');
    expect(await screen.findByTestId('doc-editor')).toBeInTheDocument();
  });

  it('asks once per document, however often it is opened', async () => {
    open('doc-refused');
    await screen.findByTestId('chat-side-document-unavailable');
    cleanup();
    open('doc-refused');
    await screen.findByTestId('chat-side-document-unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
