// The unread badge would not clear while you were reading the thread.
//
// Measured: Carol had the thread open and on screen; three messages arrived;
// the nav badge went 2 → 5 and a "3" pill appeared on the very conversation
// whose messages were visible. Clicking the row again did nothing — the old
// code cleared once, inside the click handler, over the notifications array
// captured in that closure. Only navigating away and back appeared to help,
// and only because MessagesPage remounted with an empty list.
//
// Counting was never the bug (it was accurate and survived reload); clearing
// was. These tests pin the CLEARING rule.

// The page opens a recording by route, so it needs a Router. The library
// panels it composes stay router-free — the routing lives in the app.
import { MemoryRouter } from 'react-router';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mocks for everything MessagesPage joins together ────────────────────
const markAsRead = vi.fn();
let notifications: Array<Record<string, unknown>> = [];

vi.mock('../../contexts/NotificationsContext', () => ({
  useSharedNotifications: () => ({ notifications, markAsRead }),
}));
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {}, connectionState: 'connected' }),
  useGatewayOptional: () => null,
  // The composer uploads attachments over HTTP before sending. These tests are
  // about unread counts, so the transport just has to exist.
  // Reactions are channel-scoped and gateway-driven. These tests are about
  // unread counts, so the transport just has to exist and stay empty.
  // Read receipts arrive over the socket; these suites mount the page without
  // one, and an unlisted export throws the moment the module is imported.
  useChatReadReceipts: () => ({
    receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false,
    markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn(),
  }),
  useReactions: () => ({
    reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn(),
  }),
  // Pins are channel state fetched over the gateway's REST half. These tests
  // are about unread counts, so the channel has none.
  usePins: () => ({
    pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false,
  }),
  // The conversation's views are capability-gated. These tests are about
  // unread counts, so the gate answers "everything is provisioned" and gets
  // out of the way.
  useCapabilities: () => ({
    capabilities: {},
    enabled: {
      'conversation.files': true,
      'conversation.documents': true,
      'conversation.pins': true,
      'conversation.mentions': true,
      'conversation.calls': true,
    },
    isLoading: false,
  }),
  useFileUpload: () => ({
    upload: vi.fn(async () => ({ transferId: 'transfer-1' })),
    uploads: [],
    transfers: [],
    cancel: vi.fn(),
    cancelTransfer: vi.fn(),
    removeCompleted: vi.fn(),
  }),
}));
vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'dev-carol', displayName: 'Carol', userEmail: null, idToken: 'tok', onSignOut: vi.fn(),
  }),
}));
vi.mock('../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [
    { userId: 'dev-hank', displayName: 'Hank Anderson', online: true },
  ],
}));
const refresh = vi.fn();
vi.mock('../../hooks/useConversations', () => ({
  isMuted: () => false,
  useConversations: () => ({ patchConversation: vi.fn().mockResolvedValue(undefined),
    conversations: [
      {
        channel: 'chat:dm:dev-carol:dev-hank',
        peers: ['dev-carol', 'dev-hank'],
        lastMessageAt: '2026-08-25T20:00:00.000Z',
        lastMessagePreview: 'hi',
        lastMessageUserId: 'dev-hank',
      },
      {
        channel: 'chat:dm:dev-carol:dev-bob',
        peers: ['dev-carol', 'dev-bob'],
        lastMessageAt: '2026-08-25T19:00:00.000Z',
        lastMessagePreview: 'yo',
        lastMessageUserId: 'dev-bob',
      },
    ],
    loading: false,
    refresh,
  }),
}));
const loadHistory = vi.fn();
vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: vi.fn(), loadHistory }),
}));

import { MessagesPage, notificationsClearedByViewing } from '../MessagesPage';

const OPEN = 'chat:dm:dev-carol:dev-hank';
const OTHER = 'chat:dm:dev-carol:dev-bob';

