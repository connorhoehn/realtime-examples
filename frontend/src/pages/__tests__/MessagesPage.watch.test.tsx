/**
 * Watching, as the audience experiences it.
 *
 * The mass-audience path is the one nobody is looking at while it breaks:
 * the broadcaster sees their own call working, and a viewer who is never told
 * a broadcast exists does not file a bug — they just never watch. So these
 * pin what the page SAYS to someone who is not in the call:
 *
 *  - that a broadcast is on, in words, with a labelled control (the only other
 *    affordance is a bare 👁 glyph in the header),
 *  - the difference between "live and watchable" and "a call is up but there
 *    is nothing to watch yet",
 *  - that DMs are not offered it at all — with two people, the answer is Join,
 *  - that a viewer can leave and the stream stops with them,
 *  - and that an unmeasured audience never renders as a measured zero.
 */
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@connorhoehn/realtime-modules/client', () => ({
  useGateway: () => ({
    send: vi.fn(),
    onMessage: () => () => {},
    connectionState: 'connected',
    clientId: 'c1',
    currentChannel: 'general',
  }),
  useGatewayOptional: () => null,
  useReactions: () => ({
    reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn(),
  }),
  usePins: () => ({
    pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false,
  }),
  useCapabilities: () => ({ capabilities: {}, enabled: {}, isLoading: false }),
  useFileUpload: () => ({ upload: vi.fn(), uploads: [], transfers: [], cancel: vi.fn(), cancelTransfer: vi.fn() }),
  useAttachmentSrc: () => undefined,
}));

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: 'tok' }),
}));
vi.mock('../../contexts/NotificationsContext', () => ({
  useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }),
}));
vi.mock('../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [{ userId: 'dev-frank', displayName: 'Frank Davis' }],
}));
vi.mock('../../hooks/useConversations', () => ({
  useConversations: () => ({ conversations: [], loading: false, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useChannelRecordings', () => ({
  useChannelRecordings: () => ({ recordings: [], loading: false }),
}));
vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: vi.fn(), loadHistory: vi.fn() }),
}));
vi.mock('../../components/social/RichChatSurface', () => ({
  RichChatSurface: () => <div data-testid="composer" />,
}));

// What platform-api says is watchable, and what the server says is live.
// Both are swapped per test — they are the two independent signals the page
// has to reconcile.
let watchable = {
  channelArn: null as string | null,
  startedBy: null as string | null,
  loading: false,
  refresh: vi.fn(),
};
let liveChannels: ReadonlySet<string> = new Set<string>();
let viewers: number | null = null;

vi.mock('../../hooks/useWatchableStream', () => ({
  useWatchableStream: () => watchable,
}));
vi.mock('../../hooks/useLiveLobbies', () => ({
  useLiveLobbies: () => liveChannels,
}));
vi.mock('@connorhoehn/realtime-modules/client/video', () => ({
  useLVSViewerCount: () => ({ viewerCount: viewers, error: null }),
}));

// Only the stage is replaced — the surface around it is the real one, because
// where the Watch control lives is part of what is being asserted.
vi.mock('@connorhoehn/ui-components/integrations/realtime-modules', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    WrappedStreamStage: (props: { channelArn: string | null; viewerCount?: number | null }) => (
      <div
        data-testid="stream-stage"
        data-arn={props.channelArn ?? ''}
        // 'absent' is the honest reading of a prop that was never passed —
        // which is what the page must do with an unmeasured audience.
        data-viewers={'viewerCount' in props ? String(props.viewerCount) : 'absent'}
      />
    ),
  };
});

import MessagesPage from '../MessagesPage';

beforeEach(() => {
  watchable = { channelArn: null, startedBy: null, verified: true, loading: false, refresh: vi.fn() };
  liveChannels = new Set<string>();
  viewers = null;
});
afterEach(cleanup);

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MessagesPage />
    </MemoryRouter>,
  );

