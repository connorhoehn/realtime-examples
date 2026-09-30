/**
 * `/call` in a DM.
 *
 * The command's scope reads `canCall` through a ref the page writes during
 * render. That ref used to be written BELOW the memo that evaluates the scope,
 * so the render in which a call first became possible — the hangout provider
 * mounting, the peer's row arriving — evaluated `/call` against the previous
 * render's `false`; `canCall` then stayed true, nothing re-evaluated it, and a
 * DM with someone online never listed `/call`. The composer skips disabled
 * commands in its `/` menu, which is how "disabled" read as "missing".
 */
import { render, screen, waitFor, cleanup } from '@testing-library/react';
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

const HANGOUT = () => ({
  activeSession: { phase: 'idle', lobbyName: null, roomSlug: null, roomName: null, callId: null, participantCount: 0, inRoomNotOnCall: false },
  inCallUserIds: new Set<string>(),
  inCallUserCalls: new Map(),
  hangoutRooms: { rooms: [] },
  openHangout: vi.fn(),
  callUser: vi.fn(),
  callUsers: h.callUsers,
  joinRoomBySlug: vi.fn(),
  endSession: vi.fn(),
});

// The server lists /search, so the page's command list settles with one more
// re-registration AFTER mount — the bug hid whenever that landed after the
// call became possible, and showed whenever it landed before.
const LIST = { commands: [{ trigger: '/search', pipelineId: 'people-search', label: 'Find people', hint: 'by what they know', description: 'Find people by what they know', requires: { argumentText: true } }] };

beforeEach(() => {
  h.composerCommands = [];
  h.hangout = null;
  h.callUsers.mockReset();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (String(input).endsWith('/api/chat/commands')) return new Response(JSON.stringify(LIST), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const DM = '/social/chat?channel=chat:dm:dev-bob:dev-frank';
const page = () => (
  <MemoryRouter initialEntries={[DM]}>
    <MessagesPage />
  </MemoryRouter>
);
const enabled = () => (screen.getByTestId('composer').getAttribute('data-commands') ?? '').split(' ');

describe('/call in a DM', () => {
  it('lists /call once the call becomes possible, even after every other command has settled', async () => {
    const { rerender } = render(page());
    // The server layer has landed and there is no hangout: /call is present but out of scope.
    await waitFor(() => expect(enabled()).toContain('/search'));
    expect(enabled()).not.toContain('/call');
    expect(h.composerCommands.find((c) => c.trigger === '/call')).toMatchObject({ disabled: true });

    // The hangout provider arrives with nothing else changing.
    h.hangout = HANGOUT();
    rerender(page());
    await waitFor(() => expect(enabled()).toContain('/call'));
    const call = h.composerCommands.find((c) => c.trigger === '/call')!;
    expect(call.disabled).toBeUndefined();
    expect(call.hint).toMatch(/audio by default/);
  });

  it('lists /call from the first paint when the hangout is there before the page', async () => {
    h.hangout = HANGOUT();
    render(page());
    await waitFor(() => expect(enabled()).toContain('/call'));
    await waitFor(() => expect(enabled()).toContain('/search'));
    expect(enabled()).toContain('/call');
  });
});
