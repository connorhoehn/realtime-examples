// Pins the four states of the document page's call control.
//
// The bug this guards: the control used to be driven by `showVideoCall`, a
// LOCAL boolean, so a call running anywhere else in the app was invisible to
// it — it rendered "Call", inactive, on top of a live call, and clicking it
// mounted a second panel. If this file goes green with the intent switch
// collapsed back to a toggle, it is not testing anything: the load-bearing
// assertion is that a click during `connecting` never reaches the
// call-STARTING path.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import type {
  ActiveSession,
  ActiveSessionApi,
  ActiveSessionPhase,
  VideoDockTarget,
} from '../../../contexts/activeSession';
import { NO_ACTIVE_SESSION } from '../../../contexts/activeSession';

// --- The session, faked at the hook boundary --------------------------------
// Deliberately NOT the real provider: mounting it would drag in a hangout
// machine and an SFU, and none of that is what these four states depend on.

let hookImpl: (() => ActiveSessionApi) | undefined;

vi.mock('../../../providers/HangoutDomainProvider', () => ({
  // A getter, so a test can simulate the export not existing yet — which is
  // exactly the state of the provider while this lands.
  get useActiveSession() {
    return hookImpl;
  },
  HangoutDomainProvider: ({ children }: { children: React.ReactNode }) => children,
  HangoutDomainOverlays: () => null,
  useHangoutDomain: () => null,
  useHangoutDomainOptional: () => null,
}));

const dockTo = vi.fn();
const registerDockTarget = vi.fn((_t: VideoDockTarget) => () => {});
const onStartLocal = vi.fn();
const onCloseLocal = vi.fn();
const onJoinRoom = vi.fn();

function session(patch: Partial<ActiveSession> = {}): ActiveSession {
  return { ...NO_ACTIVE_SESSION, ...patch };
}

/** Points the mocked hook at a session + dock state. */
function withSession(s: ActiveSession, activeDockId: string | null = null) {
  hookImpl = () => ({ session: s, registerDockTarget, activeDockId, dockTo });
}

