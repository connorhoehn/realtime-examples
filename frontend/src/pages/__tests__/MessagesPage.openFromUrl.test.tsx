/**
 * Opening a conversation from OUTSIDE the page.
 *
 * The shell sidebar lives outside this route and cannot reach its state, so
 * what to open travels in the URL. Both params were being SET by the sidebar
 * and neither was read: clicking a name changed the URL and opened nothing,
 * and clicking a channel routed its name as if it were a userId — a DM with
 * nobody. These pin the two shapes, and the clearing that stops a handled
 * param from re-opening on every later render.
 */
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({
    send: vi.fn(),
    onMessage: () => () => {},
    connectionState: 'connected',
    clientId: 'c1',
    currentChannel: 'general',
  }),
  // The page resolves authenticated attachment URLs through this. Null is the
  // honest answer here: there is no socket in a component test.
  useGatewayOptional: () => null,
  // Read receipts arrive over the socket; these suites mount the page without
  // one, and an unlisted export throws the moment the module is imported.
  useChatReadReceipts: () => ({
    receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false,
    markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn(),
  }),
  useReactions: () => ({
    reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn(),
  }),
  usePins: () => ({
    pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false,
  }),
  useCapabilities: () => ({ capabilities: {}, enabled: {}, isLoading: false }),
  useFileUpload: () => ({ upload: vi.fn(), uploads: [], transfers: [], cancel: vi.fn(), cancelTransfer: vi.fn() }),
  useAttachmentSrc: () => undefined,
}));

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: null }),
}));
vi.mock('../../contexts/NotificationsContext', () => ({
  useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }),
}));
// Returns the array itself, not { people } — matched to the real signature.
vi.mock('../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [{ userId: 'dev-frank', displayName: 'Frank Davis' }],
}));
vi.mock('../../hooks/useConversations', () => ({
  isMuted: () => false,
  useConversations: () => ({ patchConversation: vi.fn().mockResolvedValue(undefined), conversations: [], loading: false, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useChannelRecordings', () => ({
  useChannelRecordings: () => ({ recordings: [], loading: false }),
}));
vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: vi.fn(), loadHistory: vi.fn() }),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: () => <div data-testid="composer" />,
}));
vi.mock('../../components/social/useConversationComposer', () => ({ useConversationComposer: () => ({}) }));
// The document beside the chat is a full editor; here only WHICH document the
// side panel was asked to show matters, and that it renders frameless inside
// the library's panel frame.
vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: (p: { documentId: string; frameless?: boolean }) => (
    <div data-testid="chat-side-document" data-document-id={p.documentId} data-frameless={p.frameless ? 'true' : 'false'} />
  ),
}));

import MessagesPage from '../MessagesPage';

afterEach(cleanup);

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MessagesPage />
    </MemoryRouter>,
  );

describe('opening from the URL', () => {
  // Clicking a channel used to route its name as a userId, which opened a DM
  // with a person who does not exist.
  it('opens a named channel, identified as a channel', async () => {
    renderAt('/social/chat?channel=general');
    await waitFor(() => expect(screen.getByTestId('dm-thread-header')).toHaveTextContent('#general'));
  });

  it('opens the DM with a person', async () => {
    renderAt('/social/chat?dm=dev-frank');
    await waitFor(() => expect(screen.getByTestId('dm-thread-header')).toHaveTextContent('Frank Davis'));
  });

  // Nothing named in the URL opens no conversation — and the pane is not an
  // empty column: it shows Activity, what is waiting on you across every
  // channel, until you pick one. The refusal state (a `?dm=` that could not
  // open) keeps its own words; see the tests for it above.
  it('opens nothing when neither param is present, and shows Activity in the pane', () => {
    renderAt('/social/chat');
    expect(screen.queryByTestId('dm-thread')).toBeNull();
    expect(screen.getByTestId('activity-view')).toBeInTheDocument();
    expect(screen.queryByTestId('dm-empty-state')).toBeNull();
  });

  // A channel opened from the URL has to be in the list, or it is selected and
  // invisible — the list would say "no conversations" while showing one.
  it('puts the channel in the conversation list', async () => {
    renderAt('/social/chat?channel=general');
    await waitFor(() =>
      expect(screen.getByTestId('dm-rail-list')).toHaveTextContent('general'),
    );
  });
});

describe('the side panel from the URL', () => {
  // `?doc=<id>` predates the generic panel and links to it exist; it has to
  // keep opening the document, now through the panel registry.
  it('keeps ?doc=<id> opening the document beside the chat, inside the panel frame', async () => {
    renderAt('/social/chat?channel=general&doc=doc-9');
    await waitFor(() => expect(screen.getByTestId('chat-side-panel')).toBeInTheDocument());
    const body = screen.getByTestId('chat-side-document');
    expect(body.getAttribute('data-document-id')).toBe('doc-9');
    expect(body.getAttribute('data-frameless')).toBe('true');
    // One header, the frame's — the document body draws none of its own.
    expect(screen.getByTestId('chat-side-panel-close')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-side-document-close')).toBeNull();
  });

  it('opens a generic ?panel=<kind>:<id> and says so when nothing renders that kind', async () => {
    renderAt('/social/chat?channel=general&panel=trace:t-1');
    await waitFor(() => expect(screen.getByTestId('chat-side-panel')).toBeInTheDocument());
    expect(screen.getByTestId('chat-side-panel-empty')).toHaveTextContent('trace');
    expect(screen.queryByTestId('chat-side-document')).toBeNull();
  });

  // A server command's `result: { kind: 'panel', panel: { kind: 'graph', id } }`
  // lands here as `?panel=graph:<id>`; the graph kind has a renderer, fed by
  // platform-api's panels route with the panel id in the path.
  it('renders ?panel=graph:<id> through the graph renderer, loaded from platform-api by id', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/chat/panels/graph/')) {
        return new Response(JSON.stringify({ title: 'Experts', query: 'redis', people: [{ id: 'dev-frank', name: 'Frank Davis', tags: ['redis'] }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      renderAt('/social/chat?channel=general&panel=graph:g-1');
      await waitFor(() => expect(screen.getByTestId('chat-graph-panel-people')).toBeInTheDocument());
      expect(screen.queryByTestId('chat-side-panel-empty')).toBeNull();
      const urls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.endsWith('/api/chat/panels/graph/g-1'))).toBe(true);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('shows no panel when the URL names none', async () => {
    renderAt('/social/chat?channel=general');
    await waitFor(() => expect(screen.getByTestId('dm-thread-header')).toBeInTheDocument());
    expect(screen.queryByTestId('chat-side-panel')).toBeNull();
  });
});
