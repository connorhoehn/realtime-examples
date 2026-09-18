/**
 * The whiteboard half of a conversation's Documents tab.
 *
 * `/diagram` could already make one and the editor has drawn them for a
 * while, but nothing in a conversation offered it — so a whiteboard was
 * reachable only by somebody who knew the slash command. These lock the three
 * things that make it a feature rather than an affordance: the button creates
 * a diagram bound to THIS thread, a whiteboard opened beside the chat takes
 * the pane instead of a column, and a written document still splits.
 */
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@connorhoehn/realtime-modules/client', () => ({
  useGateway: () => ({
    send: vi.fn(), onMessage: () => () => {}, connectionState: 'connected',
    clientId: 'c1', currentChannel: 'general',
  }),
  useGatewayOptional: () => null,
  useChatReadReceipts: () => ({
    receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false,
    markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn(),
  }),
  useReactions: () => ({ reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn() }),
  usePins: () => ({ pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false }),
  // The surface renders the INTERSECTION of what the app declares and what
  // the gateway provisions, so an empty map here hides the Documents tab
  // entirely and every assertion below would pass for the wrong reason.
  useCapabilities: () => ({
    capabilities: {}, isLoading: false,
    enabled: { 'conversation.documents': true, 'conversation.files': true, 'conversation.pins': true },
  }),
  useFileUpload: () => ({ upload: vi.fn(), uploads: [], transfers: [], cancel: vi.fn(), cancelTransfer: vi.fn() }),
  useAttachmentSrc: () => undefined,
}));

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: null }),
}));
vi.mock('../../contexts/NotificationsContext', () => ({
  useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }),
}));
vi.mock('../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [{ userId: 'dev-frank', displayName: 'Frank Davis' }],
}));
vi.mock('../../hooks/useConversations', () => ({
  isMuted: () => false,
  useConversations: () => ({ patchConversation: vi.fn().mockResolvedValue(undefined), conversations: [], loading: false, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useChannelRecordings', () => ({ useChannelRecordings: () => ({ recordings: [], loading: false }) }));
vi.mock('../../hooks/useChat', () => ({ useChat: () => ({ messages: [], send: vi.fn(), loadHistory: vi.fn() }) }));
vi.mock('../../components/social/RichChatSurface', () => ({ RichChatSurface: () => <div data-testid="composer" /> }));
// The real one is a full collaborative editor. Only which document the pane
// was asked for matters here — and whether the call was allowed to dock in it.
vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: (p: { documentId: string }) => (
    <div data-testid="chat-side-document" data-document-id={p.documentId} />
  ),
}));

const createDocument = vi.fn();
const documents = [
  { id: 'doc-page', title: 'RFC', type: 'custom', status: 'active', createdBy: 'dev-bob', createdAt: '', updatedAt: '', icon: '📄' },
  { id: 'doc-board', title: 'Sketch', type: 'diagram', status: 'active', createdBy: 'dev-bob', createdAt: '', updatedAt: '', icon: '🧭' },
];
vi.mock('../../providers/DocumentsDomainProvider', () => ({
  useDocumentsDomainOptional: () => ({ documents, createDocument, presence: {}, updateDocumentMeta: vi.fn() }),
  useDocumentsDomain: () => ({ documents, createDocument, presence: {}, updateDocumentMeta: vi.fn() }),
}));

import MessagesPage from '../MessagesPage';

afterEach(cleanup);
beforeEach(() => createDocument.mockClear());

const renderAt = (path: string) =>
  render(<MemoryRouter initialEntries={[path]}><MessagesPage /></MemoryRouter>);

const openDocumentsTab = async () => {
  renderAt('/social/chat?channel=general');
  await waitFor(() => expect(screen.getByRole('tab', { name: /Documents/ })).toBeInTheDocument());
  fireEvent.click(screen.getByRole('tab', { name: /Documents/ }));
};

describe('starting a whiteboard from a conversation', () => {
  it('offers it beside "new document", not instead of it', async () => {
    await openDocumentsTab();
    expect(screen.getByTestId('channel-documents-create')).toBeInTheDocument();
    expect(screen.getByTestId('channel-documents-create-whiteboard')).toBeInTheDocument();
  });

  it('creates a diagram bound to the conversation it was started from', async () => {
    await openDocumentsTab();
    fireEvent.click(screen.getByTestId('channel-documents-create-whiteboard'));
    expect(createDocument).toHaveBeenCalledTimes(1);
    // `type` is what the server stores and what the layout reads back;
    // `shape` is the client-side instruction that makes the body a canvas.
    // A whiteboard missing either is a board that opens as a text document.
    expect(createDocument.mock.calls[0][0]).toMatchObject({
      type: 'diagram', shape: 'diagram', channel: 'general',
    });
  });

  it('opens what it just made, rather than adding a row to the list', async () => {
    // `open: true` is the documents PAGE's mechanism — it matches on title
    // against a queue nothing on this page reads — so pressing the button used
    // to leave you looking at the list you pressed it from.
    await openDocumentsTab();
    fireEvent.click(screen.getByTestId('channel-documents-create-whiteboard'));
    const meta = createDocument.mock.calls[0][0];
    expect(meta.open).toBe(false);
    act(() => meta.onCreated({ id: 'doc-new' }));
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
    expect(screen.getByTestId('chat-side-document').getAttribute('data-document-id')).toBe('doc-new');
  });

  it('still makes a written document from the other row', async () => {
    await openDocumentsTab();
    fireEvent.click(screen.getByTestId('channel-documents-create'));
    expect(createDocument.mock.calls[0][0]).toMatchObject({ shape: 'page', channel: 'general' });
  });
});

describe('how a whiteboard is laid out beside the chat', () => {
  it('gives the board the whole pane', async () => {
    renderAt('/social/chat?channel=general&doc=doc-board');
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
    expect(screen.getByTestId('chat-full-canvas')).toBeInTheDocument();
    // No divider to drag, because there is nothing on the other side of it.
    expect(screen.queryByTestId('chat-split')).toBeNull();
  });

  it('keeps the split for a written document — that one you read while talking', async () => {
    renderAt('/social/chat?channel=general&doc=doc-page');
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
    expect(screen.getByTestId('chat-split')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-full-canvas')).toBeNull();
  });

  it('splits for a document it has never heard of rather than hiding the thread', async () => {
    // The list is a subscription; an id that arrived in a link before the
    // frame did must not blank the conversation on a guess.
    renderAt('/social/chat?channel=general&doc=doc-unknown');
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
    expect(screen.getByTestId('chat-split')).toBeInTheDocument();
  });
});
