/**
 * The DM/room composer is ui-components' ContextComposer (conversation), REAL
 * here (no stub): it arrives as the one-line idle row, a Reply expands it to
 * the card with the quote above, and the call shelf stays in ChatPanel's dock
 * slot directly above the composer slot — the same node — through the expand.
 */
import { act, render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Hoisted: `vi.mock` factories run before module-level consts exist.
const rooms_ = vi.hoisted(() => ({ updateRoom: vi.fn().mockResolvedValue({}), refetch: vi.fn().mockResolvedValue(undefined) }));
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
const MESSAGES = [
  { id: 'm1', clientId: 'c-bob', userId: 'dev-bob', displayName: 'Bob', content: 'Can you look at the deck?', timestamp: '2026-09-17T10:00:00.000Z' },
];
vi.mock('../../hooks/useChat', () => ({ useChat: () => ({ messages: MESSAGES, send: vi.fn(), loadHistory: vi.fn(), pendingCount: 0 }) }));
vi.mock('../../components/social/ChatSideDocument', () => ({ ChatSideDocument: () => <div data-testid="chat-side-document" /> }));

const rooms = [
  { slug: 'design-guild', name: 'Design Guild', createdBy: 'dev-ada', lastActiveAt: '2026-09-17T10:00:00.000Z' },
];
// The live call is THIS room's; docked in the chat unless a test says not.
const dock_ = vi.hoisted(() => ({
  activeDockId: 'chat-canvas' as string | null,
  targets: [] as Array<Record<string, unknown>>,
  unregistered: new Set<Record<string, unknown>>(),
  dockTo: vi.fn(),
  session: { phase: 'live', inCall: true, lobbyName: 'room:design-guild' } as Record<string, unknown>,
}));
vi.mock('../../providers/HangoutDomainProvider', () => ({
  useHangoutDomainOptional: () => ({ hangoutRooms: { rooms, refetch: rooms_.refetch } }),
  useActiveSession: () => ({
    session: dock_.session,
    registerDockTarget: (t: Record<string, unknown>) => { dock_.targets.push(t); return () => { dock_.unregistered.add(t); }; },
    activeDockId: dock_.activeDockId,
    dockTo: dock_.dockTo,
  }),
}));

import MessagesPage from '../MessagesPage';
import { openMessageActions } from '../../test-utils/messageActions';

afterEach(cleanup);
beforeEach(() => { dock_.session = { phase: 'live', inCall: true, lobbyName: 'room:design-guild' }; dock_.activeDockId = 'chat-canvas'; dock_.targets.length = 0; dock_.unregistered.clear(); dock_.dockTo.mockClear(); });


// Tiptap measures the caret; jsdom has no layout.
beforeAll(() => {
  const rects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect;
  for (const proto of [Range.prototype, Element.prototype]) {
    if (!proto.getClientRects) Object.assign(proto, { getClientRects: rects });
    if (!proto.getBoundingClientRect) Object.assign(proto, { getBoundingClientRect: rect });
  }
});

const open = async () => {
  render(<MemoryRouter initialEntries={['/social/chat?channel=room:design-guild']}><MessagesPage /></MemoryRouter>);
  await waitFor(() => expect(screen.getByTestId('chat-call-dock')).toBeInTheDocument());
  await waitFor(() => expect(screen.getByTestId('rich-chat-surface')).toBeInTheDocument());
};

describe('the conversation composer (ContextComposer)', () => {
  it('arrives collapsed; Reply expands it with the quote; the shelf stays put above it', async () => {
    await open();
    const composer = screen.getByTestId('rich-chat-surface');
    expect(composer).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByTestId('rich-chat-surface-mode-pill')).toHaveTextContent('Chat');
    const slot = screen.getByTestId('chat-panel-dock-slot');
    const shelf = screen.getByTestId('chat-call-dock');
    expect(slot.contains(shelf)).toBe(true);
    expect(slot.nextElementSibling).toBe(screen.getByTestId('chat-panel-composer-slot'));
    // No page actions, workflows or context chip in a conversation.
    expect(screen.queryByTestId('composer-workflow')).toBeNull();
    expect(screen.queryByTestId('rich-chat-surface-references')).toBeNull();

    openMessageActions(screen.getAllByTestId('chat-message')[0]!);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Reply' })[0]!); });
    await waitFor(() => expect(screen.getByTestId('composer-reply')).toHaveTextContent('Can you look at the deck?'));
    expect(screen.getByTestId('rich-chat-surface')).toHaveAttribute('data-collapsed', 'false');
    // The same shelf node, still in the dock slot above the composer.
    expect(screen.getByTestId('chat-call-dock')).toBe(shelf);
    expect(screen.getByTestId('chat-panel-dock-slot').contains(shelf)).toBe(true);
    expect(screen.getByTestId('chat-panel-composer-slot').contains(screen.getByTestId('composer-reply'))).toBe(true);

    await act(async () => { fireEvent.click(screen.getByTestId('composer-reply-dismiss')); });
    await waitFor(() => expect(screen.getByTestId('rich-chat-surface')).toHaveAttribute('data-collapsed', 'true'));
    expect(screen.getByTestId('chat-call-dock')).toBe(shelf);
  });
});
