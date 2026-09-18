// The room named itself three times on one screen.
//
// With the document's side column open ON the conversation, the room appeared
// as the column's tab, as the panel's own header, AND as a button in the
// document header — and that third one pointed at something already filling a
// third of the window. Pressing it CLOSED the column, which is not what a
// button labelled with a room name reads as.
//
// Pinned here: the header withholds the toggle exactly while the column is
// showing the conversation, and offers it again the moment it is not. The
// NAME stays either way — the pill's other half is "Share to #room" and needs
// its subject.
//
// Reported from another session, with the constraint that it be fixed by
// composition in this repo rather than by editing ui-components.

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
  { slug: 'embedded-chat-audit', name: 'Embedded chat audit' },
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
      roomLobby: 'room:embedded-chat-audit',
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
vi.mock('../MyMentionsPanel', () => ({ default: () => null }));
vi.mock('../AttachmentsPanel', () => ({ default: () => null }));
vi.mock('../SectionComments', () => ({ default: () => null }));
vi.mock('../TableOfContents', () => ({ default: () => null }));
vi.mock('../WorkItemsPanel', () => ({ default: () => null }));

import DocumentEditorPage from '../DocumentEditorPage';
import { DocumentAsideContext, type DocumentAsideApi } from '../explorer/documentAside';

/** The side column, in whichever state the test is about. */
function aside(patch: Partial<DocumentAsideApi> = {}): DocumentAsideApi {
  return {
    host: null,
    hosts: {},
    collapsed: false,
    activeId: 'conversation',
    close: vi.fn(),
    registerPanel: () => () => {},
    open: vi.fn(),
    ...patch,
  } as DocumentAsideApi;
}

function renderPage(api: DocumentAsideApi | null) {
  return render(
    <DocumentAsideContext.Provider value={api}>
      <DocumentEditorPage
        documentId="doc-1"
        ws={{ sendMessage: vi.fn(), connectionState: 'connected' } as unknown as UseWebSocketReturn}
        userId="u-1"
        displayName="Ada"
        onMessage={() => () => {}}
        activityPublish={vi.fn()}
        activityEvents={[]}
      />
    </DocumentAsideContext.Provider>,
  );
}

afterEach(cleanup);

describe('the header does not repeat a conversation that is already open', () => {
  it('withholds the toggle while the column is showing the conversation', () => {
    renderPage(aside({ collapsed: false, activeId: 'conversation' }));
    expect(screen.queryByTestId('document-chat-toggle')).toBeNull();
  });

  it('takes away the toggle, not the pill around it', () => {
    // The pill also carries "Share to #room" and the call control, and those
    // are not duplicated by an open conversation. It survives with its name.
    //
    // Note what this does NOT claim: the pill renders at all only while it
    // has something in it. On a document whose only room action was the chat
    // toggle the whole pill goes, which is the right outcome and is what
    // happens in the running app — the room is still named by the column's
    // tab and by the panel's own header.
    renderPage(aside({ collapsed: false, activeId: 'conversation' }));
    expect(screen.getByTestId('document-room-pill')).toHaveAttribute('data-room', 'Embedded chat audit');
    expect(screen.queryByTestId('document-chat-toggle')).toBeNull();
  });

  it('offers the toggle again once the column is collapsed', () => {
    // Collapsed, the conversation is NOT on screen and the header button is
    // how you get it back.
    renderPage(aside({ collapsed: true, activeId: 'conversation' }));
    expect(screen.getByTestId('document-chat-toggle')).toBeInTheDocument();
  });

  it('offers the toggle while the column is showing something else', () => {
    // Suggestions or Activity on screen is not the conversation on screen.
    renderPage(aside({ collapsed: false, activeId: 'suggestions' }));
    expect(screen.getByTestId('document-chat-toggle')).toBeInTheDocument();
  });

  it('offers the toggle when there is no column at all', () => {
    // Outside the explorer the conversation floats and the header button is
    // the only way to it — withholding it there would strand the reader.
    renderPage(null);
    expect(screen.getByTestId('document-chat-toggle')).toBeInTheDocument();
  });
});
