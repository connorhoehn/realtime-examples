// Pins the WIRING, end to end on the page: something happens in the document
// and a notice leaves for the room.
//
// The sibling suites cover the two halves separately — `roomNotice.test.ts`
// for which events are worth a room's attention, `useRoomActivityNotices.test.tsx`
// for delivering one exactly once. Both can be green while the page never
// calls either, which is the failure this codebase keeps re-shipping: a
// feature built, tested, and then not connected. So this one drives the real
// DocumentEditorPage through a real button and watches the socket.
//
// It also pins the two ends of the channel derivation meeting: the room comes
// from `meta.roomLobby` (what the document REMEMBERS, not a live call), and
// the channel is whatever `roomFeedChannel` makes of it — the same string the
// docked chat panel reads and the header's "Share to #room" posts into.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

import type { UseWebSocketReturn } from '../../../hooks/useWebSocket';
import type { ActiveSessionApi } from '../../../contexts/activeSession';
import type { GatewayMessage } from '../../../types/gateway';
import type { UseDocumentLifecycleReturn } from '../../../hooks/useDocumentLifecycle';

// ---------------------------------------------------------------------------
// The page's world. Same stub set the sibling page suites use — mounting the
// real providers drags in an SFU.
// ---------------------------------------------------------------------------

const transition = vi.fn(async () => ({
  ok: true as const,
  from: 'in_review' as const,
  to: 'approved' as const,
  action: 'approve' as const,
}));

vi.mock('../../../hooks/useDocumentLifecycle', () => ({
  useDocumentLifecycle: (): UseDocumentLifecycleReturn => ({
    lifecycle: null,
    status: 'in_review',
    availableActions: ['approve'],
    can: () => true,
    outstandingReviews: [],
    terminal: false,
    legacyClaim: null,
    loading: false,
    transitioning: false,
    error: null,
    clearError: vi.fn(),
    transition,
    refresh: vi.fn(async () => {}),
  }),
}));

/** No live call and no room session: the room must come from `meta` alone. */
const NO_SESSION: ActiveSessionApi = {
  session: {
    inCall: false, phase: 'idle', lobbyName: null, roomSlug: null,
    roomName: null, callId: null, participantCount: 0, inRoomNotOnCall: false,
  },
  registerDockTarget: () => () => {},
  activeDockId: null,
  dockTo: () => {},
} as unknown as ActiveSessionApi;

vi.mock('../../../providers/HangoutDomainProvider', () => ({
  useActiveSession: () => NO_SESSION,
  HangoutDomainProvider: ({ children }: { children: React.ReactNode }) => children,
  HangoutDomainOverlays: () => null,
  useHangoutDomain: () => null,
  useHangoutDomainOptional: () => null,
}));

/** Set per test — this is the document's memory of which room it belongs to. */
let roomLobby: string | undefined = 'room:design';

vi.mock('../../../hooks/useCollaborativeDoc', () => ({
  useCollaborativeDoc: () => ({
    meta: {
      id: 'doc-1', title: 'Q3 Launch Plan', sourceType: 'notes', sourceId: '',
      createdBy: 'u-1', createdAt: '', aiModel: '', status: 'draft',
      ...(roomLobby ? { roomLobby } : {}),
    },
    sections: [], synced: true, updateMeta: vi.fn(), addSection: vi.fn(),
    updateSection: vi.fn(), addItem: vi.fn(), updateItem: vi.fn(), removeItem: vi.fn(),
    getSectionFragment: vi.fn(), ydoc: null, provider: null, exportJSON: vi.fn(),
    participants: [], awareness: null,
  }),
}));
vi.mock('../../../hooks/useSectionCursorGate', () => ({
  useSectionCursorGate: () => ({ provider: null, focusSection: vi.fn(), blurSection: vi.fn() }),
}));
vi.mock('../../../hooks/useDocumentComments', () => ({
  useDocumentComments: () => ({ comments: {}, addComment: vi.fn(), resolveThread: vi.fn(), unresolveThread: vi.fn() }),
}));
vi.mock('../../../hooks/useDocumentReviews', () => ({
  useDocumentReviews: () => ({ sectionReviews: {}, reviewSection: vi.fn() }),
}));
vi.mock('../../../hooks/useDocumentItems', () => ({
  useDocumentItems: () => ({ items: {}, addItem: vi.fn(async () => {}), updateItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}) }),
}));
vi.mock('../../../hooks/useVersionHistory', () => ({
  useVersionHistory: () => ({
    versions: [], fetchVersions: vi.fn(), clearPreview: vi.fn(), preview: null,
    saveVersion: vi.fn(), previewVersion: vi.fn(), restoreVersion: vi.fn(),
  }),
}));
vi.mock('../../../hooks/useMyMentionsAndTasks', () => ({ useMyMentionsAndTasks: () => [] }));
vi.mock('../../../hooks/useVideoSessions', () => ({
  useVideoSessions: () => ({ sessions: [], loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock('../../../hooks/useDocumentTypes', () => ({
  loadTypes: () => [], refreshTypesFromServer: vi.fn(async () => []),
}));
vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: 'token', identity: null }),
  // Mirror of the throwing read above. `usePeopleDirectory` moved to the
  // optional one so it can run in trees that degrade without an
  // IdentityProvider; a mock stubbing only `useIdentityContext` makes the
  // page fail to render with "No export is defined", which reads nothing
  // like the change that caused it.
  useOptionalIdentity: () => ({ idToken: 'token', identity: null, userId: 'dev-hank' }),
}));
vi.mock('../useDocumentActions', () => ({
  useDocumentActions: () => ({
    demoLoaded: false, handleLoadDemo: vi.fn(), handleClearDocument: vi.fn(), handleExport: vi.fn(),
  }),
}));
vi.mock('../../../lib/captureContext', () => ({ reportFocusedSection: vi.fn() }));
vi.mock('../../../editor/suggestions/SuggestionModeContext', () => ({
  SuggestionModeProvider: ({ children }: { children: React.ReactNode }) => children,
  useDocumentSuggestions: () => [],
  useSuggestionModeOptional: () => null,
}));
// The room's bubbles subscribe to the channel on their own; not what these
// tests are about, and they would need the gateway provider.
vi.mock('../DocumentRoomBubbles', () => ({ default: () => null }));
vi.mock('../VideoCallPanel', () => ({ default: () => null }));
vi.mock('../SectionList', () => ({ default: () => null }));
vi.mock('../ReviewMode', () => ({ default: () => null }));
vi.mock('../ReaderMode', () => ({ default: () => null }));
vi.mock('../VersionHistoryPanel', () => ({ default: () => null }));
vi.mock('../VideoHistoryPanel', () => ({ default: () => null }));
vi.mock('../MyMentionsPanel', () => ({ default: () => null }));
vi.mock('../AttachmentsPanel', () => ({ default: () => null }));
vi.mock('../SectionComments', () => ({ default: () => null }));
vi.mock('../TableOfContents', () => ({ default: () => null }));
vi.mock('../WorkItemsPanel', () => ({ default: () => null }));

