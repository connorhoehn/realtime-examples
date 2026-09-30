import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposerReferences, type ComposerReference } from '@connorhoehn/ui-components/social';
import { useWorkGraphWorkspace } from '../../work-graph/workspace';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  onSend: null as null | ((text: string, extra?: Record<string, unknown>, command?: unknown) => unknown),
  runCommand: vi.fn(),
  people: [
    { userId: 'dev-carol', displayName: 'Carol Johnson', online: true },
    { userId: 'dev-nora', displayName: 'Nora', online: true },
  ],
  sharing: [] as Array<{ personId: string; sharing: 'active' | 'historical'; fresh: boolean; updatedAt: string }>,
}));

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {}, connectionState: 'connected', clientId: 'c1' }),
  useGatewayOptional: () => null,
  useChatReadReceipts: () => ({ receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false, markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn() }),
  useReactions: () => ({ reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn() }),
  usePins: () => ({ pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false }),
  useCapabilities: () => ({ capabilities: {}, enabled: {}, isLoading: false }),
  useFileUpload: () => ({ upload: vi.fn(), uploads: [], transfers: [], cancel: vi.fn(), cancelTransfer: vi.fn() }),
  useAttachmentSrc: () => undefined,
}));
vi.mock('../../contexts/IdentityContext', () => ({ useIdentityContext: () => ({ userId: 'frank', displayName: 'Frank', idToken: 'tok' }) }));
vi.mock('../../contexts/NotificationsContext', () => ({ useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }) }));
vi.mock('../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => h.people }));
vi.mock('../../hooks/useConversations', () => ({ isMuted: () => false, useConversations: () => ({ patchConversation: vi.fn(), conversations: [], loading: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useChannelRecordings', () => ({ useChannelRecordings: () => ({ recordings: [], loading: false }) }));
vi.mock('../../hooks/useChat', () => ({ useChat: () => ({ messages: [], send: h.send, loadHistory: vi.fn() }) }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (props: {
    context: { id: string };
    toolbarExtras?: unknown;
    references?: readonly ComposerReference[];
    onRemoveReference?: (id: string) => void;
  }) => {
    const workspace = useWorkGraphWorkspace();
    return (
      <div data-testid="composer" data-channel={props.context.id}>
        {/* The real composer draws this row above its editor from the same
            props; the mock stands in only for the tiptap half. */}
        <ComposerReferences
          references={props.references ?? []}
          onRemove={props.onRemoveReference ?? (() => {})}
          removeLabel={(reference) => `Remove ${reference.label} from this draft`}
          data-testid="rich-chat-surface-references"
        />
        {props.toolbarExtras as never}
        <button onClick={() => workspace.addReference(
          { version: 1, personId: 'dev-carol', day: '2026-09-21', timezone: 'UTC', target: { kind: 'node', id: 'deck', revisionId: 'v2', anchorId: 'slide-4' } },
          undefined,
          { title: 'Sprint review', revisionLabel: 'v2', anchorLabel: 'Slide 4' },
        )}>
          Add labelled reference
        </button>
        <button onClick={() => workspace.addReference(
          { version: 1, personId: 'dev-carol', day: '2026-09-21', timezone: 'UTC', target: { kind: 'node', id: 'plain' } },
        )}>
          Add bare reference
        </button>
        {/* Stands in for the Recordings page, which makes this card on a
            different route and leaves it waiting here. */}
        <button onClick={() => workspace.holdPrivateCard({
          id: 'ask:t1:1',
          channel: props.context.id,
          text: 'Frank owns the gateway rollback.',
          metadata: { kind: 'transcript-answer', question: 'Who owns the rollback?' },
          note: 'Only you can see this — post it when it is ready.',
          createdAt: '2026-09-21T13:00:00.000Z',
        })}>
          Hold transcript answer
        </button>
      </div>
    );
  },
}));
vi.mock('../../components/social/useConversationComposer', () => ({
  useConversationComposer: (o: { onSend: NonNullable<typeof h.onSend> }) => { h.onSend = o.onSend; return {}; },
}));
vi.mock('../../components/social/ChatSideDocument', () => ({ ChatSideDocument: () => null }));
// The panel body owns an authenticated snapshot handshake and React Flow;
// what is under test here is which conversation and which panel the URL names.
vi.mock('../../work-graph/WorkGraphPanel', () => ({
  ActiveWorkGraphPanel: ({ panel }: { panel: { id: string } }) => (
    <div data-testid="work-graph-panel" data-person={panel.id} />
  ),
}));
vi.mock('../../providers/DocumentsDomainProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocumentsDomainOptional: () => ({ documents: [], presence: {}, createDocument: vi.fn() }),
}));
import MessagesPage from '../MessagesPage';

function Location() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderPage(entry = '/social/chat?channel=general') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Location />
      <MessagesPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  h.send.mockReset();
  h.runCommand.mockReset();
  h.onSend = null;
  h.sharing = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = typeof input === 'string' ? input : String(input);
    const body = url.includes('/api/work-graph/people') ? JSON.stringify(h.sharing) : '[]';
    return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('who Active Now lists', () => {
  it('lists a person who shared work even though they are offline', async () => {
    // Sharing is voluntary and independent of presence: someone hands you
    // their day and closes their laptop. `dev-connor` is in neither the
    // presence roster nor the mocked directory.
    h.sharing = [{ personId: 'dev-connor', sharing: 'active', fresh: false, updatedAt: '2026-09-21T20:08:02.361Z' }];
    renderPage();
    const tile = await screen.findByTestId('rail-active-now-person-dev-connor');
    expect(tile).toHaveAttribute('aria-label', expect.stringContaining('Shared work'));
    // Online people are still listed beside them.
    expect(screen.getByTestId('rail-active-now-person-dev-carol')).toBeInTheDocument();
  });

  it('says who is sharing right now, and does not invent a name it does not have', async () => {
    h.sharing = [{ personId: 'dev-unknown', sharing: 'active', fresh: true, updatedAt: '2026-09-21T20:08:02.361Z' }];
    renderPage();
    const tile = await screen.findByTestId('rail-active-now-person-dev-unknown');
    expect(tile).toHaveAttribute('aria-label', expect.stringContaining('Sharing work now'));
    expect(tile.getAttribute('aria-label')).toContain('dev-unknown');
  });
});

describe('opening a person from Active Now', () => {
  it('opens their graph beside an explicit one-to-one DM with that person', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('rail-active-now')).toBeInTheDocument());
    const tile = await screen.findByTestId('rail-active-now-person-dev-carol');
    fireEvent.click(tile);
    await waitFor(() => {
      const location = screen.getByTestId('location').textContent ?? '';
      // The DM with Carol, not the channel that happened to be open.
      expect(location).toContain('/social/chat/dm/dev-carol');
      expect(location).toContain('panel=work-graph%3Adev-carol');
    }, { timeout: 4000 });
    await waitFor(
      () => expect(screen.getByTestId('composer')).toHaveAttribute('data-channel', 'chat:dm:dev-carol:frank'),
      { timeout: 4000 },
    );
  });

  it('opens your own graph without starting a conversation with yourself', async () => {
    h.people.push({ userId: 'frank', displayName: 'Frank', online: true });
    try {
      renderPage();
      const tile = await screen.findByTestId('rail-active-now-person-frank');
      fireEvent.click(tile);
      await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('panel=work-graph%3Afrank'));
      expect(screen.getByTestId('location').textContent).toContain('/social/chat/c/general');
    } finally {
      h.people.pop();
    }
  });
});

