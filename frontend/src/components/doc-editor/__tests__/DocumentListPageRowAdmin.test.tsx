// Pins per-row administration on the document index: the ⋯ menu, multi-select,
// the bulk bar, and where a failed share ends up.
//
// Two of these are the kind of bug that ships green. A row's own click OPENS
// the document, so every control added inside it — the checkbox, the menu
// trigger, and every item in the menu panel — has to stop propagation or the
// list navigates away the instant you touch it. React portals bubble through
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
  return render(list(documents));
}

/** Open a row's ⋯ menu and hand back its panel. */
function openRowMenu(id = 'doc-1'): HTMLElement {
  const holder = screen.getByTestId(`document-row-actions-${id}`);
  fireEvent.click(within(holder).getByRole('button'));
  return screen.getByTestId('document-row-menu');
}

const checkbox = (id: string) => screen.getByTestId(`document-select-${id}`) as HTMLInputElement;
const masterBox = () => screen.getByTestId('document-select-all') as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  shareError = null;
  canShare = true;
  shareSpy.mockResolvedValue(true);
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

  it('is reachable without a hover, unlike the ×', () => {
    // The × materialises on mouseenter only. A keyboard user reaching the row
    // has no pointer to hover with, so the menu has to be in the DOM already.
    renderList();
    expect(screen.getByTestId('document-row-actions-doc-1')).toBeTruthy();
    expect(screen.queryByTitle('Delete document')).toBeNull();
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

    expect(screen.queryByTestId('document-card-doc-1')).toBeNull();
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

describe('selecting documents', () => {
  const three = [
    doc({ id: 'a', title: 'A' }),
    doc({ id: 'b', title: 'B' }),
    doc({ id: 'c', title: 'C' }),
  ];

  it('shows no bulk bar until something is ticked', () => {
    renderList(three);
    expect(screen.queryByTestId('document-bulk-bar')).toBeNull();
  });

  it('does not open the document when a box is ticked', () => {
    renderList(three);
    fireEvent.click(checkbox('a'));
    expect(onOpenDocument).not.toHaveBeenCalled();
    expect(checkbox('a').checked).toBe(true);
  });

  it('counts what is armed', () => {
    renderList(three);
    fireEvent.click(checkbox('a'));
    fireEvent.click(checkbox('c'));
    expect(screen.getByTestId('document-bulk-count')).toHaveTextContent('2 selected');
  });

  it('reads mixed while only some rows are ticked, and checked once all are', () => {
    renderList(three);
    expect(masterBox().indeterminate).toBe(false);

    fireEvent.click(checkbox('a'));
    expect(masterBox().indeterminate).toBe(true);
    expect(masterBox().checked).toBe(false);

    fireEvent.click(checkbox('b'));
    fireEvent.click(checkbox('c'));
    expect(masterBox().indeterminate).toBe(false);
    expect(masterBox().checked).toBe(true);
  });

  it('takes all visible rows, then gives them back', () => {
    renderList(three);
    fireEvent.click(masterBox());
    expect(screen.getByTestId('document-bulk-count')).toHaveTextContent('3 selected');

    fireEvent.click(masterBox());
    expect(screen.queryByTestId('document-bulk-bar')).toBeNull();
  });

  it('keeps a selection across a search that hides the row', () => {
    // Selection is held by id precisely so filtering, sorting and paging do
    // not silently disarm what the user lined up.
    renderList(three);
    fireEvent.click(checkbox('a'));
    fireEvent.change(screen.getByLabelText('Search documents by title'), {
      target: { value: 'B' },
    });

    expect(screen.queryByTestId('document-card-a')).toBeNull();
    expect(screen.getByTestId('document-bulk-count')).toHaveTextContent('1 selected');
  });

  it('drops a row that someone else deleted rather than counting a ghost', () => {
    const { rerender } = renderList(three);
    fireEvent.click(masterBox());
    expect(screen.getByTestId('document-bulk-count')).toHaveTextContent('3 selected');

    rerender(list([doc({ id: 'a', title: 'A' })]));
    expect(screen.getByTestId('document-bulk-count')).toHaveTextContent('1 selected');
  });

  it('lets Escape out of a selection', () => {
    renderList(three);
    fireEvent.click(masterBox());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('document-bulk-bar')).toBeNull();
  });

  it('Clear does the same thing with a mouse', () => {
    renderList(three);
    fireEvent.click(masterBox());
    fireEvent.click(screen.getByTestId('document-bulk-clear'));
    expect(screen.queryByTestId('document-bulk-bar')).toBeNull();
  });
});

describe('acting on a selection', () => {
  const three = [
    doc({ id: 'a', title: 'A' }),
    doc({ id: 'b', title: 'B' }),
    doc({ id: 'c', title: 'C' }),
  ];

  it('asks before deleting, and names the count', () => {
    renderList(three);
    fireEvent.click(checkbox('a'));
    fireEvent.click(checkbox('b'));
    fireEvent.click(screen.getByTestId('document-bulk-delete'));

    expect(screen.getByRole('dialog')).toHaveTextContent(/Delete 2 documents\?/);
    expect(onDeleteDocument).not.toHaveBeenCalled();
  });

  it('deletes every selected id once, then disarms', () => {
    renderList(three);
    fireEvent.click(checkbox('a'));
    fireEvent.click(checkbox('c'));
    fireEvent.click(screen.getByTestId('document-bulk-delete'));
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));

    expect(onDeleteDocument).toHaveBeenCalledTimes(2);
    expect(onDeleteDocument.mock.calls.map((c) => c[0]).sort()).toEqual(['a', 'c']);
    expect(screen.queryByTestId('document-bulk-bar')).toBeNull();
  });

  it('keeps everything when the ask is declined', () => {
    renderList(three);
    fireEvent.click(masterBox());
    fireEvent.click(screen.getByTestId('document-bulk-delete'));
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));

    expect(onDeleteDocument).not.toHaveBeenCalled();
    expect(screen.getByTestId('document-bulk-count')).toHaveTextContent('3 selected');
  });

  it('shares every selected document in ONE pass, sequentially', async () => {
    // `useShareToRoom` holds a synchronous in-flight guard: firing three
    // shares in parallel would post one card and silently drop two.
    renderList(three);
    fireEvent.click(masterBox());

    fireEvent.click(within(screen.getByTestId('document-bulk-share')).getByRole('button'));
    await act(async () => {
      fireEvent.click(
        within(screen.getByTestId('document-bulk-share-menu')).getByRole('menuitem', { name: '#design' }),
      );
    });

    expect(shareSpy).toHaveBeenCalledTimes(3);
    expect(shareSpy.mock.calls.map((c) => (c[0] as { id: string }).id)).toEqual(['a', 'b', 'c']);
    for (const call of shareSpy.mock.calls) {
      expect(call[1]).toEqual({ channel: roomFeedChannel('room:design') });
    }
  });

  it('names the count, not just "failed", when a bulk share is refused', async () => {
    shareSpy.mockResolvedValue(false);
    renderList(three);
    fireEvent.click(masterBox());

    fireEvent.click(within(screen.getByTestId('document-bulk-share')).getByRole('button'));
    await act(async () => {
      fireEvent.click(
        within(screen.getByTestId('document-bulk-share-menu')).getByRole('menuitem', { name: '#design' }),
      );
    });

    expect(screen.getByTestId('document-share-error')).toHaveTextContent(/3 documents/);
  });
});

describe('an account with no documents at all', () => {
  it('offers a way to make one, not just a sentence about making one', () => {
    // This page renders with `hideHeader` inside the app shell, so its own
    // "+ New Document" button is off screen — the empty state used to leave a
    // brand-new account with instructions and no control.
    renderList([]);
    expect(screen.getByTestId('documents-empty')).toBeTruthy();
    fireEvent.click(screen.getByTestId('documents-empty-create'));
    expect(screen.getByRole('dialog', { name: /Create New Document/i })).toBeTruthy();
  });

  it('shows no bulk bar, no table and no share banner', () => {
    renderList([]);
    expect(screen.queryByTestId('document-table')).toBeNull();
    expect(screen.queryByTestId('document-bulk-bar')).toBeNull();
    expect(screen.queryByTestId('document-share-error')).toBeNull();
  });
});
