// Pins that document status has LEFT the Y.Doc.
//
// WHAT THIS FILE USED TO ASSERT, AND WHY IT CHANGED
// -------------------------------------------------
// It used to pin the ask in front of the header's CRDT "Finalize": click the
// button, get a dialog, and on confirm `updateMeta({ status: 'final' })` plus
// a `doc.finalize` activity event. Every one of those assertions was correct
// about the code and wrong about the world. `updateMeta` writes over
// `crdt:update`, which has no authorization hook at all, so "finalized" was a
// value the client set on itself and any other connected client could set
// back. The confirm dialog guarded a lock that did not lock.
//
// `finalized` is now a real terminal state on the server, reached by an
// owner-only `finalize` transition out of `approved`. Status is read from the
// lifecycle API and written only by that transition. So the assertions here
// are inverted: what used to be the expected behaviour is now the regression.
//
// The confirmation did not disappear with the button — it moved to where the
// real transition is, and got stronger, because the real one cannot be undone.
// See DocumentHeaderFinalize.test.tsx for the ask, and platform-api's
// routes/__tests__/documentLifecycle.test.ts for the authorization that makes
// the button meaningful rather than decorative.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

import type { ActiveSessionApi } from '../../../contexts/activeSession';
import type { DocumentMeta } from '../../../types/document';
import type { UseWebSocketReturn } from '../../../hooks/useWebSocket';

// No session provider — mounting the real one drags in a hangout machine and
// an SFU, and finalizing depends on neither.
let hookImpl: (() => ActiveSessionApi) | undefined;
vi.mock('../../../providers/HangoutDomainProvider', () => ({
  get useActiveSession() {
    return hookImpl;
  },
  HangoutDomainProvider: ({ children }: { children: React.ReactNode }) => children,
  HangoutDomainOverlays: () => null,
  useHangoutDomain: () => null,
  useHangoutDomainOptional: () => null,
}));

const updateMeta = vi.fn();

let docMeta: DocumentMeta | null = null;

vi.mock('../../../hooks/useCollaborativeDoc', () => ({
  useCollaborativeDoc: () => ({
    meta: docMeta,
    sections: [],
    synced: true,
    updateMeta,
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

const activityPublish = vi.fn();

function meta(patch: Partial<DocumentMeta> = {}): DocumentMeta {
  return {
    id: 'doc-1',
    title: 'Q3 Launch Plan',
    sourceType: 'notes',
    sourceId: '',
    createdBy: 'u-1',
    createdAt: '',
    aiModel: '',
    status: 'draft',
    ...patch,
  };
}

function renderPage() {
  return render(
    <DocumentEditorPage
      documentId="doc-1"
      ws={{ sendMessage: vi.fn(), connectionState: 'connected' } as unknown as UseWebSocketReturn}
      userId="u-1"
      displayName="Ada"
      onMessage={() => () => {}}
      activityPublish={activityPublish}
      activityEvents={[]}
    />,
  );
}

/** Every call `updateMeta` received that tried to set a status. */
function statusWrites(): unknown[] {
  return updateMeta.mock.calls
    .map(([patch]) => patch as Record<string, unknown> | undefined)
    .filter((patch) => patch != null && 'status' in patch);
}

beforeEach(() => {
  vi.clearAllMocks();
  hookImpl = undefined;
  docMeta = meta();
});
afterEach(() => cleanup());

describe('the CRDT finalize path is gone, not hidden', () => {
  it('offers no Finalize control in the header', () => {
    renderPage();
    expect(screen.queryByRole('button', { name: 'Finalize' })).toBeNull();
  });

  it('offers no Unlock control either, on a document the Y.Doc calls final', () => {
    // The old header swapped Finalize for Unlock on `meta.status === 'final'`.
    // Neither exists now: `finalized` is terminal and has no unlock, and
    // reopening an `approved` document is the server's `reopen` action, which
    // arrives in availableActions like everything else.
    docMeta = meta({ status: 'final' });
    renderPage();
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Finalize' })).toBeNull();
  });

  it('renders no dialog on mount', () => {
    renderPage();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('status is never written into the Y.Doc', () => {
  // The load-bearing assertion of this whole change. `updateMeta` still
  // exists and is still used for the title — what must never happen again is
  // a `status` key going through it, because that write has no authorization.

  it('writes no status on render', () => {
    renderPage();
    expect(statusWrites()).toEqual([]);
  });

  it('writes no status for a document the Y.Doc already calls final', () => {
    docMeta = meta({ status: 'final' });
    renderPage();
    expect(statusWrites()).toEqual([]);
  });

  it('never writes the legacy value specifically', () => {
    renderPage();
    expect(updateMeta).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'final' }),
    );
    expect(updateMeta).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'draft' }),
    );
  });
});
