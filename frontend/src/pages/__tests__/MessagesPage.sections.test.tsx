/**
 * Filing conversations under headings of your own — the Slack/Teams custom
 * section, end to end from the row menu.
 *
 * Per person: the gateway keeps it on the row it already has at (userId,
 * channel), so two people in one channel file it differently and neither sees
 * the other's arrangement. What is pinned here is the CLIENT half — that the
 * menu reaches the picker, that the picker sends what the gateway expects
 * (including `null` for "unfile", which REMOVEs the attribute rather than
 * storing ""), and that the rail groups by the result.
 */
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const conv = vi.hoisted(() => ({ patch: vi.fn().mockResolvedValue(undefined) }));

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {}, connectionState: 'connected', clientId: 'c1', currentChannel: 'room:alpha' }),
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
vi.mock('@connorhoehn/realtime-modules/client/hangout-rooms', () => ({ updateRoom: vi.fn() }));
vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-ada', displayName: 'Ada', idToken: 'tok' }),
}));
vi.mock('../../contexts/NotificationsContext', () => ({
  useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }),
}));
vi.mock('../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));
vi.mock('../../hooks/useChannelRecordings', () => ({ useChannelRecordings: () => ({ recordings: [], loading: false }) }));
vi.mock('../../hooks/useChat', () => ({ useChat: () => ({ messages: [], send: vi.fn(), loadHistory: vi.fn() }) }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), ContextComposer: () => <div data-testid="composer" /> }));
vi.mock('../../components/social/useConversationComposer', () => ({ useConversationComposer: () => ({}) }));
vi.mock('../../components/social/ChatSideDocument', () => ({ ChatSideDocument: () => <div data-testid="chat-side-document" /> }));
// The rail lists ROOMS (plus the current and visited channels), so the
// fixture's conversations have to be rooms to appear at all.
const ROOMS = [
  { slug: 'alpha', name: 'Alpha', createdBy: 'dev-ada', lastActiveAt: '2026-09-17T10:00:00.000Z' },
  { slug: 'beta', name: 'Beta', createdBy: 'dev-ada', lastActiveAt: '2026-09-17T09:00:00.000Z' },
  { slug: 'gamma', name: 'Gamma', createdBy: 'dev-ada', lastActiveAt: '2026-09-17T08:00:00.000Z' },
];
vi.mock('../../providers/HangoutDomainProvider', () => ({
  useHangoutDomainOptional: () => ({ hangoutRooms: { rooms: ROOMS, refetch: vi.fn() } }),
  useActiveSession: () => ({
    session: { phase: 'idle', inCall: false, lobbyName: null },
    registerDockTarget: () => () => {}, activeDockId: null, dockTo: vi.fn(),
  }),
}));

// Two channels already filed under "Work", one loose.
vi.mock('../../hooks/useConversations', () => ({
  isMuted: () => false,
  useConversations: () => ({
    patchConversation: conv.patch,
    loading: false,
    refresh: vi.fn(),
    conversations: [
      { channel: 'room:alpha', peers: [], lastMessageAt: '2026-09-17T10:00:00.000Z', lastMessagePreview: 'a', lastMessageUserId: null, section: 'Work' },
      { channel: 'room:beta', peers: [], lastMessageAt: '2026-09-17T09:00:00.000Z', lastMessagePreview: 'b', lastMessageUserId: null, section: 'Work' },
      { channel: 'room:gamma', peers: [], lastMessageAt: '2026-09-17T08:00:00.000Z', lastMessagePreview: 'c', lastMessageUserId: null },
    ],
  }),
}));

import MessagesPage from '../MessagesPage';

afterEach(cleanup);
beforeEach(() => conv.patch.mockClear());

const open = async () => {
  render(<MemoryRouter initialEntries={['/social/chat?channel=room:alpha']}><MessagesPage /></MemoryRouter>);
  await waitFor(() => expect(screen.getByTestId('dm-rail-list')).toBeInTheDocument());
};

const MENU = (channel: string) => `dm-rail-list-row-menu-${channel}`;
const rowMenu = (channel: string) => {
  fireEvent.click(screen.getByTestId(MENU(channel)));
  return screen.getByTestId(`${MENU(channel)}-panel`);
};

describe('the rail groups by the headings this person made', () => {
  it('puts both filed rows under their heading', async () => {
    await open();
    const work = screen.getByRole('list', { name: 'Work' });
    expect(work).toBeInTheDocument();
    expect(work.querySelectorAll('[data-testid="conversation-row"]')).toHaveLength(2);
  });

  it('leaves the unfiled row in the default groups', async () => {
    await open();
    const channels = screen.getByRole('list', { name: 'Channels' });
    expect(channels.querySelectorAll('[data-testid="conversation-row"]')).toHaveLength(1);
  });
});

describe('filing from the row menu', () => {
  it('opens on the section the row is already in', async () => {
    await open();
    fireEvent.click(rowMenu('room:alpha').querySelector('[data-testid$="-section"]')!);
    await waitFor(() => expect(screen.getByTestId('conversation-section-input')).toBeInTheDocument());
    expect((screen.getByTestId('conversation-section-input') as HTMLInputElement).value).toBe('Work');
  });

  it('sends the trimmed name for the channel', async () => {
    await open();
    fireEvent.click(rowMenu('room:gamma').querySelector('[data-testid$="-section"]')!);
    await waitFor(() => expect(screen.getByTestId('conversation-section-input')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('conversation-section-input'), { target: { value: '  Reading  ' } });
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(conv.patch).toHaveBeenCalledWith('room:gamma', { section: 'Reading' }));
  });

  it('sends null to unfile, not an empty string', async () => {
    // The gateway REMOVEs the attribute on null and rejects "" outright —
    // "send null to clear it". An empty box means the default groups.
    await open();
    fireEvent.click(rowMenu('room:alpha').querySelector('[data-testid$="-section"]')!);
    await waitFor(() => expect(screen.getByTestId('conversation-section-input')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('conversation-section-input'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(conv.patch).toHaveBeenCalledWith('room:alpha', { section: null }));
  });

  it('says so on the button rather than leaving an empty box ambiguous', async () => {
    await open();
    fireEvent.click(rowMenu('room:alpha').querySelector('[data-testid$="-section"]')!);
    await waitFor(() => expect(screen.getByTestId('conversation-section-input')).toBeInTheDocument());
    expect(screen.getByTestId('confirm-dialog-confirm')).toHaveTextContent('Move');
    fireEvent.change(screen.getByTestId('conversation-section-input'), { target: { value: '' } });
    expect(screen.getByTestId('confirm-dialog-confirm')).toHaveTextContent('Remove from section');
  });

  it('offers the headings already in use', async () => {
    // The second thread you file belongs in a section that exists, and
    // retyping it from memory is how you end up with "Work" and "work".
    await open();
    fireEvent.click(rowMenu('room:gamma').querySelector('[data-testid$="-section"]')!);
    await waitFor(() => expect(screen.getByTestId('conversation-section-input')).toBeInTheDocument());
    const options = [...document.querySelectorAll('#conversation-sections option')].map((o) => o.getAttribute('value'));
    expect(options).toContain('Work');
  });

  it('tells the reader nobody else sees their filing', async () => {
    await open();
    fireEvent.click(rowMenu('room:alpha').querySelector('[data-testid$="-section"]')!);
    await waitFor(() => expect(screen.getByTestId('conversation-section-note')).toBeInTheDocument());
    expect(screen.getByTestId('conversation-section-note')).toHaveTextContent('Only you see this');
  });
});
