// Pins WHICH room the docked chat panel says it is showing.
//
// The channel and the heading were derived from different places. The channel
// came from `effectiveRoomLobby`, which prefers the room the document
// REMEMBERS; the heading came from the live call session, which knows only the
// room you are calling from. They agree most of the time — which is why this
// survived — and when they disagree the panel names one room over another
// room's thread, in both the heading and the header's "Chat · #room" button,
// which reads the same value.
//
// The pure derivation is covered in documentRoomMemory.test.tsx. What is
// guarded HERE is that the page passes the panel a label derived from the same
// lobby it passed the channel — a correct function called with the wrong
// argument is the failure this file exists for.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import type { UseWebSocketReturn } from '../../../hooks/useWebSocket';
import type { ActiveSessionApi } from '../../../contexts/activeSession';
import type { UseDocumentLifecycleReturn } from '../../../hooks/useDocumentLifecycle';

// ---------------------------------------------------------------------------
// The page's world. Same stub set the sibling page suites use — mounting the
// real providers drags in an SFU.
// ---------------------------------------------------------------------------

/** A call in progress in #standup, while the document remembers #design. */
const CALLING_FROM_STANDUP: ActiveSessionApi = {
  session: {
    inCall: true, phase: 'active', lobbyName: 'room:standup', roomSlug: 'standup',
    roomName: 'Standup', callId: 'call-1', participantCount: 2, inRoomNotOnCall: false,
  },
  registerDockTarget: () => () => {},
  activeDockId: null,
  dockTo: () => {},
} as unknown as ActiveSessionApi;

/**
 * The live rooms list. #design was RENAMED after the document learned it:
 * `UpdateRoomInput` carries no `slug`, so the rename never moved the channel —
 * only the name — and this list is the only thing that hears about it.
 */
const ROOMS = [
  { slug: 'design', name: 'Design Guild' },
  { slug: 'standup', name: 'Standup' },
];

vi.mock('../../../providers/HangoutDomainProvider', () => ({
  useActiveSession: () => CALLING_FROM_STANDUP,
  HangoutDomainProvider: ({ children }: { children: React.ReactNode }) => children,
  HangoutDomainOverlays: () => null,
  useHangoutDomain: () => null,
  useHangoutDomainOptional: () => ({
    hangoutRooms: { rooms: ROOMS },
    joinRoomBySlug: vi.fn(),
  }),
}));

// The chat adapter, recorded rather than exercised: its own suite covers the
// wire protocol. Here we only need the panel to render, and to see what the
// page handed it.
const chat = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  send: vi.fn(),
  loadHistory: vi.fn(),
}));
vi.mock('../../../hooks/useChat', () => ({
  useChat: (opts: Record<string, unknown>) => {
    chat.calls.push(opts);
    return { messages: [], send: chat.send, loadHistory: chat.loadHistory };
  },
}));
vi.mock('../../../hooks/useAuthedAttachmentSrc', () => ({
  useAuthedAttachmentSrc: () => () => null,
}));

// The composer inside the panel (RichChatSurface) wants the signed-in identity,
// the people directory for @mentions and the upload transport. None of them
// are what these tests are about.
vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'u-ada', displayName: 'Ada', userEmail: null, idToken: 'tok', onSignOut: vi.fn(),
  }),
}));
vi.mock('../../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [],
}));
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFileUpload: () => ({
    upload: vi.fn(), transfers: [], cancelTransfer: vi.fn(), removeCompleted: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useDocumentLifecycle', () => ({
  useDocumentLifecycle: (): UseDocumentLifecycleReturn => ({
    lifecycle: null, status: 'draft', availableActions: [], can: () => false,
    outstandingReviews: [], terminal: false, legacyClaim: null, loading: false,
    transitioning: false, error: null, clearError: vi.fn(),
    transition: vi.fn(async () => ({ ok: false as const, error: 'no' })),
    refresh: vi.fn(async () => {}),
  }),
}));

// The document's SHAPE, settable per test. A diagram is `docShape: 'diagram'`
// AND reads as a canvas (schemaVersion 2), which is the pair that lost the
// chat panel — see the last describe.
const shape = vi.hoisted(() => ({ docShape: undefined as string | undefined, isCanvas: false }));
vi.mock('../canvas/useIsCanvasDocument', () => ({
  useIsCanvasDocument: () => shape.isCanvas,
}));
// Rendered only with a ydoc, which these tests never have; mocked so the
// import does not drag Excalidraw into a suite about a chat heading.
vi.mock('../canvas/DiagramDocumentPane', () => ({ default: () => null }));