import DocumentEditorPage from '../DocumentEditorPage';
import { roomFeedChannel } from '../../../hooks/useShareToRoom';

// ---------------------------------------------------------------------------

const activityPublish = vi.fn();
let sendMessage: ReturnType<typeof vi.fn>;
let handlers: Array<(m: GatewayMessage) => void>;

function renderPage() {
  return render(
    <DocumentEditorPage
      documentId="doc-1"
      ws={{ sendMessage, connectionState: 'connected' } as unknown as UseWebSocketReturn}
      userId="u-1"
      displayName="Ada"
      onMessage={(h) => {
        handlers.push(h);
        return () => {
          const i = handlers.indexOf(h);
          if (i >= 0) handlers.splice(i, 1);
        };
      }}
      activityPublish={activityPublish}
      activityEvents={[]}
    />,
  );
}

const frames = (action: string) =>
  sendMessage.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((f) => f.service === 'chat' && f.action === action);

/** The gateway's join ack. The send is held until this arrives. */
function joinAck(channel: string) {
  act(() => {
    for (const h of [...handlers]) {
      h({ type: 'chat', action: 'joined', channel } as unknown as GatewayMessage);
    }
  });
}

/** Approve the document through the header, which is the real user path. */
async function approve() {
  await act(async () => {
    fireEvent.click(screen.getByTestId('lifecycle-action-approve'));
  });
  await act(async () => {
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  roomLobby = 'room:design';
  sendMessage = vi.fn();
  handlers = [];
});
afterEach(() => cleanup());

describe('a document tells the room it belongs to', () => {
  it('posts a system notice into the room feed when the document is approved', async () => {
    renderPage();
    await approve();

    // The channel is the room the DOCUMENT remembers — there is no call and no
    // room session in this test, so a page that only knew its room from the
    // live session would have posted nowhere.
    const channel = roomFeedChannel('room:design');
    expect(frames('join').map((f) => f.channel)).toContain(channel);

    // Held until the ack: a send before it is one the gateway refuses.
    expect(frames('send')).toHaveLength(0);
    joinAck(channel);

    const posted = frames('send');
    expect(posted).toHaveLength(1);
    expect(posted[0].channel).toBe(channel);
    expect(posted[0].message).toContain('approved “Q3 Launch Plan”');
    expect(posted[0].message).toContain('/documents/doc-1');

    // A notice, not a chat message: ChatPanel reads this to refuse reply and
    // pin while still allowing reactions.
    expect((posted[0].metadata as Record<string, unknown>).system).toBe(true);
  });

  it('still puts the event on the activity bus', async () => {
    // The relay is additive. The sidebar feed must see exactly what it saw
    // before, whether or not the document has a room.
    renderPage();
    await approve();

    expect(activityPublish).toHaveBeenCalledWith(
      'doc.lifecycle',
      expect.objectContaining({ documentId: 'doc-1', action: 'approve', to: 'approved' }),
    );
  });

  it('says nothing, and complains about nothing, when the document has no room', async () => {
    // Opened from the documents list, never shared, never read inside a room.
    // That is a fact about the document, not an error state.
    roomLobby = undefined;
    renderPage();
    await approve();

    expect(frames('join')).toHaveLength(0);
    expect(frames('send')).toHaveLength(0);
    // ...and the page's own feed is untouched by the absence.
    expect(activityPublish).toHaveBeenCalledWith('doc.lifecycle', expect.anything());
  });
});
