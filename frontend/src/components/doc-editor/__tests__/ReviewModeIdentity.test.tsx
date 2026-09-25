// Pins WHICH identity the page hands ReviewMode for "is this my review".
//
// Regression: `DocumentEditorPage` has two different notions of "who the
// viewer is" — the `userId` prop, which is the per-connection CRDT awareness
// id (`clientId` from `DocumentEditorRoute` in App.tsx, a fresh UUID every
// reload), and `identityUserId` from `useIdentityContext()`, the stable
// identity (the JWT `sub` / cognitoSub). `platform-api/src/routes/
// sectionReviews.ts` stamps every submitted review with `req.user!.sub` —
// the STABLE identity — so a review just posted by "me" comes back tagged
// with the stable id, never the connection id.
//
// `ReviewMode` decides whether a section shows "Approve / Request Changes"
// or the submitted verdict by finding `reviews.find(r => r.userId ===
// userId)`. Wiring the connection id into that `userId` prop means the
// lookup never matches ANY review this viewer ever submits: the POST lands
// (201), `sectionReviews` state updates, and the action bar just sits there
// showing the unreviewed buttons forever — the symptom reported live. This
// test pins that the page hands ReviewMode the STABLE identity, not the
// connection id, by making the two deliberately different and reading which
// one ReviewMode actually received.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

import type { UseWebSocketReturn } from '../../../hooks/useWebSocket';
import type { ActiveSessionApi } from '../../../contexts/activeSession';
import type { UseDocumentLifecycleReturn } from '../../../hooks/useDocumentLifecycle';
import type { Section, SectionReview } from '../../../types/document';

// ---------------------------------------------------------------------------
// The page's world. Same stub set the sibling page suites use — mounting the
// real providers drags in an SFU.
// ---------------------------------------------------------------------------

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

// `status: 'in_review'` is the only thing `modeForAccess` needs to route the
// page into review ('ack') mode, regardless of role — see documentAccess.ts.
vi.mock('../../../hooks/useDocumentLifecycle', () => ({
  useDocumentLifecycle: (): UseDocumentLifecycleReturn => ({
    lifecycle: null,
    status: 'in_review',
    availableActions: [],
    can: () => false,
    outstandingReviews: [],
    terminal: false,
    legacyClaim: null,
    loading: false,
    transitioning: false,
    error: null,
    clearError: vi.fn(),
    transition: vi.fn(async () => ({ ok: false as const, error: 'no' })),
    refresh: vi.fn(async () => {}),
  }),
}));

function section(id: string, title: string): Section {
  return {
    id,
    title,
    type: 'notes',
    collapsed: false,
    items: [],
  } as Section;
}

vi.mock('../../../hooks/useCollaborativeDoc', () => ({
  useCollaborativeDoc: () => ({
    meta: {
      id: 'doc-1', title: 'Q2 Sprint Planning', sourceType: 'notes', sourceId: '',
      createdBy: 'cognito-sub-1', createdAt: '', aiModel: '', status: 'in_review',
    },
    sections: [section('s-1', 'Scope')],
    synced: true,
    updateMeta: vi.fn(), addSection: vi.fn(), updateSection: vi.fn(),
    addItem: vi.fn(), updateItem: vi.fn(), removeItem: vi.fn(),
    getSectionFragment: vi.fn(() => null),
    // Never dereferenced: the template-population effect bails on
    // `!documentType`, `useIsCanvasDocument` and `useSectionCursorGate` are
    // mocked below, and `ReviewMode` (which would otherwise read it) is
    // mocked to a prop-capturing stub.
    ydoc: {} as unknown,
    provider: null,
    exportJSON: vi.fn(),
    participants: [],
    awareness: { updateCursorInfo: vi.fn() },
  }),
}));
vi.mock('../../../hooks/useSectionCursorGate', () => ({
  useSectionCursorGate: () => ({ provider: null, focusSection: vi.fn(), blurSection: vi.fn() }),
}));
vi.mock('../canvas/useIsCanvasDocument', () => ({
  useIsCanvasDocument: () => false,
}));
// Not what this test is about — but with one legacy section and an editor
// role, `legacyBodyOffer` offers the "convert to page" prompt above the
// review surface, and that prompt IS this component. Mounting the real one
// needs `useGateway()`'s provider tree; stubbed the same way sibling suites
// stub `DiagramDocumentPane`.
vi.mock('../canvas/CanvasDocumentPane', () => ({ default: () => null }));
vi.mock('../../../hooks/useDocumentComments', () => ({
  useDocumentComments: () => ({ comments: {}, addComment: vi.fn(), resolveThread: vi.fn(), unresolveThread: vi.fn() }),
}));

