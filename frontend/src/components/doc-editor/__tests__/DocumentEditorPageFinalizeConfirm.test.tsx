// Pins the ask in front of Finalize.
//
// Finalize takes editing away from EVERY person in the document at once, so
// the thing worth guarding is that the confirm step still exists and still
// gates both effects — the status write and the activity event. A version of
// this page that finalizes on click would pass every other test in this
// directory. Everything the editor talks to is stubbed; the only behaviour
// under test is the header button → dialog → updateMeta path.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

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

// The doc's meta is what the dialog has to name, so it is the one stub the
// tests reach back into.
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

const finalizeBtn = () => screen.getByRole('button', { name: 'Finalize' });
const dialog = () => screen.queryByRole('dialog');
const confirmBtn = () => screen.getByTestId('confirm-dialog-confirm');
const cancelBtn = () => screen.getByTestId('confirm-dialog-cancel');

beforeEach(() => {
  vi.clearAllMocks();
  hookImpl = undefined;
  docMeta = meta();
});
afterEach(() => cleanup());

describe('finalizing a document', () => {
  it('asks nothing until Finalize is clicked', () => {
    renderPage();
    expect(dialog()).toBeNull();
    expect(updateMeta).not.toHaveBeenCalled();
  });

  it('names the document and says what everyone loses', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(dialog()).toHaveTextContent(/Q3 Launch Plan/);
    expect(dialog()).toHaveTextContent(/read-only for everyone in it, not just you/i);
    // The reversal exists and the dialog has to say so — it is the difference
    // between this and the two destructive asks.
    expect(dialog()).toHaveTextContent(/Unlock/);
  });

  it('labels the confirm control with the verb, never "OK"', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    // Two "Finalize" buttons now exist (header + dialog); assert on the one in
    // the dialog specifically.
    expect(confirmBtn()).toHaveTextContent(/^Finalize$/);
    expect(confirmBtn()).not.toHaveTextContent(/^OK$/i);
  });

  it('does not put focus on the confirm control', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(document.activeElement).not.toBe(confirmBtn());
    expect(document.activeElement).toBe(cancelBtn());
  });

  it('confirming does exactly what the old prompt did', () => {
    renderPage();
    fireEvent.click(finalizeBtn());
    fireEvent.click(confirmBtn());

    expect(updateMeta).toHaveBeenCalledTimes(1);
    expect(updateMeta).toHaveBeenCalledWith({ status: 'final' });
    expect(activityPublish).toHaveBeenCalledWith('doc.finalize', {
      documentId: 'doc-1',
      documentTitle: 'Q3 Launch Plan',
    });
    expect(dialog()).toBeNull();
  });

  it('cancelling leaves the document editable', () => {
    renderPage();
    fireEvent.click(finalizeBtn());
    fireEvent.click(cancelBtn());

    expect(updateMeta).not.toHaveBeenCalled();
    expect(activityPublish).not.toHaveBeenCalledWith('doc.finalize', expect.anything());
    expect(dialog()).toBeNull();
    // Still offered, not consumed.
    expect(finalizeBtn()).toBeInTheDocument();
  });

  it('falls back to a placeholder rather than naming nothing', () => {
    docMeta = meta({ title: '' });
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(dialog()).toHaveTextContent(/Untitled document/);
  });
});
