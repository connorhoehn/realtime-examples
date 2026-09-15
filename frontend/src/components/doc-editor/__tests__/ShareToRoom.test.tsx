// Pins the WIRING of "share this page into the room feed".
//
// useShareToRoom was built, tested and then never rendered — so what these
// tests guard is not the hook's behaviour (its own suite does that) but the
// four things a UI can still get wrong on top of a correct hook: showing the
// action where there is no room, posting a link nobody else can open, posting
// twice, and swallowing the failure the hook went to the trouble of detecting.
//
// The hook is mocked, but mocked as a REAL hook (it holds state and re-renders)
// because "the error appears after the await" is exactly the path under test.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import DocumentEditorPage from '../DocumentEditorPage';

// ---------------------------------------------------------------------------
// The share hook — controllable, and able to re-render its consumer the way
// the real one does when it sets `error` or `sharing`.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => {
  const state = {
    canShare: true,
    roomName: 'design',
    sharing: false,
    error: null as string | null,
  };
  return {
    state,
    share: vi.fn(async (_doc: unknown) => true),
    clearError: vi.fn(() => { state.error = null; }),
    /** Set by the mocked hook on every render; re-renders the page. */
    notify: () => {},
  };
});

vi.mock('../../../hooks/useShareToRoom', async () => {
  const React = await import('react');
  return {
    useShareToRoom: () => {
      const [, bump] = React.useState(0);
      h.notify = () => bump((n) => n + 1);
      return {
        canShare: h.state.canShare,
        roomName: h.state.roomName,
        sharing: h.state.sharing,
        error: h.state.error,
        share: h.share,
        clearError: h.clearError,
      };
    },
  };
});

// ---------------------------------------------------------------------------
// Everything else the page talks to. Same stub set the call-state test uses —
// none of it is under test here.
// ---------------------------------------------------------------------------

vi.mock('../../../providers/HangoutDomainProvider', () => ({
  useActiveSession: () => ({
    session: {
      inCall: false, phase: 'idle', lobbyName: null, roomSlug: null,
      roomName: null, callId: null, participantCount: 0, inRoomNotOnCall: false,
    },
    registerDockTarget: () => () => {},
    activeDockId: null,
    dockTo: () => {},
  }),
  HangoutDomainProvider: ({ children }: { children: React.ReactNode }) => children,
  // The page asks for this to join a room's EXISTING call rather than start a
  // second one. Null is the honest answer here: this suite mounts the page
  // with no hangout provider.
  useHangoutDomainOptional: () => null,
}));

vi.mock('../../../hooks/useCollaborativeDoc', () => ({
  useCollaborativeDoc: () => ({
    meta: {
      id: 'doc-1',
      title: 'Q3 Launch Plan',
      sourceType: 'notes',
      sourceId: '',
      createdBy: 'u-1',
      createdAt: '',
      aiModel: '',
      status: 'draft',
    },
    sections: [],
    synced: true,
    updateMeta: vi.fn(),
    addSection: vi.fn(),
    updateSection: vi.fn(),
    addItem: vi.fn(),
    updateItem: vi.fn(),
    removeItem: vi.fn(),
    getSectionFragment: vi.fn(),
    ydoc: null,
    provider: null,
    exportJSON: vi.fn(),
    participants: [],
    awareness: null,
  }),
}));
vi.mock('../../../hooks/useSectionCursorGate', () => ({
  useSectionCursorGate: () => ({ provider: null, focusSection: vi.fn(), blurSection: vi.fn() }),
}));
vi.mock('../../../hooks/useDocumentComments', () => ({
  useDocumentComments: () => ({
    comments: {}, addComment: vi.fn(), resolveThread: vi.fn(), unresolveThread: vi.fn(),
  }),
}));
vi.mock('../../../hooks/useDocumentReviews', () => ({
  useDocumentReviews: () => ({ sectionReviews: {}, reviewSection: vi.fn() }),
}));
vi.mock('../../../hooks/useDocumentItems', () => ({
  useDocumentItems: () => ({
    items: {}, addItem: vi.fn(async () => {}), updateItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}),
  }),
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
  loadTypes: () => [],
  refreshTypesFromServer: vi.fn(async () => []),
}));
vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: null, identity: null }),
  // Mirror of the throwing read above. `usePeopleDirectory` moved to the
  // optional one so it can run in trees that degrade without an
  // IdentityProvider; a mock stubbing only `useIdentityContext` makes the
  // page fail to render with "No export is defined", which reads nothing
  // like the change that caused it.
  useOptionalIdentity: () => ({ idToken: null, identity: null, userId: 'dev-hank' }),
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