vi.mock('../../../hooks/useCollaborativeDoc', () => ({
  useCollaborativeDoc: () => ({
    meta: {
      id: 'doc-1', title: 'Q3 Launch Plan', sourceType: 'notes', sourceId: '',
      createdBy: 'u-1', createdAt: '', aiModel: '', status: 'draft',
      // What the document REMEMBERS. Not the room the call is in.
      roomLobby: 'room:design',
      ...(shape.docShape ? { docShape: shape.docShape } : {}),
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

/**
 * The viewer's token, carrying the `picture` claim App.tsx reads for the rest
 * of the app. The page is handed no avatar prop by either of its call sites,
 * so this is where its own one comes from.
 */
const AVATAR = 'https://cdn.example/ada.png';
const ID_TOKEN = `h.${btoa(JSON.stringify({ picture: AVATAR }))}.s`;

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: ID_TOKEN, identity: null }),
  // Mirror of the throwing read above. `usePeopleDirectory` moved to the
  // optional one so it can run in trees that degrade without an
  // IdentityProvider; a mock stubbing only `useIdentityContext` makes the
  // page fail to render with "No export is defined", which reads nothing
  // like the change that caused it.
  useOptionalIdentity: () => ({ idToken: ID_TOKEN, identity: null, userId: 'dev-hank' }),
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
vi.mock('../MyMentionsPanel', () => ({ default: () => <div data-testid="my-items-panel" /> }));
vi.mock('../AttachmentsPanel', () => ({ default: () => null }));
vi.mock('../SectionComments', () => ({ default: () => null }));
vi.mock('../TableOfContents', () => ({ default: () => null }));
vi.mock('../WorkItemsPanel', () => ({ default: () => null }));

import DocumentEditorPage from '../DocumentEditorPage';
import { roomFeedChannel } from '../../../hooks/useShareToRoom';

// ---------------------------------------------------------------------------

function renderPage() {
  return render(
    <DocumentEditorPage
      documentId="doc-1"
      ws={{ sendMessage: vi.fn(), connectionState: 'connected' } as unknown as UseWebSocketReturn}
      userId="u-1"
      displayName="Ada"
      onMessage={() => () => {}}
      activityPublish={vi.fn()}
      activityEvents={[]}
    />,
  );
}

beforeEach(() => { chat.calls.length = 0; });
afterEach(() => {
  cleanup();
  shape.docShape = undefined;
  shape.isCanvas = false;
});

describe('the chat panel names the room its thread belongs to', () => {
  it('names the remembered room, not the room the call is in', () => {
    renderPage();

    // The button says where it goes, before anything is opened. This read
    // "Chat · #Standup" while pointing at #design's thread.
    expect(screen.getByTestId('document-chat-toggle').textContent)
      .toContain('#Design Guild');

    fireEvent.click(screen.getByTestId('document-chat-toggle'));

    // The heading over the thread agrees with the channel under it.
    // The heading over the thread — the room pill in the header names it too.
    expect(screen.getByTestId('document-chat-header').textContent).toContain('#Design Guild');
    expect(chat.calls[0].currentChannel).toBe(roomFeedChannel('room:design'));
  });

  it('names it from the live rooms list, so a rename is not stuck on the slug', () => {
    // #design is called "Design Guild" now. The lobby — and therefore the
    // channel — is unchanged, because a rename cannot move it.
    renderPage();
    fireEvent.click(screen.getByTestId('document-chat-toggle'));

    expect(screen.queryByText('#design')).toBeNull();
    // The heading over the thread — the room pill in the header names it too.
    expect(screen.getByTestId('document-chat-header').textContent).toContain('#Design Guild');
  });

  it('says out loud that the thread is not the room you came from', () => {
    // The preference is correct — the document belongs to #design and opening
    // it from a #standup call must not move it — and it was invisible. A
    // reader on a #standup call saw #design's thread with nothing to say why
    // their own conversation had apparently vanished, and typed into a room
    // they had not chosen.
    renderPage();
    fireEvent.click(screen.getByTestId('document-chat-toggle'));

    const notice = screen.getByTestId('document-chat-home-room');
    expect(notice.textContent).toContain('#Design Guild');
    expect(notice.textContent).toContain('#Standup');
  });

  it('sends the viewer’s avatar with what they type from a document', () => {
    // Without this the same person had a picture in Messages and initials in a
    // document — one person appearing as two in the same thread.
    renderPage();
    fireEvent.click(screen.getByTestId('document-chat-toggle'));

    expect(chat.calls[0].avatarUrl).toBe(AVATAR);
  });
});

describe('a diagram has the conversation too', () => {
  it('opens the floating panel on a diagram, which has no margin to dock into', () => {
    // A diagram is schemaVersion 2, so it reads as a canvas — and the canvas
    // page docks the chat into its margin column. A diagram has no such
    // column, and the floating form was gated on `!isCanvas`, so a diagram
    // had NEITHER: the header's "Chat · #room" flipped state and rendered
    // nothing. Seen live: the document shared into a room call was a
    // diagram, and its chat button did nothing at all.
    shape.docShape = 'diagram';
    shape.isCanvas = true;
    renderPage();

    expect(screen.queryByTestId('document-chat-header')).toBeNull();
    fireEvent.click(screen.getByTestId('document-chat-toggle'));

    expect(screen.getByTestId('document-chat-header')).toBeTruthy();
    expect(chat.calls[0].currentChannel).toBe(roomFeedChannel('room:design'));
  });
});


describe('personal items match the document surface', () => {
  it('omits My Items and its shortcut on a whiteboard', () => {
    shape.docShape = 'diagram';
    shape.isCanvas = true;
    renderPage();
    expect(screen.queryByRole('button', { name: /My Items/ })).toBeNull();
    fireEvent.keyDown(window, { key: 'm', ctrlKey: true });
    expect(screen.queryByTestId('my-items-panel')).toBeNull();
    fireEvent.keyDown(window, { key: 'm', metaKey: true });
    expect(screen.queryByTestId('my-items-panel')).toBeNull();
  });

  it('keeps My Items available for a text document', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /My Items/ }));
    expect(screen.getByTestId('my-items-panel')).toBeTruthy();
  });
});
