// Pins per-row administration on the document index: the ⋯ menu, the Add
// toggle, and where a failed share ends up.
//
// Two of these are the kind of bug that ships green. A row's own click OPENS
// the document, so every control beside it — the toggle, the menu trigger,
// and every item in the menu panel — must never open it. React portals bubble through
// the COMPONENT tree, not the DOM tree, so a menu panel rendered into
// document.body still delivers its clicks to the row; that is the half a
// hand-check misses.
//
// The other is the share receipt. It cannot live on the row, because the
// gateway can take ten seconds to answer and the row can be gone by then. The
// tests below assert the failure appears above the table and names both the
// document and where it was going.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';

import DocumentListPage, { type DocumentInfo } from '../DocumentListPage';
import { IdentityProvider } from '../../../contexts/IdentityContext';
import { roomFeedChannel } from '../../../hooks/useShareToRoom';
import { rowMenuTrigger, setSearchDocs } from './documentSearchMock';
import { resetPromptContextStores } from '@connorhoehn/ui-components/hooks';

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDocumentSearch: (await import('./documentSearchMock')).fakeUseDocumentSearch,
}));


// ---------------------------------------------------------------------------
// The share substrate.
//
// `useShareToRoom` is stubbed at its own module boundary rather than
// `useDocumentShare` being replaced wholesale, so the REAL destination
// assembly, the real `roomFeedChannel` calls and the real receipt handling all
// run. `roomFeedChannel` is deliberately left as the genuine export — a mock of
// it would let the page and the header disagree about a channel and the test
// would still pass, which is the one failure this whole path is arranged to
// prevent.
// ---------------------------------------------------------------------------

const shareSpy = vi.fn<(doc: unknown, opts?: { channel?: string }) => Promise<boolean>>();
let shareError: string | null = null;
let canShare = true;

vi.mock('../../../hooks/useShareToRoom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../hooks/useShareToRoom')>();
  return {
    ...actual,
    useShareToRoom: () => ({
      canShare,
      roomName: 'design',
      sharing: false,
      error: shareError,
      share: shareSpy,
      clearError: () => { shareError = null; },
    }),
  };
});

