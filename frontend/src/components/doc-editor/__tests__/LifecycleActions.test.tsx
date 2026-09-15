// Pins the header to the SERVER's idea of what this caller may do.
//
// The bug being guarded is not cosmetic. The old Finalize/Unlock pair wrote
// `status` into the Y.Doc over `crdt:update`, a path with no authorization, so
// "finalized" was a boolean the client set on itself and any connected client
// could flip back. The replacement only means anything if the buttons come from
// `availableActions` and from nothing else — a header that renders the full
// action vocabulary and lets the server refuse afterwards would look identical
// on screen and be exactly as untrue.
//
// The other load-bearing assertion is the negative one at the bottom: a 403
// `owner_not_established` must not cause an ownership claim. Auto-claiming
// rebuilds trust-on-first-use in two requests instead of one.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import type { DocumentMeta } from '../../../types/document';
import type { UseWebSocketReturn } from '../../../hooks/useWebSocket';
import type { ActiveSessionApi } from '../../../contexts/activeSession';
import type {
  LifecycleAction,
  LifecycleFailure,
  UseDocumentLifecycleReturn,
} from '../../../hooks/useDocumentLifecycle';

// ---------------------------------------------------------------------------
// The hook under substitution, plus the editor page's world.
//
// The lifecycle hook is mocked because what is under test is what the header
// DOES with the server's answer, not the fetching of it — and because a real
// hook here would turn "the page renders when the API is unreachable" into a
// test of jsdom's fetch. Everything else is stubbed for the same reason the
// sibling page tests stub it: mounting the real providers drags in an SFU.
// ---------------------------------------------------------------------------

const transition = vi.fn(async () => ({ ok: true as const, from: 'draft' as const, to: 'in_review' as const, action: 'submit_for_review' as const }));

let lifecycleState: Partial<UseDocumentLifecycleReturn> = {};

vi.mock('../../../hooks/useDocumentLifecycle', () => ({
  useDocumentLifecycle: (): UseDocumentLifecycleReturn => ({
    lifecycle: null,
    status: 'draft',
    availableActions: [],
    can: () => false,
    outstandingReviews: [],
    loading: false,
    transitioning: false,
    error: null,
    clearError: vi.fn(),
    transition,
    refresh: vi.fn(async () => {}),
    ...lifecycleState,
  }),
}));