function chatNotif(id: string, channel: string, read = false) {
  return { id, type: 'chat', read, channel, timestamp: '2026-08-25T20:00:00.000Z' };
}

// ── The rule itself, with no DOM in the way ─────────────────────────────
describe('notificationsClearedByViewing', () => {
  it('clears every unread notification for the open thread, not just the ones present at select time', () => {
    const list = [chatNotif('n1', OPEN), chatNotif('n2', OPEN), chatNotif('n3', OPEN)];
    expect(notificationsClearedByViewing(list, OPEN, true)).toEqual(['n1', 'n2', 'n3']);
  });

  it('leaves other threads alone', () => {
    const list = [chatNotif('n1', OPEN), chatNotif('n2', OTHER)];
    expect(notificationsClearedByViewing(list, OPEN, true)).toEqual(['n1']);
  });

  it('leaves already-read and non-chat notifications alone', () => {
    const list = [
      chatNotif('read', OPEN, true),
      { id: 'call', type: 'call', read: false, channel: OPEN },
      chatNotif('fresh', OPEN),
    ];
    expect(notificationsClearedByViewing(list, OPEN, true)).toEqual(['fresh']);
  });

  it('clears nothing when no thread is open', () => {
    expect(notificationsClearedByViewing([chatNotif('n1', OPEN)], null, true)).toEqual([]);
  });

  it('clears nothing while the tab is hidden — mounted is not read', () => {
    expect(notificationsClearedByViewing([chatNotif('n1', OPEN)], OPEN, false)).toEqual([]);
  });

  it('reads the channel from a nested payload too', () => {
    const list = [{ id: 'n1', type: 'chat', read: false, payload: { channel: OPEN } }];
    expect(notificationsClearedByViewing(list, OPEN, true)).toEqual(['n1']);
  });
});

// ── The page actually applying it ───────────────────────────────────────
describe('MessagesPage — unread clears while the thread is on screen', () => {
  beforeEach(() => {
    markAsRead.mockClear();
    notifications = [];
  });
  afterEach(() => { vi.useRealTimers(); });

  async function openThread() {
    const view = render(<MemoryRouter><MessagesPage /></MemoryRouter>);
    const row = (await screen.findAllByTestId('conversation-row'))[0];
    fireEvent.click(row);
    return view;
  }

  it('marks messages that arrive AFTER the thread is open as read', async () => {
    const view = await openThread();
    await waitFor(() => expect(screen.getByTestId('dm-thread-chat')).toBeInTheDocument());

    // Three DMs land while Carol sits in the thread.
    notifications = [chatNotif('a', OPEN), chatNotif('b', OPEN), chatNotif('c', OPEN)];
    view.rerender(<MemoryRouter><MessagesPage /></MemoryRouter>);

    await waitFor(() => {
      expect(markAsRead.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'c']);
    });
  });

  it('does not touch unread counts for threads that are NOT open', async () => {
    const view = await openThread();
    await waitFor(() => expect(screen.getByTestId('dm-thread-chat')).toBeInTheDocument());

    notifications = [chatNotif('mine', OPEN), chatNotif('theirs', OTHER)];
    view.rerender(<MemoryRouter><MessagesPage /></MemoryRouter>);

    await waitFor(() => expect(markAsRead).toHaveBeenCalledWith('mine'));
    expect(markAsRead).not.toHaveBeenCalledWith('theirs');
  });

  it('clears the notifications already waiting when the thread is opened', async () => {
    notifications = [chatNotif('waiting', OPEN)];
    await openThread();
    await waitFor(() => expect(markAsRead).toHaveBeenCalledWith('waiting'));
  });

  it('clears nothing before a thread is opened', () => {
    notifications = [chatNotif('a', OPEN), chatNotif('b', OTHER)];
    render(<MemoryRouter><MessagesPage /></MemoryRouter>);
    expect(markAsRead).not.toHaveBeenCalled();
  });
});
