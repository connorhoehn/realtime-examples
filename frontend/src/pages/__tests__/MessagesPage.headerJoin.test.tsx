/**
 * The DM header's "Join the call" (join-knock, docs/design/document-calls/
 * audit/A10/join-knock.md).
 *
 * It used to open the peer's lobby directly (`openHangout(lobby, …, isJoiner)`):
 * no `status` check, no knock, no ring. On someone else's private call the
 * joiner's header read "In call" over nothing (platform-api 404s a stranger
 * on a `dm:` lobby) and nobody inside was asked; on a stale in-call marker it
 * showed "Calling Carol…" and never rang her. The header now hands the
 * decision to the provider's one Join path, with a ring of this
 * conversation's people as the fallback for a call that is over.
 */
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposerCommand } from '@connorhoehn/ui-components/social';

const h = vi.hoisted(() => ({
  composerCommands: [] as ComposerCommand[],
  hangout: null as null | Record<string, unknown>,
  callUsers: vi.fn(),
}));

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({
    send: vi.fn(),
    onMessage: () => () => {},
    connectionState: 'connected',
    clientId: 'c1',
    currentChannel: 'general',
  }),
  useGatewayOptional: () => null,
  // Read receipts arrive over the socket; these suites mount the page without
  // one, and an unlisted export throws the moment the module is imported.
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
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: 'tok' }),
}));
vi.mock('../../contexts/NotificationsContext', () => ({
  useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }),
}));
// The one peer in the DM, online.
vi.mock('../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [{ userId: 'dev-frank', displayName: 'Frank Davis', online: true }],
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
// The hangout domain is swapped per test: absent, then present — the order
// the bug needed.
vi.mock('../../providers/HangoutDomainProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHangoutDomainOptional: () => h.hangout,
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: { commands?: ComposerCommand[] }) => {
    h.composerCommands = p.commands ?? [];
    return <div data-testid="composer" data-commands={(p.commands ?? []).filter((c) => !c.disabled).map((c) => c.trigger).join(' ')} />;
  },
}));
vi.mock('../../components/social/useConversationComposer', () => ({ useConversationComposer: () => ({}) }));
vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: () => <div data-testid="chat-side-document" />,
}));
vi.mock('../../providers/DocumentsDomainProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocumentsDomainOptional: () => ({ documents: [], presence: {}, createDocument: vi.fn() }),
}));

import MessagesPage from '../MessagesPage';

const joinCallInProgress = vi.fn();
const openHangout = vi.fn();
const HANGOUT = (calls: Map<string, { lobbyName: string; callId: string }>) => ({
  activeSession: { phase: 'idle', lobbyName: null, roomSlug: null, roomName: null, callId: null, participantCount: 0, inRoomNotOnCall: false },
  inCallUserIds: new Set<string>(calls.keys()),
  inCallUserCalls: calls,
  hangoutRooms: { rooms: [] },
  openHangout,
  callUser: vi.fn(),
  callUsers: h.callUsers,
  joinCallInProgress,
  joinRoomBySlug: vi.fn(),
  endSession: vi.fn(),
});

beforeEach(() => {
  h.composerCommands = [];
  h.callUsers.mockReset();
  joinCallInProgress.mockReset();
  openHangout.mockReset();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const DM = '/social/chat?channel=chat:dm:dev-bob:dev-frank';
const page = () => (
  <MemoryRouter initialEntries={[DM]}>
    <MessagesPage />
  </MemoryRouter>
);

describe('the DM header\'s Join the call', () => {
  it('goes through the provider\'s Join path (status → walk in / knock / ring), never straight into the lobby', async () => {
    // Frank is on a call with someone else — a private call Bob is not named in.
    h.hangout = HANGOUT(new Map([['dev-frank', { lobbyName: 'dm:dev-frank:dev-zed', callId: 'c-1' }]]));
    render(page());
    const join = await screen.findByTestId('dm-thread-video-call');
    await waitFor(() => expect(join.getAttribute('aria-label')).toMatch(/join/i));
    fireEvent.click(join);

    expect(openHangout).not.toHaveBeenCalled();
    expect(joinCallInProgress).toHaveBeenCalledTimes(1);
    const [lobby, opts] = joinCallInProgress.mock.calls[0] as [string, { ownerId: string; ownerName: string; audioOnly: boolean; ringFresh: () => void }];
    expect(lobby).toBe('dm:dev-frank:dev-zed');
    expect(opts).toMatchObject({ ownerId: 'dev-frank', ownerName: 'Frank Davis', audioOnly: false });

    // A stale marker: the fallback rings this conversation's people.
    expect(h.callUsers).not.toHaveBeenCalled();
    opts.ringFresh();
    expect(h.callUsers).toHaveBeenCalledWith([{ userId: 'dev-frank', displayName: 'Frank Davis' }], false);
  });

  it('with nobody on a call, the header rings as before', async () => {
    h.hangout = HANGOUT(new Map());
    render(page());
    const call = await screen.findByTestId('dm-thread-video-call');
    fireEvent.click(call);
    expect(joinCallInProgress).not.toHaveBeenCalled();
    expect(h.callUsers).toHaveBeenCalledWith([{ userId: 'dev-frank', displayName: 'Frank Davis' }], false);
  });
});