describe('the draft reference chip', () => {
  it('names the revision and anchor it points at rather than a count', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());
    act(() => { screen.getByRole('button', { name: 'Add labelled reference' }).click(); });

    const chip = await screen.findByTestId('rich-chat-surface-references-item');
    expect(chip).toHaveTextContent('Sprint review · v2 · Slide 4');
    expect(chip).toHaveAttribute('title', 'Sprint review · v2 · Slide 4');
    // Above the editor in its own row, not folded into the toolbar strip.
    expect(screen.getByTestId('rich-chat-surface-references')).toContainElement(chip);

    // A reference the snapshot could not label still says what kind of thing
    // it is, rather than falling back to a number.
    act(() => { screen.getByRole('button', { name: 'Add bare reference' }).click(); });
    const chips = await screen.findAllByTestId('rich-chat-surface-references-item');
    expect(chips.map((item) => item.textContent)).toEqual(['Sprint review · v2 · Slide 4', 'Shared work item']);

    // Each chip removes only itself.
    act(() => { screen.getByRole('button', { name: 'Remove Sprint review · v2 · Slide 4 from this draft' }).click(); });
    await waitFor(() => expect(screen.getAllByTestId('rich-chat-surface-references-item')).toHaveLength(1));
    expect(screen.getByTestId('rich-chat-surface-references-item')).toHaveTextContent('Shared work item');
  });

  it('sends the reference opaque — the chip labels never ride the wire', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());
    act(() => { screen.getByRole('button', { name: 'Add labelled reference' }).click(); });
    await screen.findByTestId('rich-chat-surface-references-item');

    act(() => { h.onSend!('take a look'); });
    const [, metadata] = h.send.mock.calls[0];
    const [reference] = (metadata as { workReferences: Array<Record<string, unknown>> }).workReferences;
    expect(reference).toEqual({
      version: 1,
      personId: 'dev-carol',
      day: '2026-09-21',
      timezone: 'UTC',
      target: { kind: 'node', id: 'deck', revisionId: 'v2', anchorId: 'slide-4' },
    });
    expect(JSON.stringify(metadata)).not.toContain('Sprint review');
  });
});

describe('an answer asked somewhere else', () => {
  it('waits in its conversation as a card only its author sees, and is never sent by itself', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());
    act(() => { screen.getByRole('button', { name: 'Hold transcript answer' }).click(); });

    await waitFor(() => expect(screen.getByText('Frank owns the gateway rollback.')).toBeInTheDocument());
    expect(screen.getByText('Only you can see this — post it when it is ready.')).toBeInTheDocument();
    expect(h.send).not.toHaveBeenCalled();

    // Posting is the reader's own act, and it is the first thing sent.
    act(() => { screen.getByRole('button', { name: 'Post to conversation' }).click(); });
    expect(h.send).toHaveBeenCalledWith(
      'Frank owns the gateway rollback.',
      expect.objectContaining({ kind: 'transcript-answer' }),
    );
    await waitFor(() => expect(screen.queryByText('Only you can see this — post it when it is ready.')).toBeNull());
  });

  it('lets it go without sending anything', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());
    act(() => { screen.getByRole('button', { name: 'Hold transcript answer' }).click(); });
    await waitFor(() => expect(screen.getByText('Frank owns the gateway rollback.')).toBeInTheDocument());

    act(() => { screen.getByRole('button', { name: 'Dismiss' }).click(); });
    await waitFor(() => expect(screen.queryByText('Frank owns the gateway rollback.')).toBeNull());
    expect(h.send).not.toHaveBeenCalled();
  });
});