// The review the viewer just submitted, as the server hands it back —
// tagged with the STABLE identity, exactly like `sectionReviewRepo.
// submitReview` does via `req.user!.sub`.
const MY_REVIEW: SectionReview = {
  userId: 'cognito-sub-1',
  displayName: 'Connor',
  status: 'approved',
  timestamp: '2026-09-22T10:00:00.000Z',
};
vi.mock('../../../hooks/useDocumentReviews', () => ({
  useDocumentReviews: () => ({
    sectionReviews: { 's-1': [MY_REVIEW] },
    reviewSection: vi.fn(),
  }),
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
  loadTypes: () => [], refreshTypesFromServer: vi.fn(async () => []),
}));

// The two identities, deliberately different — this is the whole point of
// the test. `userId` (below, passed as a prop) is the per-connection id;
// `identityUserId` is what `useIdentityContext()` returns and what the
// server actually stamps reviews with.
const IDENTITY_USER_ID = 'cognito-sub-1';
const CONNECTION_ID = 'client-conn-99';

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    idToken: 'tok', userId: IDENTITY_USER_ID, displayName: 'Connor',
    userEmail: null, onSignOut: vi.fn(),
  }),
  useOptionalIdentity: () => ({
    idToken: 'tok', userId: IDENTITY_USER_ID, displayName: 'Connor',
  }),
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

// The stub that turns "did the page pass the right prop" into something a
// test can read: it renders the `userId` prop it received straight into the
// DOM instead of touching TiptapEditor/Y.js.
const reviewModeCalls: Array<{ userId: string }> = [];
vi.mock('../ReviewMode', () => ({
  default: (props: { userId: string }) => {
    reviewModeCalls.push(props);
    return <div data-testid="review-mode-stub" data-user-id={props.userId} />;
  },
}));

vi.mock('../SectionList', () => ({ default: () => null }));
vi.mock('../ReaderMode', () => ({ default: () => null }));
vi.mock('../VersionHistoryPanel', () => ({ default: () => null }));
vi.mock('../VideoHistoryPanel', () => ({ default: () => null }));
vi.mock('../MyMentionsPanel', () => ({ default: () => null }));
vi.mock('../AttachmentsPanel', () => ({ default: () => null }));
vi.mock('../SectionComments', () => ({ default: () => null }));
vi.mock('../TableOfContents', () => ({ default: () => null }));
vi.mock('../WorkItemsPanel', () => ({ default: () => null }));
vi.mock('../DocumentRoomBubbles', () => ({ default: () => null }));

import DocumentEditorPage from '../DocumentEditorPage';

function renderPage() {
  return render(
    <DocumentEditorPage
      documentId="doc-1"
      ws={{ sendMessage: vi.fn(), connectionState: 'connected' } as unknown as UseWebSocketReturn}
      // The per-connection id — what App.tsx's `DocumentEditorRoute` actually
      // passes as `userId` (see `clientId ?? 'anonymous'` at the
      // `/documents/:documentId` route). Distinct on purpose from the review's
      // `userId` above.
      userId={CONNECTION_ID}
      displayName="Connor"
      onMessage={() => () => {}}
      activityPublish={vi.fn()}
      activityEvents={[]}
    />,
  );
}

afterEach(() => {
  cleanup();
  reviewModeCalls.length = 0;
});

describe('review-mode identity wiring', () => {
  it('hands ReviewMode the stable identity, not the per-connection CRDT id', () => {
    renderPage();

    // ReviewMode renders twice on mount, on purpose: the sectioned-format
    // deprecation notice (2f581151) hands the page its Convert-to-page slot
    // through a callback ref into state (`setDeprecationSlotEl`), and that
    // state change re-renders the page once the slot exists. The count is not
    // the contract — every render must carry the stable identity.
    expect(reviewModeCalls.length).toBeGreaterThan(0);
    // This is the regression: it used to be `CONNECTION_ID` (the `userId`
    // prop), which never equals a review's `userId` because the server
    // stamps reviews with the stable identity instead.
    for (const call of reviewModeCalls) {
      expect(call.userId).toBe(IDENTITY_USER_ID);
      expect(call.userId).not.toBe(CONNECTION_ID);
    }
    expect(
      document.querySelector('[data-testid="review-mode-stub"]')?.getAttribute('data-user-id'),
    ).toBe(IDENTITY_USER_ID);
  });
});
