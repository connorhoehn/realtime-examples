/**
 * Group DMs too large for the member-addressed name (`chat:dmg:<hash>`).
 *
 * The gateway refuses a hashed group whose members it never recorded
 * (realtime-modules 0.146), so the page records the group through
 * POST /api/chat/dm-groups (useConversations().createDmGroup) before opening
 * it. It used to refuse such groups outright.
 */
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Five people with long ids: with the viewer, past the 100-character name.
const OTHERS = vi.hoisted(() => ['alice', 'carol', 'dave', 'erin', 'frank'].map((n) => `${n}-0123456789abcdef`));
const createDmGroup = vi.hoisted(() => vi.fn());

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
  usePeopleDirectory: () => OTHERS.map((userId) => ({ userId, displayName: userId.split('-')[0] })),
}));
vi.mock('../../hooks/useConversations', () => ({
  isMuted: () => false,
  useConversations: () => ({
    patchConversation: vi.fn().mockResolvedValue(undefined),
    conversations: [],
    loading: false,
    refresh: vi.fn(),
    createDmGroup,
  }),
}));
// The picker itself is ui-components' and tested there; here a stand-in that
// starts a chat with everyone and shows the page's refusal.
vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NewChatDialog: (p: { open: boolean; error?: string | null; onStart: (ids: string[]) => void }) => (p.open ? (
    <div data-testid="dm-people-picker">
      <button type="button" data-testid="picker-start-all" onClick={() => p.onStart(OTHERS)}>Start</button>
      {p.error ? <p data-testid="picker-error">{p.error}</p> : null}
    </div>
  ) : null),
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
import { dmChatChannelFor } from '../../lib/dmChannel';

afterEach(cleanup);
// A block body: a function returned from beforeEach is run as its teardown.
beforeEach(() => { createDmGroup.mockReset(); });

const renderPage = (path = '/social/chat') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MessagesPage />
    </MemoryRouter>,
  );

describe('starting a group DM too large for its name', () => {
  it('records the group with the gateway, then opens it', async () => {
    const channel = await dmChatChannelFor(['dev-bob', ...OTHERS]);
    expect(channel).toMatch(/^chat:dmg:/);
    createDmGroup.mockResolvedValue({ channel, members: ['dev-bob', ...OTHERS].sort() });

    renderPage();
    fireEvent.click(screen.getByTestId('rail-new-chat-header'));
    fireEvent.click(await screen.findByTestId('picker-start-all'));

    await waitFor(() => expect(screen.getByTestId('dm-thread')).toBeInTheDocument());
    expect(createDmGroup).toHaveBeenCalledTimes(1);
    expect([...createDmGroup.mock.calls[0][0]].sort()).toEqual(['dev-bob', ...OTHERS].sort());
    expect(screen.queryByTestId('picker-error')).toBeNull();
  });

  it('opens nothing and says why when the gateway refuses', async () => {
    createDmGroup.mockRejectedValue(new Error('group conversations need the conversations index'));

    renderPage();
    fireEvent.click(screen.getByTestId('rail-new-chat-header'));
    fireEvent.click(await screen.findByTestId('picker-start-all'));

    await waitFor(() => expect(screen.getByTestId('picker-error'))
      .toHaveTextContent('We could not start that group: group conversations need the conversations index'));
    expect(screen.queryByTestId('dm-thread')).toBeNull();
  });

  it('a link to the same group goes through the same call', async () => {
    const channel = await dmChatChannelFor(['dev-bob', ...OTHERS]);
    createDmGroup.mockResolvedValue({ channel, members: ['dev-bob', ...OTHERS].sort() });
    renderPage(`/social/chat?dm=${OTHERS.join(',')}`);
    await waitFor(() => expect(screen.getByTestId('dm-thread')).toBeInTheDocument());
    expect(createDmGroup).toHaveBeenCalledTimes(1);
  });

  it('a two-person DM never calls it', async () => {
    renderPage(`/social/chat?dm=${OTHERS[0]}`);
    await waitFor(() => expect(screen.getByTestId('dm-thread')).toBeInTheDocument());
    expect(createDmGroup).not.toHaveBeenCalled();
  });
});