let hookImpl: (() => ActiveSessionApi) | undefined;
vi.mock('../../../providers/HangoutDomainProvider', () => ({
  get useActiveSession() { return hookImpl; },
  HangoutDomainProvider: ({ children }: { children: React.ReactNode }) => children,
  HangoutDomainOverlays: () => null,
  useHangoutDomain: () => null,
  useHangoutDomainOptional: () => null,
}));
vi.mock('../../../hooks/useCollaborativeDoc', () => ({
  useCollaborativeDoc: () => ({
    meta: {
      id: 'doc-1', title: 'Q3 Launch Plan', sourceType: 'notes', sourceId: '',
      createdBy: 'u-1', createdAt: '', aiModel: '', status: 'draft',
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
  // The optional read too. `usePeopleDirectory` switched to it so it can be
  // called from trees that degrade without an IdentityProvider; a mock that
  // stubs only the throwing variant makes the whole page fail to render with
  // "No export is defined", which reads nothing like the change that caused it.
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

import DocumentHeader from '../DocumentHeader';
import type { LifecycleErrorView } from '../DocumentHeader';
import DocumentEditorPage from '../DocumentEditorPage';

const onLifecycleAction = vi.fn();
const onClaimOwnership = vi.fn();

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

interface HeaderOpts {
  actions?: LifecycleAction[];
  error?: LifecycleErrorView | null;
  loading?: boolean;
  busy?: boolean;
  claimable?: boolean;
}

function renderHeader({ actions = [], error = null, loading, busy, claimable }: HeaderOpts = {}) {
  return render(
    <DocumentHeader
      meta={meta()}
      mode="editor"
      onModeChange={vi.fn()}
      participants={[]}
      onUpdateMeta={vi.fn()}
      onExport={vi.fn()}
      onToggleHistory={vi.fn()}
      onClearDocument={vi.fn()}
      lifecycleStatus="in_review"
      lifecycleActions={actions}
      lifecycleLoading={loading}
      lifecycleBusy={busy}
      lifecycleError={error}
      onLifecycleAction={onLifecycleAction}
      onClaimOwnership={claimable ? onClaimOwnership : undefined}
    />,
  );
}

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

const dialog = () => screen.queryByRole('dialog');
const confirmBtn = () => screen.getByTestId('confirm-dialog-confirm');
const cancelBtn = () => screen.getByTestId('confirm-dialog-cancel');
const errorBox = () => screen.queryByTestId('lifecycle-error');

const OWNERLESS_MESSAGE =
  'Document doc-1 has no established owner, so no one holds the owner role on it. ' +
  'Claim ownership explicitly (POST .../lifecycle/ownership) before driving owner-only transitions.';

beforeEach(() => {
  vi.clearAllMocks();
  hookImpl = undefined;
  lifecycleState = {};
});
afterEach(() => cleanup());

describe('buttons come from availableActions', () => {
  it('renders one button per offered action', () => {
    renderHeader({ actions: ['submit_for_review', 'withdraw'] });

    expect(screen.getByTestId('lifecycle-action-submit_for_review')).toHaveTextContent(/submit for review/i);
    expect(screen.getByTestId('lifecycle-action-withdraw')).toBeInTheDocument();
  });

  it('renders nothing for an action the server did not offer', () => {
    // The whole reason for asking the server. `approve` is reviewer-only and
    // this caller is not one, so it must be absent — not disabled, not hidden.
    renderHeader({ actions: ['submit_for_review'] });

    expect(screen.queryByTestId('lifecycle-action-approve')).toBeNull();
    expect(screen.queryByTestId('lifecycle-action-request_changes')).toBeNull();
    expect(screen.queryByTestId('lifecycle-action-reopen')).toBeNull();
  });

  it('offers nothing at all when the server offers nothing', () => {
    renderHeader({ actions: [] });

    expect(screen.getByTestId('lifecycle-actions').querySelectorAll('button')).toHaveLength(0);
  });

  it('confirms before transitioning, and passes the action through', () => {
    renderHeader({ actions: ['approve'] });

    fireEvent.click(screen.getByTestId('lifecycle-action-approve'));
    expect(onLifecycleAction).not.toHaveBeenCalled();

    fireEvent.click(confirmBtn());
    expect(onLifecycleAction).toHaveBeenCalledWith('approve', undefined);
  });

  it('blocks a second click while a transition is in flight', () => {
    renderHeader({ actions: ['approve'], busy: true });

    expect(screen.getByTestId('lifecycle-action-approve')).toBeDisabled();
  });
});

describe('a rejecting action requires a reason', () => {
  it('will not submit request_changes with an empty reason', () => {
    renderHeader({ actions: ['request_changes'] });
    fireEvent.click(screen.getByTestId('lifecycle-action-request_changes'));

    // Collected in the dialog, not a window.prompt — prompt() cannot express
    // "required", so an empty rejection would go through.
    expect(screen.getByTestId('lifecycle-reason-input')).toBeInTheDocument();
    expect(confirmBtn()).toBeDisabled();

    fireEvent.click(confirmBtn());
    expect(onLifecycleAction).not.toHaveBeenCalled();
  });

  it('rejects whitespace as a reason', () => {
    renderHeader({ actions: ['request_changes'] });
    fireEvent.click(screen.getByTestId('lifecycle-action-request_changes'));
    fireEvent.change(screen.getByTestId('lifecycle-reason-input'), { target: { value: '   ' } });

    expect(confirmBtn()).toBeDisabled();
  });

  it('sends the reason once there is one', () => {
    renderHeader({ actions: ['request_changes'] });
    fireEvent.click(screen.getByTestId('lifecycle-action-request_changes'));
    fireEvent.change(screen.getByTestId('lifecycle-reason-input'), {
      target: { value: 'Rollback plan is missing.' },
    });
    fireEvent.click(confirmBtn());

    expect(onLifecycleAction).toHaveBeenCalledWith('request_changes', 'Rollback plan is missing.');
  });

  it('lets a non-rejecting action through without one', () => {
    renderHeader({ actions: ['submit_for_review'] });
    fireEvent.click(screen.getByTestId('lifecycle-action-submit_for_review'));

    expect(confirmBtn()).not.toBeDisabled();
    fireEvent.click(confirmBtn());
    expect(onLifecycleAction).toHaveBeenCalledWith('submit_for_review', undefined);
  });

  it('cancelling transitions nothing', () => {
    renderHeader({ actions: ['approve'] });
    fireEvent.click(screen.getByTestId('lifecycle-action-approve'));
    fireEvent.click(cancelBtn());

    expect(onLifecycleAction).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });
});

describe('refusals are surfaced distinctly', () => {
  function messageFor(error: LifecycleErrorView): string {
    cleanup();
    renderHeader({ error });
    return errorBox()!.textContent ?? '';
  }

  it('says something different for forbidden, conflict and network', () => {
    const forbidden = messageFor({ kind: 'forbidden', message: 'You are not a reviewer.' });
    const conflict = messageFor({ kind: 'conflict', message: 'Someone else changed this document.' });
    const network = messageFor({ kind: 'network', message: 'Could not reach the server.' });

    expect(forbidden).toMatch(/not allowed/i);
    expect(conflict).toMatch(/someone else changed/i);
    expect(conflict).toMatch(/reloaded/i);
    expect(network).toMatch(/could not be reached/i);

    // The point of the hook's classification: three refusals, three next
    // steps, three messages. Collapsing them is the regression.
    expect(new Set([forbidden, conflict, network]).size).toBe(3);
  });

  it('keeps the kind machine-readable', () => {
    renderHeader({ error: { kind: 'conflict', message: 'moved' } });
    expect(errorBox()).toHaveAttribute('data-kind', 'conflict');
  });

  it('shows nothing when there is nothing to report', () => {
    renderHeader({ actions: ['approve'] });
    expect(errorBox()).toBeNull();
  });
});

describe('ownership is never claimed on the user’s behalf', () => {
  it('does not claim when the server says no owner is established', () => {
    // THE safeguard. A 403 owner_not_established with a claim endpoint one
    // request away is precisely the moment an "obviously helpful" auto-retry
    // would make the first person to open a document its silent owner.
    renderHeader({ error: { kind: 'forbidden', message: OWNERLESS_MESSAGE }, claimable: true });

    expect(onClaimOwnership).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it('explains the refusal instead of acting on it', () => {
    renderHeader({ error: { kind: 'forbidden', message: OWNERLESS_MESSAGE }, claimable: true });

    expect(screen.getByTestId('lifecycle-ownerless-note')).toHaveTextContent(/nobody owns this document yet/i);
    expect(screen.getByTestId('lifecycle-ownerless-note')).toHaveTextContent(/never taken on your behalf/i);
  });

  it('claims only after an explicit confirmation', () => {
    renderHeader({ claimable: true });

    fireEvent.click(screen.getByTestId('claim-ownership-btn'));
    expect(onClaimOwnership).not.toHaveBeenCalled();

    // The dialog has to say what is being taken on, not just "are you sure".
    expect(dialog()).toHaveTextContent(/you become the owner/i);
    expect(dialog()).toHaveTextContent(/recorded against your name/i);

    fireEvent.click(confirmBtn());
    expect(onClaimOwnership).toHaveBeenCalledTimes(1);
  });

  it('cancelling the claim leaves the document unowned', () => {
    renderHeader({ claimable: true });
    fireEvent.click(screen.getByTestId('claim-ownership-btn'));
    fireEvent.click(cancelBtn());

    expect(onClaimOwnership).not.toHaveBeenCalled();
  });

  it('offers no claim control when the page passes no handler', () => {
    renderHeader({ error: { kind: 'forbidden', message: OWNERLESS_MESSAGE } });
    expect(screen.queryByTestId('claim-ownership-btn')).toBeNull();
  });
});

describe('the header survives an unreachable API', () => {
  it('renders while the lifecycle is still loading', () => {
    renderHeader({ loading: true });

    expect(screen.getByTestId('document-header')).toBeInTheDocument();
    expect(screen.getByTestId('lifecycle-loading')).toBeInTheDocument();
    // The rest of the toolbar is not held hostage by the lifecycle call.
    expect(screen.getByTestId('mode-btn-editor')).toBeInTheDocument();
  });

  it('renders with an error and no actions', () => {
    renderHeader({ error: { kind: 'network', message: 'Could not reach the server.' } });

    expect(screen.getByTestId('document-header')).toBeInTheDocument();
    expect(screen.getByTestId('mode-btn-editor')).toBeInTheDocument();
  });

  it('renders the whole page while the lifecycle is loading', () => {
    lifecycleState = { loading: true };
    renderPage();

    expect(screen.getByTestId('document-editor-page')).toBeInTheDocument();
    expect(screen.getByTestId('lifecycle-loading')).toBeInTheDocument();
  });

  it('renders the whole page when the API is unreachable', () => {
    lifecycleState = {
      error: { kind: 'network', message: 'Could not reach the server to read the document status.' },
    };
    renderPage();

    expect(screen.getByTestId('document-editor-page')).toBeInTheDocument();
    expect(screen.getByTestId('lifecycle-error')).toHaveAttribute('data-kind', 'network');
    // The document is still usable; a status call that failed is not a page
    // that failed.
    expect(screen.getByTestId('mode-btn-editor')).toBeInTheDocument();
  });

  it('renders with no lifecycle props at all', () => {
    // This page mounts bare in other tests; absent props must not throw.
    render(
      <DocumentHeader
        meta={meta()}
        mode="editor"
        onModeChange={vi.fn()}
        participants={[]}
        onUpdateMeta={vi.fn()}
        onExport={vi.fn()}
        onToggleHistory={vi.fn()}
        onClearDocument={vi.fn()}
      />,
    );

    expect(screen.getByTestId('document-header')).toBeInTheDocument();
    expect(screen.queryByTestId('lifecycle-actions')).toBeNull();
  });
});

describe('the page never claims ownership by itself', () => {
  it('makes no ownership request when the server says no owner is established', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    lifecycleState = {
      error: { kind: 'forbidden', message: OWNERLESS_MESSAGE } as LifecycleFailure,
    };
    renderPage();

    // Let any effect the mount scheduled actually run before concluding it
    // did not fire — an assertion made too early would pass on a page that
    // claims one tick later.
    await new Promise((r) => setTimeout(r, 0));

    const urls = fetchSpy.mock.calls.map((c) => String((c as unknown[])[0]));
    expect(urls.some((u) => u.includes('/lifecycle/ownership'))).toBe(false);
    // And no way to trigger it by accident either: the page passes no claim
    // handler, because the hook exposes no claim call to pass.
    expect(screen.queryByTestId('claim-ownership-btn')).toBeNull();

    vi.unstubAllGlobals();
  });

  it('still explains the refusal rather than hiding it', () => {
    lifecycleState = { error: { kind: 'forbidden', message: OWNERLESS_MESSAGE } as LifecycleFailure };
    renderPage();

    expect(screen.getByTestId('lifecycle-ownerless-note')).toBeInTheDocument();
  });
});