describe('discovering a broadcast', () => {
  it('says a room is live, names who is broadcasting, and offers Watch', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    liveChannels = new Set(['room:demo']);
    renderAt('/social/chat?channel=room:demo');

    const invite = await screen.findByTestId('watch-invite');
    // A NAME, resolved through the directory — not `dev-frank`.
    expect(invite).toHaveTextContent('Frank Davis is broadcasting.');
    expect(invite).not.toHaveTextContent('dev-frank');
    expect(screen.getByTestId('watch-invite-cta')).toHaveTextContent('Watch');
  });

  // The gap between "a call started" and "LVS published a channel" is real,
  // and a Watch button inside it opens an empty stage.
  it('says starting — and offers no button — while there is nothing to watch yet', async () => {
    liveChannels = new Set(['room:demo']);
    renderAt('/social/chat?channel=room:demo');

    const invite = await screen.findByTestId('watch-invite');
    expect(invite).toHaveTextContent('nothing to watch yet');
    expect(screen.queryByTestId('watch-invite-cta')).toBeNull();
  });

  // An unnamed broadcaster is a real state (the session repository keys people
  // by subject and the directory may not carry them). It must not print an id.
  it('still invites the room when the broadcaster cannot be named', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-nobody', verified: true, loading: false, refresh: vi.fn() };
    renderAt('/social/chat?channel=room:demo');

    const invite = await screen.findByTestId('watch-invite');
    expect(invite).toHaveTextContent('A broadcast has started here.');
    expect(invite).not.toHaveTextContent('dev-nobody');
  });

  // An UNVERIFIED broadcast is the one that actually bit. `by-lobby` asks the
  // SFU whether the channel is publishing; when LVS cannot be reached it falls
  // back to the session's participant list rather than calling the room dead.
  // That list leaks — a room call joins twice and hangs up once — so while LVS
  // is down every room that ever hosted a call answers "live" with a channel.
  // Observed 2026-09-07 with LVS five hours into a closed Redis client: this
  // banner promised a broadcast and Watch opened a black stage.
  it('offers an unverified broadcast without promising it', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: false, loading: false, refresh: vi.fn() };
    renderAt('/social/chat?channel=room:demo');

    const invite = await screen.findByTestId('watch-invite');
    expect(invite).toHaveTextContent('could not reach the stream to check');
    // Not "Frank Davis is broadcasting" — the roster's word that a session row
    // exists is not evidence that this person is on air right now.
    expect(invite).not.toHaveTextContent('is broadcasting');

    // Still reachable: hiding it would be the opposite lie, since a real
    // broadcast during an LVS outage is exactly what the fallback protects.
    const cta = screen.getByTestId('watch-invite-cta');
    expect(cta).toHaveTextContent('Try watching');
    expect(cta.getAttribute('data-verified')).toBe('false');
  });

  it('names the broadcaster only once the SFU has confirmed it', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    renderAt('/social/chat?channel=room:demo');

    const invite = await screen.findByTestId('watch-invite');
    expect(invite).not.toHaveTextContent('could not reach the stream');
    expect(screen.getByTestId('watch-invite-cta')).toHaveTextContent('Watch');
  });

  // Read and declined is not the same as never told. Dismissal is keyed on the
  // BROADCAST, so waving off a demo at 10am does not silence the all-hands.
  it('stays dismissed for that broadcast, and returns for the next one', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    const { rerender } = renderAt('/social/chat?channel=room:demo');

    fireEvent.click(await screen.findByLabelText('Dismiss'));
    expect(screen.queryByTestId('watch-invite')).toBeNull();

    watchable = { channelArn: 'arn:ch-2', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    rerender(
      <MemoryRouter initialEntries={['/social/chat?channel=room:demo']}>
        <MessagesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('watch-invite')).toBeInTheDocument();
  });

  // Two people, and you are one of them: the right action is Join.
  it('never offers watching in a DM', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    renderAt('/social/chat?dm=dev-frank');

    await waitFor(() => expect(screen.getByTestId('dm-thread-header')).toHaveTextContent('Frank Davis'));
    expect(screen.queryByTestId('watch-invite')).toBeNull();
  });
});

describe('watching, and stopping', () => {
  it('opens the stage on the live channel and closes it again from Leave', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    renderAt('/social/chat?channel=room:demo');

    fireEvent.click(await screen.findByTestId('watch-invite-cta'));
    expect(screen.getByTestId('stream-stage')).toHaveAttribute('data-arn', 'arn:ch-1');

    // Leaving has to be visible: Modal renders no close control of its own, so
    // without this the only exits are Escape and a backdrop click.
    fireEvent.click(screen.getByTestId('watch-leave'));
    // Gone, not hidden — the stage is what holds the HLS player open.
    expect(screen.queryByTestId('stream-stage')).toBeNull();
  });

  it('passes a counted audience through, including a counted zero', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    viewers = 0;
    renderAt('/social/chat?channel=room:demo');

    fireEvent.click(await screen.findByTestId('watch-invite-cta'));
    expect(screen.getByTestId('stream-stage')).toHaveAttribute('data-viewers', '0');
  });

  // The other half, and the one this codebase gets wrong most often: nobody
  // measured is NOT nobody watching.
  it('passes no count at all when nobody measured', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    viewers = null;
    renderAt('/social/chat?channel=room:demo');

    fireEvent.click(await screen.findByTestId('watch-invite-cta'));
    expect(screen.getByTestId('stream-stage')).toHaveAttribute('data-viewers', 'absent');
  });
});