vi.mock('../../../hooks/useRooms', () => ({
  useRooms: () => ({
    rooms: [
      { roomId: 'r1', channelId: 'room:design', slug: 'design', name: 'design', type: 'standalone', ownerId: 'u-1', createdAt: '' },
    ],
    activeRoom: null,
    setActiveRoom: vi.fn(),
    createRoom: vi.fn(),
    createDM: vi.fn(),
    createGroupRoom: vi.fn(),
    joinRoom: vi.fn(),
    leaveRoom: vi.fn(),
    loadMembers: vi.fn(),
    members: [],
    loading: false,
    error: null,
    retry: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useConversations', () => ({
  useConversations: () => ({
    conversations: [
      { channel: 'chat:dm:me:ana', peers: ['me', 'ana'], lastMessageAt: '', lastMessagePreview: '', lastMessageUserId: null },
    ],
    loading: false,
    refresh: vi.fn(),
  }),
}));

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const onDeleteDocument = vi.fn();
const onOpenDocument = vi.fn();

function doc(patch: Partial<DocumentInfo> = {}): DocumentInfo {
  return {
    id: 'doc-1',
    title: 'Q3 Launch Plan',
    type: 'Document',
    status: 'draft',
    createdBy: 'u-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    icon: '📄',
    ...patch,
  };
}

/**
 * Wrapped in a real IdentityProvider rather than a mocked one: the DM label is
 * "everyone in the thread except me", so without a `userId` a two-person DM
 * lists the reader's own id back at them.
 */
function list(documents: DocumentInfo[]) {
  return (
    <IdentityProvider
      value={{
        userId: 'me',
        displayName: 'Me',
        userEmail: null,
        idToken: 'test-token',
        onSignOut: () => {},
      }}
    >
      <DocumentListPage
        documents={documents}
        presence={{}}
        onOpenDocument={onOpenDocument}
        onCreateDocument={vi.fn()}
        onDeleteDocument={onDeleteDocument}
        onJumpToUser={vi.fn()}
      />
    </IdentityProvider>
  );
}

function renderList(documents: DocumentInfo[] = [doc()]) {
  setSearchDocs(documents);
  return render(list(documents));
}

/** Open a row's ⋯ menu and hand back its panel. */
function openRowMenu(id = 'doc-1'): HTMLElement {
  fireEvent.click(rowMenuTrigger(id));
  return screen.getByTestId('document-result-menu');
}

beforeEach(() => {
  vi.clearAllMocks();
  shareError = null;
  canShare = true;
  shareSpy.mockResolvedValue(true);
  resetPromptContextStores();
  try { sessionStorage.clear(); } catch { /* blocked storage */ }
});
afterEach(() => cleanup());

// ---------------------------------------------------------------------------

describe('the row action menu', () => {
  it('offers open, open-in-new-tab, copy link and delete', () => {
    renderList();
    const menu = openRowMenu();

    for (const label of ['Open', 'Open in new tab', 'Copy link', 'Delete…']) {
      expect(within(menu).getByRole('menuitem', { name: label })).toBeTruthy();
    }
  });

  it('is in the DOM without a hover, so a keyboard user can reach it', () => {
    renderList();
    expect(rowMenuTrigger('doc-1')).toBeTruthy();
  });

  it('names the owner in the menu, not in a column', () => {
    renderList([doc({ createdByName: 'Zoe Park' })]);
    expect(screen.queryByText(/Owned by Zoe Park/)).toBeNull();
    openRowMenu();
    expect(screen.getByText(/Owned by Zoe Park/)).toBeTruthy();
  });

  it('does not open the document when a menu item is picked', () => {
    // The panel is portalled, and a React portal's clicks still bubble to the
    // row through the component tree.
    renderList();
    const menu = openRowMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Copy link' }));
    expect(onOpenDocument).not.toHaveBeenCalled();
  });

  it('does not open the document when the trigger itself is clicked', () => {
    renderList();
    openRowMenu();
    expect(onOpenDocument).not.toHaveBeenCalled();
  });

  it('routes Delete through the same confirm the × uses, naming the row', () => {
    renderList([doc({ id: 'a', title: 'Q3 Launch Plan' }), doc({ id: 'b', title: 'Retro Notes' })]);
    const menu = openRowMenu('b');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete…' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/Retro Notes/);
    // Nothing is destroyed until the dialog is answered.
    expect(onDeleteDocument).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    expect(onDeleteDocument).toHaveBeenCalledWith('b');
  });

  it('Open goes to the same handler the row click uses', () => {
    renderList();
    const menu = openRowMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open' }));
    expect(onOpenDocument).toHaveBeenCalledWith('doc-1');
  });
});

describe('sharing a document from its row', () => {
  it('lists rooms and DMs as destinations without opening the document', () => {
    renderList();
    const menu = openRowMenu();

    expect(within(menu).getByRole('menuitem', { name: '#design' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'ana' })).toBeTruthy();
  });

  it('sends the room card to the channel roomFeedChannel derives, not a re-spelt one', async () => {
    renderList();
    const menu = openRowMenu();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: '#design' }));
    });

    expect(shareSpy).toHaveBeenCalledTimes(1);
    const [payload, opts] = shareSpy.mock.calls[0];
    expect(opts).toEqual({ channel: roomFeedChannel('room:design') });
    expect(payload).toMatchObject({ id: 'doc-1', title: 'Q3 Launch Plan' });
    // Absolute, because the card is opened from other tabs and machines.
    expect((payload as { url: string }).url).toMatch(/^https?:\/\/.+\/documents\/doc-1$/);
  });

  it('leaves a DM channel alone — it is not a lobby', async () => {
    // `chat:dm:me:ana` through roomFeedChannel would become the nonsense
    // `chat:call:chat:dm:me:ana` and land the card in a thread nobody reads.
    renderList();
    const menu = openRowMenu();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'ana' }));
    });

    expect(shareSpy.mock.calls[0][1]).toEqual({ channel: 'chat:dm:me:ana' });
  });

  it('titles an untitled document rather than sending a blank card', async () => {
    renderList([doc({ title: '   ' })]);
    const menu = openRowMenu();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: '#design' }));
    });

    expect(shareSpy.mock.calls[0][0]).toMatchObject({ title: 'Untitled document' });
  });

  it('omits the share section entirely when there is nowhere to send anything', () => {
    canShare = false;
    renderList();
    const menu = openRowMenu();

    // Omitted, not disabled: an inert "Share to…" reads as broken rather than
    // as "you are not in any conversations yet".
    expect(within(menu).queryByRole('menuitem', { name: '#design' })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: 'Copy link' })).toBeTruthy();
  });
});