/** A live call in a room, at whichever lifecycle phase the test cares about. */
function callAt(phase: ActiveSessionPhase): ActiveSession {
  return session({
    phase,
    inCall: phase === 'active',
    lobbyName: 'lobby-42',
    roomSlug: 'design-review',
    roomName: 'Design Review',
    callId: 'call-42',
    participantCount: 2,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  hookImpl = undefined;
});
afterEach(() => cleanup());

// Imported after the mock is registered; the page module reads the provider
// namespace lazily at render time, so the getter above is what it sees.
import DocumentEditorPage, {
  useDocumentCallAffordance,
  DocumentCallAffordance,
  deriveCallAffordance,
} from '../DocumentEditorPage';

/**
 * A stand-in for the header's call button.
 *
 * The button moved INTO DocumentHeader (a lone row beneath the header left a
 * band of dead space and read as a stray control), while the dock stayed in
 * the page body. Both now read one `useDocumentCallAffordance`, so this
 * harness exercises exactly what the header renders from — the four states —
 * without dragging the whole header and its twenty other props in.
 */
function CallButtonHarness({
  showVideoCall,
  withJoin = true,
}: { showVideoCall: boolean; withJoin?: boolean }) {
  const { affordance, onClick } = useDocumentCallAffordance({
    showVideoCall,
    onStartLocal,
    onCloseLocal,
    ...(withJoin ? { onJoinRoom } : {}),
  });
  return (
    <button
      type="button"
      data-testid="doc-call-button"
      data-call-intent={affordance.intent}
      aria-pressed={affordance.active}
      onClick={onClick}
    >
      {affordance.label}
    </button>
  );
}

function renderAffordance(showVideoCall = false, withJoin = true) {
  return render(<CallButtonHarness showVideoCall={showVideoCall} withJoin={withJoin} />);
}

const button = () => screen.getByTestId('doc-call-button');
const DOCK_ID = 'doc-editor-gutter';

describe('document call affordance — the four states', () => {
  it('1. no room, no call → "Call", inactive, and clicking starts one', () => {
    withSession(session());
    renderAffordance();

    expect(button()).toHaveTextContent('Call');
    expect(button()).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(button());
    expect(onStartLocal).toHaveBeenCalledTimes(1);
    expect(dockTo).not.toHaveBeenCalled();
  });

  it('2. in a room but not on its call → "Join <roomName>", offered not inactive', () => {
    withSession(session({ inRoomNotOnCall: true, roomSlug: 'design-review', roomName: 'Design Review' }));
    renderAffordance();

    expect(button()).toHaveTextContent('Join Design Review');
    // Not "active" — nothing is running — but it must not read as dead either.
    expect(button()).toHaveAttribute('aria-pressed', 'false');
    expect(button()).toHaveAttribute('data-call-intent', 'join-room');

    // JOINS the room's call. It used to fall through to onStartLocal, which
    // started a SECOND call beside the one the button had just offered to
    // join — the document's call forked away from its conversation.
    fireEvent.click(button());
    expect(onJoinRoom).toHaveBeenCalledWith('design-review');
    expect(onStartLocal).not.toHaveBeenCalled();
  });

  it('2b. no hangout provider → the old fall-through, not a crash', () => {
    // A read-only embed or a component test renders the page with no provider.
    // Degrading to "start something" is worse than joining but far better than
    // a dead button, and much better than throwing.
    withSession(session({ inRoomNotOnCall: true, roomSlug: 'design-review', roomName: 'Design Review' }));
    renderAffordance(false, false);

    fireEvent.click(button());
    expect(onStartLocal).toHaveBeenCalledTimes(1);
    expect(onJoinRoom).not.toHaveBeenCalled();
  });

  it('3. on a call elsewhere → "In call", ACTIVE, and clicking brings it here', () => {
    withSession(callAt('active'), null);
    renderAffordance();

    expect(button()).toHaveTextContent('In call');
    expect(button()).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(button());
    expect(dockTo).toHaveBeenCalledWith(DOCK_ID);
    // The whole point: no second call.
    expect(onStartLocal).not.toHaveBeenCalled();
  });

  it('4. on a call docked here → active, and clicking pops it back out', () => {
    withSession(callAt('active'), DOCK_ID);
    renderAffordance();

    expect(button()).toHaveTextContent('In call');
    expect(button()).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(button());
    expect(dockTo).toHaveBeenCalledWith(null);
    expect(onStartLocal).not.toHaveBeenCalled();
  });
});

describe('the second-call bug', () => {
  it('clicking while phase === "connecting" does NOT start a call', () => {
    withSession(callAt('connecting'));
    renderAffordance();

    // Not yet "In call" — claiming so during negotiation is the lie that gets
    // the call dropped by a second click.
    expect(button()).toHaveTextContent('Connecting');
    expect(button()).toHaveAttribute('data-call-intent', 'bring-here');

    fireEvent.click(button());
    expect(onStartLocal).not.toHaveBeenCalled();
    expect(dockTo).toHaveBeenCalledWith(DOCK_ID);
  });

  it.each<ActiveSessionPhase>(['creating', 'joining', 'connecting', 'active'])(
    'phase %s never derives the call-starting intent',
    (phase) => {
      const a = deriveCallAffordance(callAt(phase), { dockedHere: false, showVideoCall: false });
      expect(a.intent).not.toBe('start');
      expect(a.active).toBe(true);
    },
  );

  it('a stale local panel flag cannot override a live session', () => {
    // showVideoCall true + a call in flight elsewhere: the session wins.
    const a = deriveCallAffordance(callAt('active'), { dockedHere: false, showVideoCall: true });
    expect(a.intent).toBe('bring-here');
  });

  it('registers this page as a dock target so "bring it here" has a home', () => {
    withSession(callAt('active'));
    // The DOCK, not the harness: registration belongs to the component that
    // owns the gutter host, which is the half that stayed in the page body
    // when the button moved into the header.
    render(<DocumentCallAffordance />);
    expect(registerDockTarget).toHaveBeenCalledWith(
      expect.objectContaining({ id: DOCK_ID, element: expect.anything() }),
    );
  });
});

describe('no session at all', () => {
  it('renders the standalone toggle when the hook does not exist yet', () => {
    hookImpl = undefined; // provider has not shipped useActiveSession
    renderAffordance(false);
    expect(button()).toHaveTextContent('Call');

    cleanup();
    renderAffordance(true); // local panel already open — today's behaviour
    // "Video", not "In call". An open panel is one that OFFERS to start a
    // call; on the live page it still reads "Start a video call" while the
    // button claimed a call existed. Only a real in-flight session may say
    // "In call" — this test previously encoded that lie.
    expect(button()).toHaveTextContent('Video');
    expect(button()).not.toHaveTextContent('In call');
    fireEvent.click(button());
    expect(onCloseLocal).toHaveBeenCalledTimes(1);
  });

  it('survives a hook that throws because no provider is mounted', () => {
    hookImpl = () => {
      throw new Error('useActiveSession must be used within HangoutDomainProvider');
    };
    renderAffordance();
    expect(button()).toHaveTextContent('Call');
  });
});

// --- The page itself, with no session context anywhere above it -------------
// Everything the editor talks to is stubbed; the only thing under test is that
// the page still mounts and shows exactly one, correctly-labelled call button.

vi.mock('../../../hooks/useCollaborativeDoc', () => ({
  useCollaborativeDoc: () => ({
    meta: null,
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
    comments: {},
    addComment: vi.fn(),
    resolveThread: vi.fn(),
    unresolveThread: vi.fn(),
  }),
}));
vi.mock('../../../hooks/useDocumentReviews', () => ({
  useDocumentReviews: () => ({ sectionReviews: {}, reviewSection: vi.fn() }),
}));
vi.mock('../../../hooks/useDocumentItems', () => ({
  useDocumentItems: () => ({
    items: {},
    addItem: vi.fn(async () => {}),
    updateItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  }),
}));
vi.mock('../../../hooks/useVersionHistory', () => ({
  useVersionHistory: () => ({
    versions: [],
    fetchVersions: vi.fn(),
    clearPreview: vi.fn(),
    preview: null,
    saveVersion: vi.fn(),
    previewVersion: vi.fn(),
    restoreVersion: vi.fn(),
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
    demoLoaded: false,
    handleLoadDemo: vi.fn(),
    handleClearDocument: vi.fn(),
    handleExport: vi.fn(),
  }),
}));
vi.mock('../../../lib/captureContext', () => ({ reportFocusedSection: vi.fn() }));
vi.mock('../../../editor/suggestions/SuggestionModeContext', () => ({
  SuggestionModeProvider: ({ children }: { children: React.ReactNode }) => children,
  useDocumentSuggestions: () => [],
  useSuggestionModeOptional: () => null,
}));
vi.mock('../VideoCallPanel', () => ({ default: () => <div data-testid="video-call-panel" /> }));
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

describe('DocumentEditorPage without any session context', () => {
  it('renders, and offers no call control outside a room', () => {
    hookImpl = undefined;
    render(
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

    expect(screen.getByTestId('document-editor-page')).toBeInTheDocument();
    // No call control at all: starting a call is the app header's job, and a
    // page outside any room has no room call to join. The header offers one
    // only when the document's room has a call going ("Join …") or the reader
    // is on one ("In call").
    expect(screen.queryByTestId('doc-call-button')).toBeNull();
  });
});