// ---------------------------------------------------------------------------

function renderPage() {
  return render(
    <DocumentEditorPage
      documentId="doc-1"
      ws={{
        sendMessage: vi.fn(),
        connectionState: 'connected',
      } as unknown as import('../../../hooks/useWebSocket').UseWebSocketReturn}
      userId="u-1"
      displayName="Ada"
      onMessage={() => () => {}}
      activityPublish={vi.fn()}
      activityEvents={[]}
    />,
  );
}

const shareBtn = () => screen.queryByTestId('share-to-room-btn');
const status = () => screen.queryByTestId('share-to-room-status');

beforeEach(() => {
  vi.clearAllMocks();
  h.state.canShare = true;
  h.state.roomName = 'design';
  h.state.sharing = false;
  h.state.error = null;
  h.share.mockImplementation(async () => true);
});
afterEach(() => cleanup());

describe('sharing a document into the room feed', () => {
  it('renders no share action at all when there is no room', () => {
    h.state.canShare = false;
    h.state.roomName = null;
    renderPage();

    // Absent, not disabled: an inert control on a page with no room reads as
    // broken chrome rather than as "not applicable here".
    expect(shareBtn()).toBeNull();
    // Specifically the ROOM share. The header also carries a plain "Share"
    // for document ACCESS, which is a different action with a different
    // audience and is not conditional on being in a room — a name-based query
    // cannot tell the two apart.
    expect(screen.queryByRole('button', { name: /share to #/i })).toBeNull();
  });

  it('names the destination room in the label', () => {
    renderPage();

    // "Share" alone never says where the page is about to go.
    // The share is a glyph on the room pill now; the destination is its accessible name.
    expect(shareBtn()).toHaveAttribute('aria-label', 'Share to #design');
  });

  it('hands the hook the document title and a link that works off this origin', async () => {
    renderPage();
    await act(async () => { fireEvent.click(shareBtn()!); });

    expect(h.share).toHaveBeenCalledTimes(1);
    const doc = h.share.mock.calls[0][0] as { id: string; title: string; url: string };
    expect(doc.id).toBe('doc-1');
    expect(doc.title).toBe('Q3 Launch Plan');
    // Absolute, because the recipient opens it from a thread, a notification
    // or another machine where a bare path resolves to nothing.
    expect(doc.url).toMatch(/^https?:\/\//);
    expect(doc.url).toBe(`${window.location.origin}/documents/doc-1`);
  });

  it('says so when the room has the card', async () => {
    renderPage();
    await act(async () => { fireEvent.click(shareBtn()!); });

    expect(status()).toHaveTextContent('Shared to #design');
    expect(status()).toHaveAttribute('data-tone', 'success');
  });

  it('surfaces the failure the hook detected instead of going quiet', async () => {
    h.share.mockImplementation(async () => {
      // What the real hook does when the echo never arrives.
      h.state.error = 'The room never confirmed the share. Try again.';
      h.notify();
      return false;
    });
    renderPage();
    await act(async () => { fireEvent.click(shareBtn()!); });

    expect(status()).toHaveTextContent('The room never confirmed the share.');
    expect(status()).toHaveAttribute('data-tone', 'error');
    expect(status()).not.toHaveTextContent(/Shared to/);
  });

  it('does not post a second time while the first share is still in flight', () => {
    h.share.mockImplementation(() => new Promise(() => {
      // Never settles: the share is in flight, which is the state the second
      // click has to bounce off.
      h.state.sharing = true;
      h.notify();
    }));
    renderPage();

    fireEvent.click(shareBtn()!);
    expect(shareBtn()).toHaveAttribute('aria-label', 'Sharing…');
    fireEvent.click(shareBtn()!);

    expect(h.share).toHaveBeenCalledTimes(1);
  });
});
