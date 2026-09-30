/**
 * Renaming a channel from its row menu.
 *
 * Two halves that are easy to get wrong separately: WHO is offered the row
 * (only a room's owner, because that is what the server enforces — an item
 * offered to anyone else is one that 403s), and what the rename does to the
 * address (nothing: the slug is the key and does not move, which is the
 * question that stops people pressing Rename at all).
 */
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Hoisted: `vi.mock` factories run before module-level consts exist.
const rooms_ = vi.hoisted(() => ({ updateRoom: vi.fn().mockResolvedValue({}), refetch: vi.fn().mockResolvedValue(undefined) }));
const updateRoom = rooms_.updateRoom;
vi.mock('@connorhoehn/realtime-modules/client/hangout-rooms', () => ({ updateRoom: rooms_.updateRoom }));

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {}, connectionState: 'connected', clientId: 'c1', currentChannel: 'general' }),
  useGatewayOptional: () => null,
  useChatReadReceipts: () => ({
    receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false,
    markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn(),
  }),
  useReactions: () => ({ reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn() }),
  usePins: () => ({ pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false }),
  useCapabilities: () => ({ capabilities: {}, enabled: {}, isLoading: false }),
  useFileUpload: () => ({ upload: vi.fn(), uploads: [], transfers: [], cancel: vi.fn(), cancelTransfer: vi.fn() }),
  useAttachmentSrc: () => undefined,
}));

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-ada', displayName: 'Ada', idToken: 'tok' }),
}));
vi.mock('../../contexts/NotificationsContext', () => ({
  useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }),
}));
vi.mock('../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));
vi.mock('../../hooks/useConversations', () => ({
  isMuted: () => false,
  useConversations: () => ({ patchConversation: vi.fn().mockResolvedValue(undefined), conversations: [], loading: false, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useChannelRecordings', () => ({ useChannelRecordings: () => ({ recordings: [], loading: false }) }));
vi.mock('../../hooks/useChat', () => ({ useChat: () => ({ messages: [], send: vi.fn(), loadHistory: vi.fn() }) }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), ContextComposer: () => <div data-testid="composer" /> }));
vi.mock('../../components/social/useConversationComposer', () => ({ useConversationComposer: () => ({}) }));
vi.mock('../../components/social/ChatSideDocument', () => ({ ChatSideDocument: () => <div data-testid="chat-side-document" /> }));

// Two rooms: one this person made, one they did not.
const rooms = [
  { slug: 'design-guild', name: 'Design Guild', createdBy: 'dev-ada', lastActiveAt: '2026-09-17T10:00:00.000Z' },
  { slug: 'someone-elses', name: 'Someone elses', createdBy: 'dev-bob', lastActiveAt: '2026-09-17T09:00:00.000Z' },
];
vi.mock('../../providers/HangoutDomainProvider', () => ({
  useHangoutDomainOptional: () => ({ hangoutRooms: { rooms, refetch: rooms_.refetch } }),
  useActiveSession: () => ({
    session: { phase: 'idle', inCall: false, lobbyName: null },
    registerDockTarget: () => () => {},
    activeDockId: null,
    dockTo: vi.fn(),
  }),
}));

import MessagesPage from '../MessagesPage';

afterEach(cleanup);
beforeEach(() => { updateRoom.mockClear(); rooms_.refetch.mockClear(); });

const open = async () => {
  render(<MemoryRouter initialEntries={['/social/chat?channel=room:design-guild']}><MessagesPage /></MemoryRouter>);
  await waitFor(() => expect(screen.getByTestId('dm-rail-list')).toBeInTheDocument());
};

// The row menu's testid is prefixed by the LIST's, which the rail sets.
const MENU = (channel: string) => `dm-rail-list-row-menu-${channel}`;
const rowMenu = (channel: string) => {
  fireEvent.click(screen.getByTestId(MENU(channel)));
  return screen.getByTestId(`${MENU(channel)}-panel`);
};

describe('who is offered Rename', () => {
  it('offers it on a room this person owns', async () => {
    await open();
    rowMenu('room:design-guild');
    expect(screen.getByTestId(`${MENU('room:design-guild')}-rename`)).toBeInTheDocument();
  });

  it('withholds it on a room somebody else owns', async () => {
    // The server answers 403 (`assertOwner`); a menu item that 403s is worse
    // than an absent one.
    await open();
    rowMenu('room:someone-elses');
    expect(screen.queryByTestId(`${MENU('room:someone-elses')}-rename`)).toBeNull();
  });
});

describe('renaming', () => {
  it('opens on the name the room currently has, not its slug', async () => {
    await open();
    fireEvent.click(rowMenu('room:design-guild').querySelector('[data-testid$="-rename"]')!);
    await waitFor(() => expect(screen.getByTestId('rename-channel-input')).toBeInTheDocument());
    expect((screen.getByTestId('rename-channel-input') as HTMLInputElement).value).toBe('Design Guild');
  });

  it('sends the trimmed name to the room, keyed by slug', async () => {
    await open();
    fireEvent.click(rowMenu('room:design-guild').querySelector('[data-testid$="-rename"]')!);
    await waitFor(() => expect(screen.getByTestId('rename-channel-input')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('rename-channel-input'), { target: { value: '  Design Council  ' } });
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(updateRoom).toHaveBeenCalledTimes(1));
    expect(updateRoom.mock.calls[0][1]).toBe('design-guild');
    expect(updateRoom.mock.calls[0][2]).toEqual({ name: 'Design Council' });
  });

  it('refuses to send an empty name rather than spending a round trip on it', async () => {
    await open();
    fireEvent.click(rowMenu('room:design-guild').querySelector('[data-testid$="-rename"]')!);
    await waitFor(() => expect(screen.getByTestId('rename-channel-input')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('rename-channel-input'), { target: { value: '   ' } });
    expect(screen.getByTestId('confirm-dialog-confirm')).toBeDisabled();
  });

  it('says the address does not move — the question that stops people pressing it', async () => {
    await open();
    fireEvent.click(rowMenu('room:design-guild').querySelector('[data-testid$="-rename"]')!);
    await waitFor(() => expect(screen.getByTestId('rename-channel-note')).toBeInTheDocument());
    expect(screen.getByTestId('rename-channel-note')).toHaveTextContent('design-guild');
    expect(screen.getByTestId('rename-channel-note')).toHaveTextContent('keep working');
  });
});

describe('after the rename lands', () => {
  it('refetches the rooms rather than trusting an echo that is not wired', async () => {
    // `useHangoutRooms` patches its list from a `room.updated` frame only when
    // it was given a `ws` subscriber, and this app gives it none. Without the
    // refetch the rename reached the server and the rail kept the old name —
    // seen in the browser, invisible to a test that only watched updateRoom.
    await open();
    fireEvent.click(rowMenu('room:design-guild').querySelector('[data-testid$="-rename"]')!);
    await waitFor(() => expect(screen.getByTestId('rename-channel-input')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('rename-channel-input'), { target: { value: 'Design Council' } });
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(rooms_.refetch).toHaveBeenCalledTimes(1));
  });
});

describe('renaming from the title itself', () => {
  it('double-clicking the title opens a field on a room you own', async () => {
    await open();
    fireEvent.doubleClick(screen.getByTestId('dm-thread-header-name'));
    // The header draws the '#'; the field shows what the header shows.
    expect((screen.getByTestId('dm-thread-header-name-input') as HTMLInputElement).value).toBe('#Design Guild');
  });

  it('sends the rename, keyed by slug, the same way the menu does', async () => {
    await open();
    fireEvent.doubleClick(screen.getByTestId('dm-thread-header-name'));
    const field = screen.getByTestId('dm-thread-header-name-input');
    // Typed WITH the sigil the header shows, because that is what is in the
    // box. Storing it would put '#' in the room's name and the next render
    // would add a second one.
    fireEvent.change(field, { target: { value: '#Design Council' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(updateRoom).toHaveBeenCalledTimes(1));
    expect(updateRoom.mock.calls[0][1]).toBe('design-guild');
    expect(updateRoom.mock.calls[0][2]).toEqual({ name: 'Design Council' });
  });

  it('leaves the title alone on a room somebody else owns', async () => {
    // Same gate as the row menu. An editable title that 403s on Enter is a
    // worse lie than a title that was never editable.
    render(<MemoryRouter initialEntries={['/social/chat?channel=room:someone-elses']}><MessagesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('dm-rail-list')).toBeInTheDocument());
    fireEvent.doubleClick(screen.getByTestId('dm-thread-header-name'));
    expect(screen.queryByTestId('dm-thread-header-name-input')).toBeNull();
  });
});
