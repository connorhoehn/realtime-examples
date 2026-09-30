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

const pinState = vi.hoisted(() => ({ error: undefined as Error | undefined }));

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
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
  usePins: () => ({ pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false, error: pinState.error }),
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
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), ContextComposer: () => <div data-testid="composer" /> }));
vi.mock('../../components/social/useConversationComposer', () => ({ useConversationComposer: () => ({}) }));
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
beforeEach(() => { createDocument.mockClear(); pinState.error = undefined; });

const renderAt = (path: string) =>
  render(<MemoryRouter initialEntries={[path]}><MessagesPage /></MemoryRouter>);

const openDocumentsTab = async () => {
  renderAt('/social/chat?channel=general');
  await waitFor(() => expect(screen.getByRole('tab', { name: /Documents/ })).toBeInTheDocument());
  fireEvent.click(screen.getByRole('tab', { name: /Documents/ }));
};

describe('starting a whiteboard from a conversation', () => {
  it('surfaces pin failures in the conversation', async () => {
    pinState.error = new Error('The server refused this pin');
    renderAt('/social/chat?channel=general');
    expect(await screen.findByTestId('chat-pins-error')).toHaveTextContent('The server refused this pin');
  });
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
  // The first version gave the board the whole pane and hid the thread. That
  // was wrong: you sketch WITH the people in the conversation, their messages
  // are half of it, and a board that swallowed the thread stopped reading as
  // part of a channel and started reading as a separate app the link had
  // navigated to.
  it('keeps the conversation on screen', async () => {
    renderAt('/social/chat?channel=general&doc=doc-board');
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
    expect(screen.getByTestId('chat-split')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-full-canvas')).toBeNull();
  });

  it('gives the board more of the width than a document gets', async () => {
    // Remembered separately, because "where does the line go" has a different
    // answer for a canvas than for a page.
    renderAt('/social/chat?channel=general&doc=doc-board');
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
    const board = Number(screen.getByRole('separator').getAttribute('aria-valuenow'));
    cleanup();
    renderAt('/social/chat?channel=general&doc=doc-page');
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
    const page = Number(screen.getByRole('separator').getAttribute('aria-valuenow'));
    expect(board).toBeLessThan(page);
  });

  it('names the conversation the panel belongs to', async () => {
    // The rail highlight is a long way from the thing you are reading.
    renderAt('/social/chat?channel=general&doc=doc-board');
    await waitFor(() => expect(screen.getByTestId('chat-side-panel-subtitle')).toBeInTheDocument());
    expect(screen.getByTestId('chat-side-panel-subtitle')).toHaveTextContent('#general');
  });
});

describe('giving the board the whole pane, on request', () => {
  // The default keeps the thread — a board that swallowed the conversation
  // stopped reading as part of a channel. But "give me the room" is a real
  // thing to want mid-sketch, so it is a control rather than a rule.
  const openBoard = async () => {
    renderAt('/social/chat?channel=general&doc=doc-board');
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
  };

  it('starts split, with the chat still there', async () => {
    await openBoard();
    expect(screen.getByTestId('chat-split')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-board-expanded')).toBeNull();
  });

  it('hands the board the pane when asked, and gives it back', async () => {
    await openBoard();
    fireEvent.click(screen.getByTestId('chat-side-panel-expand'));
    await waitFor(() => expect(screen.getByTestId('chat-board-expanded')).toBeInTheDocument());
    expect(screen.queryByTestId('chat-split')).toBeNull();

    expect(screen.getByRole('button', { name: 'Show chat' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Show chat' }));
    await waitFor(() => expect(screen.getByTestId('chat-split')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Expand board' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('still says which conversation it belongs to while expanded', async () => {
    // The whole reason the first full-canvas attempt was wrong: it read as a
    // separate app. Expanded is only acceptable while it still says #general.
    await openBoard();
    fireEvent.click(screen.getByTestId('chat-side-panel-expand'));
    await waitFor(() => expect(screen.getByTestId('chat-board-expanded')).toBeInTheDocument());
    expect(screen.getByTestId('chat-side-panel-subtitle')).toHaveTextContent('#general');
  });

  it('offers nothing to expand on a written document', async () => {
    renderAt('/social/chat?channel=general&doc=doc-page');
    await waitFor(() => expect(screen.getByTestId('chat-side-document')).toBeInTheDocument());
    expect(screen.queryByTestId('chat-side-panel-expand')).toBeNull();
  });

  it('puts the thread back when the board is closed', async () => {
    // Otherwise the next thing opened here inherits the board's full width and
    // the conversation stays hidden behind something that never asked for it.
    await openBoard();
    fireEvent.click(screen.getByTestId('chat-side-panel-expand'));
    await waitFor(() => expect(screen.getByTestId('chat-board-expanded')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('chat-side-panel-close'));
    await waitFor(() => expect(screen.getByTestId('chat-split')).toBeInTheDocument());
    expect(screen.queryByTestId('chat-board-expanded')).toBeNull();
  });
});
