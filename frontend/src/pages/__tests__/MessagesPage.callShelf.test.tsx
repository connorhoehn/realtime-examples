/**
 * The call you are on, in its conversation (CHAT-CALL-SHELF-PLAN): the chat
 * registers its dock target as the mockup-02 shelf, holds it in ChatPanel's
 * `dock` slot directly above the composer, keeps it there while a document or
 * the call's own side panel is open beside the thread, and hosts that side
 * panel in the same right-hand pane.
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

afterEach(cleanup);
beforeEach(() => { dock_.session = { phase: 'live', inCall: true, lobbyName: 'room:design-guild' }; dock_.activeDockId = 'chat-canvas'; dock_.targets.length = 0; dock_.unregistered.clear(); dock_.dockTo.mockClear(); });

const open = async (search = '') => {
  render(<MemoryRouter initialEntries={[`/social/chat?channel=room:design-guild${search}`]}><MessagesPage /></MemoryRouter>);
  await waitFor(() => expect(screen.getByTestId('chat-call-dock')).toBeInTheDocument());
};
const lastTarget = () => dock_.targets[dock_.targets.length - 1] as {
  id: string; layout?: string; title?: string; element: HTMLElement;
  sidePanel?: { element: HTMLElement | null; activeTab: string | null; onTabChange: (t: string | null) => void };
};

describe('the conversation call shelf', () => {
  it('registers the chat dock as the shelf, named for the conversation', async () => {
    await open();
    const t = lastTarget();
    expect(t.id).toBe('chat-canvas');
    expect(t.layout).toBe('shelf');
    expect(t.title).toBe('#Design Guild');
    expect(t.sidePanel?.activeTab).toBeNull();
  });

  it('A14: a dropped call (Lost the call, Rejoin on offer) keeps its shelf in the dock slot', async () => {
    dock_.session = { phase: 'ended', inCall: false, dropped: true, lobbyName: 'room:design-guild' };
    await open();
    expect(screen.getByTestId('chat-panel-dock-slot').contains(screen.getByTestId('chat-call-dock'))).toBe(true);
    cleanup();
    // The same `ended` phase without `dropped` (a call that is over) has no shelf.
    dock_.session = { phase: 'ended', inCall: false, lobbyName: 'room:design-guild' };
    render(<MemoryRouter initialEntries={['/social/chat?channel=room:design-guild']}><MessagesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('chat-panel-composer-slot')).toBeInTheDocument());
    expect(screen.queryByTestId('chat-call-dock')).toBeNull();
  });

  it('holds the call in the dock slot directly above the composer', async () => {
    await open();
    const slot = screen.getByTestId('chat-panel-dock-slot');
    const shelf = screen.getByTestId('chat-call-dock');
    expect(slot.contains(shelf)).toBe(true);
    // Docked: the overlay's host sits in the shelf, bare — no slot frame and
    // no second pop-out control (CallDock has its own).
    expect(shelf.getAttribute('data-docked')).toBe('true');
    expect(shelf.contains(lastTarget().element)).toBe(true);
    expect(screen.queryByTestId('chat-call-dock-undock')).toBeNull();
    const composer = screen.getByTestId('chat-panel-composer-slot');
    expect(slot.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.nextElementSibling).toBe(composer);
  });

  it('stays docked while a document is open beside the chat', async () => {
    await open('&doc=d1');
    expect(screen.getByTestId('chat-side-document')).toBeInTheDocument();
    expect(screen.getByTestId('chat-panel-dock-slot').contains(screen.getByTestId('chat-call-dock'))).toBe(true);
    // The shelf's target is still registered: a side pane no longer steps it aside.
    expect(dock_.unregistered.has(dock_.targets[dock_.targets.length - 1]!)).toBe(false);
    expect(lastTarget().layout).toBe('shelf');
  });

  it("hosts the call's side panel in the right-hand pane", async () => {
    await open('&panel=call:people');
    const pane = screen.getByTestId('chat-call-side-panel');
    const t = lastTarget();
    expect(t.sidePanel?.activeTab).toBe('people');
    expect(pane.contains(t.sidePanel!.element)).toBe(true);
    // And the shelf is still above the composer.
    expect(screen.getByTestId('chat-panel-dock-slot').contains(screen.getByTestId('chat-call-dock'))).toBe(true);
  });

  it('offers the compact drop prompt while the call floats', async () => {
    dock_.activeDockId = null;
    await open();
    const shelf = screen.getByTestId('chat-call-dock');
    expect(shelf.getAttribute('data-compact')).toBe('true');
    expect(shelf.getAttribute('data-call-dock-target')).toBe('chat-canvas');
    expect(screen.getByTestId('chat-panel-dock-slot').contains(shelf)).toBe(true);
  });
});