describe('where a failed share ends up', () => {
  it('reports it above the table, naming the document and the destination', async () => {
    shareSpy.mockResolvedValue(false);
    renderList();
    const menu = openRowMenu();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: '#design' }));
    });

    const banner = screen.getByTestId('document-share-error');
    expect(banner).toHaveTextContent(/Q3 Launch Plan/);
    expect(banner).toHaveTextContent(/#design/);
  });

  it('survives the row it came from disappearing', async () => {
    // The gateway answers up to ten seconds later. By then the row can have
    // been deleted, re-sorted or paged away — which is exactly why the receipt
    // is not rendered on the row.
    shareSpy.mockResolvedValue(false);
    const { rerender } = renderList([doc({ id: 'doc-1' })]);
    const menu = openRowMenu();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: '#design' }));
    });

    rerender(list([doc({ id: 'other', title: 'Retro Notes' })]));

    expect(document.querySelector('[data-id="doc-1"]')).toBeNull();
    expect(screen.getByTestId('document-share-error')).toHaveTextContent(/Q3 Launch Plan/);
  });

  it('carries the gateway’s own reason when it gave one', async () => {
    shareSpy.mockImplementation(async () => {
      shareError = 'The room rejected the share.';
      return false;
    });
    renderList();
    const menu = openRowMenu();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: '#design' }));
    });

    expect(screen.getByTestId('document-share-error')).toHaveTextContent(
      /The room rejected the share/,
    );
  });

  it('says nothing at all when the share landed', async () => {
    renderList();
    const menu = openRowMenu();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: '#design' }));
    });

    expect(screen.queryByTestId('document-share-error')).toBeNull();
  });
});

describe('the Add toggle', () => {
  it('puts the document into the prompt context without opening it, and takes it back out', () => {
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Add Q3 Launch Plan' }));
    expect(onOpenDocument).not.toHaveBeenCalled();
    const added = screen.getByRole('button', { name: 'Remove Q3 Launch Plan' });
    expect(added).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(added);
    expect(screen.getByRole('button', { name: 'Add Q3 Launch Plan' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('opens the document from the row itself', () => {
    renderList();
    fireEvent.click(screen.getByText('Q3 Launch Plan'));
    expect(onOpenDocument).toHaveBeenCalledWith('doc-1');
  });
});

describe('an account with no documents at all', () => {
  it('offers a way to make one, not just a sentence about making one', () => {
    renderList([]);
    fireEvent.click(screen.getByTestId('empty-new-document'));
    expect(screen.getByRole('dialog', { name: /Create New Document/i })).toBeTruthy();
  });

  it('shows no search, no list and no share banner', () => {
    renderList([]);
    expect(screen.queryByTestId('document-search-input')).toBeNull();
    expect(screen.queryByTestId('document-result-list')).toBeNull();
    expect(screen.queryByTestId('document-share-error')).toBeNull();
  });
});
