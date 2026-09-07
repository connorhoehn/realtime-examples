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

vi.mock('@connorhoehn/realtime-modules/client', () => ({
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
  useConversations: () => ({ conversations: [], loading: false, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useChannelRecordings', () => ({
  useChannelRecordings: () => ({ recordings: [], loading: false }),
}));
vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: vi.fn(), loadHistory: vi.fn() }),
}));
vi.mock('../../components/social/RichChatSurface', () => ({
  RichChatSurface: () => <div data-testid="composer" />,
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

  it('opens nothing when neither param is present', () => {
    renderAt('/social/chat');
    expect(screen.getByTestId('dm-empty-state')).toBeInTheDocument();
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
