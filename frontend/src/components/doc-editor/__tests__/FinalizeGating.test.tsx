// Pins what Finalize tells the author about review state.
//
// applyFinalize used to be three lines that never read sectionReviews, so a
// document where every section was rejected locked on one click and said only
// that it would become read-only. The rule here is warn-not-block: the dialog
// has to name what is outstanding and change its verb, and the author has to
// still be able to go through. A version that hard-blocks fails these too.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import type { ActiveSessionApi } from '../../../contexts/activeSession';
import type { DocumentMeta, Section, SectionReview } from '../../../types/document';
import type { UseWebSocketReturn } from '../../../hooks/useWebSocket';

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

// The two stubs the tests drive: the sections that exist and the verdicts on
// them. Everything else the editor touches is inert.
let docSections: Section[] = [];
let docReviews: Record<string, SectionReview[]> = {};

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
    } satisfies DocumentMeta,
    sections: docSections,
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
  useDocumentReviews: () => ({ sectionReviews: docReviews, reviewSection: vi.fn() }),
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

function section(id: string, title: string): Section {
  return { id, title, type: 'notes', content: '', items: [], order: 0 } as unknown as Section;
}

function review(status: SectionReview['status'], userId = 'u-2'): SectionReview {
  return { userId, displayName: 'Grace Hopper', status, timestamp: '2026-08-16T10:00:00.000Z' };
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
const dialog = () => screen.getByRole('dialog');
const confirmBtn = () => screen.getByTestId('confirm-dialog-confirm');

beforeEach(() => {
  vi.clearAllMocks();
  hookImpl = undefined;
  docSections = [section('s-1', 'Scope'), section('s-2', 'Timeline'), section('s-3', 'Budget')];
  docReviews = {};
});
afterEach(() => cleanup());

describe('finalizing over outstanding change requests', () => {
  beforeEach(() => {
    docReviews = {
      's-1': [review('changes_requested')],
      's-2': [review('approved')],
      's-3': [review('changes_requested')],
    };
  });

  it('names the count and the sections still asking for changes', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(dialog()).toHaveTextContent(/2 of 3 sections still have changes requested/i);
    expect(dialog()).toHaveTextContent(/Scope/);
    expect(dialog()).toHaveTextContent(/Budget/);
  });

  it('says what finalizing does to those requests', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(dialog()).toHaveTextContent(/requests do not go away/i);
  });

  it('keeps the read-only warning as well', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(dialog()).toHaveTextContent(/read-only for everyone in it, not just you/i);
    expect(dialog()).toHaveTextContent(/Unlock/);
  });

  it('puts the weight on the confirm button', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(confirmBtn()).toHaveTextContent(/^Finalize anyway$/);
  });

  it('does not block — the override still finalizes', () => {
    renderPage();
    fireEvent.click(finalizeBtn());
    expect(confirmBtn()).not.toBeDisabled();
    fireEvent.click(confirmBtn());

    expect(updateMeta).toHaveBeenCalledWith({ status: 'final' });
    expect(activityPublish).toHaveBeenCalledWith(
      'doc.finalize',
      expect.objectContaining({ overrodeReviews: true, changesRequestedCount: 2 }),
    );
  });
});

describe('finalizing with nothing approved', () => {
  it('says so even when no one rejected anything', () => {
    docReviews = { 's-1': [review('reviewed')] };
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(dialog()).toHaveTextContent(/No section has been approved yet — 0 of 3 are signed off/i);
    expect(confirmBtn()).toHaveTextContent(/^Finalize anyway$/);
  });

  it('says so when the document was never reviewed at all', () => {
    docReviews = {};
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(dialog()).toHaveTextContent(/No section has been approved yet/i);
  });
});

describe('finalizing a fully approved document', () => {
  beforeEach(() => {
    docReviews = {
      's-1': [review('approved')],
      's-2': [review('approved')],
      's-3': [review('approved')],
    };
  });

  it('shows the plain dialog with no review warning', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(dialog()).not.toHaveTextContent(/changes requested/i);
    expect(dialog()).not.toHaveTextContent(/No section has been approved/i);
    expect(dialog()).toHaveTextContent(/read-only for everyone in it, not just you/i);
  });

  it('keeps the plain verb on the confirm button', () => {
    renderPage();
    fireEvent.click(finalizeBtn());

    expect(confirmBtn()).toHaveTextContent(/^Finalize$/);
  });

  it('records no override', () => {
    renderPage();
    fireEvent.click(finalizeBtn());
    fireEvent.click(confirmBtn());

    expect(activityPublish).toHaveBeenCalledWith('doc.finalize', {
      documentId: 'doc-1',
      documentTitle: 'Q3 Launch Plan',
    });
  });
});
