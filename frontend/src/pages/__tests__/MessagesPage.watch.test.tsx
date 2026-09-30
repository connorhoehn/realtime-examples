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

// The socket, swapped per test. The go-live ANNOUNCEMENT is the one send on
// this page nobody can re-try by hand, and `sendMessage` no-ops silently when
// the socket is not open — so whether the page checks this is the difference
// between a broadcast the room hears about and one it never does.
let gatewayConnection = 'connected';
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({
    send: vi.fn(),
    onMessage: () => () => {},
    connectionState: gatewayConnection,
    clientId: 'c1',
    currentChannel: 'general',
  }),
  useGatewayOptional: () => null,
  // Read receipts arrive over the socket; these suites mount the page without
  // one, and an unlisted export throws the moment the module is imported.
  useChatReadReceipts: () => ({
    receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false,
    markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn(),
  }),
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
  isMuted: () => false,
  useConversations: () => ({ patchConversation: vi.fn().mockResolvedValue(undefined), conversations: [], loading: false, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useChannelRecordings', () => ({
  useChannelRecordings: () => ({ recordings: [], loading: false }),
}));
// A STABLE send. The mock used to mint a fresh `vi.fn()` on every render, so
// "did the page post the announcement?" was unanswerable — the spy that
// received the call was thrown away before the assertion ran.
const chatSend = vi.fn();
vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: chatSend, loadHistory: vi.fn() }),
}));

// The call domain, which is also the BROADCAST domain: going live is joining
// the room's call, so everything the broadcaster's control claims is a
// reading of this session. Swapped per test.
const joinRoomBySlug = vi.fn();
// The room records themselves. `settings.audioOnly` is what joinRoomBySlug
// hands to openHangout, so it decides whether the broadcast has any picture —
// and until now the only way to find that out was to watch your own stream.
let rooms: Array<{ slug: string; name: string; settings: { audioOnly: boolean } }> = [];
let session = {
  inCall: false,
  phase: 'idle' as string,
  lobbyName: null as string | null,
  roomSlug: null as string | null,
  roomName: null as string | null,
  callId: null as string | null,
  participantCount: 0,
  inRoomNotOnCall: false,
};
vi.mock('../../providers/HangoutDomainProvider', () => ({
  useActiveSession: () => ({
    session,
    registerDockTarget: () => () => {},
    activeDockId: null,
    dockTo: vi.fn(),
  }),
  useHangoutDomainOptional: () => ({
    activeSession: session,
    joinRoomBySlug,
    inCallUserCalls: new Map(),
    hangoutRooms: { rooms },
    openHangout: vi.fn(),
    callUser: vi.fn(),
    callUsers: vi.fn(),
  }),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: () => <div data-testid="composer" />,
}));
vi.mock('../../components/social/useConversationComposer', () => ({ useConversationComposer: () => ({}) }));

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
  chatSend.mockReset();
  joinRoomBySlug.mockReset();
  gatewayConnection = 'connected';
  rooms = [];
  session = {
    inCall: false, phase: 'idle', lobbyName: null, roomSlug: null, roomName: null,
    callId: null, participantCount: 0, inRoomNotOnCall: false,
  };
});
afterEach(cleanup);

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MessagesPage />
    </MemoryRouter>,
  );

/**
 * Press Go live — which is now TWO deliberate acts, not one.
 *
 * The control opens a green room (self-view, mic/cam pre-flight) and nothing
 * is published or announced until the person confirms inside it. These tests
 * are about what happens once the decision is made, so they make it; the
 * property that the FIRST press does nothing on its own is asserted on its
 * own, below.
 */
const pressGoLive = async () => {
  fireEvent.click(await screen.findByTestId('room-go-live'));
  fireEvent.click(await screen.findByTestId('prejoin-join-button'));
};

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

/**
 * The other half, and the one nobody had looked at: the person BROADCASTING.
 *
 * Every assertion here is about a claim the control makes on their behalf.
 * Two of them are claims made to other people — the announcement is a message
 * posted in the channel under their name, and the transcript is permanent —
 * so "did we say it, and was it true when we said it?" is the whole subject.
 *
 * These deliberately assert only what the PAGE decides. The wording inside
 * GoLiveButton is pinned by its own tests in ui-components; asserting it from
 * here would just re-test the library through a dist the app has not repinned
 * yet.
 */
const live = (roomSlug: string, phase: string) => {
  session = {
    inCall: phase === 'active',
    phase,
    lobbyName: `room:${roomSlug}`,
    roomSlug,
    roomName: roomSlug,
    callId: 'call-1',
    participantCount: 1,
    inRoomNotOnCall: phase !== 'active',
  };
};

describe('starting a broadcast', () => {
  it('offers the control in a room and never in a DM', async () => {
    renderAt('/social/chat?channel=room:demo');
    expect(await screen.findByTestId('room-go-live')).toBeInTheDocument();

    cleanup();
    renderAt('/social/chat?dm=dev-frank');
    await waitFor(() => expect(screen.getByTestId('dm-thread-header')).toBeInTheDocument());
    // Two people, and you are both of them: there is no audience larger than
    // the set of speakers, so there is nothing to broadcast TO.
    expect(screen.queryByTestId('room-go-live')).toBeNull();
  });

  it('joins the room call on press', async () => {
    renderAt('/social/chat?channel=room:demo');
    await pressGoLive();
    expect(joinRoomBySlug).toHaveBeenCalledWith('demo');
  });

  // The press used to be the whole decision: one click took you from a resting
  // button to a camera, a publish and a public "🔴 … started a broadcast" in
  // the channel, with no way to see yourself first and nothing to back out of.
  // Verified in the browser 2026-09-08: 0 dialogs and 0 <video> elements after
  // the click. The green room makes the press reversible — and the property
  // worth pinning is that opening it COMMITS NOTHING.
  it('opens a green room and broadcasts nothing until it is confirmed', async () => {
    renderAt('/social/chat?channel=room:demo');
    fireEvent.click(await screen.findByTestId('room-go-live'));

    expect(await screen.findByTestId('go-live-prejoin-shell')).toBeInTheDocument();
    expect(joinRoomBySlug).not.toHaveBeenCalled();
    expect(chatSend).not.toHaveBeenCalled();
  });

  it('leaves no trace when the green room is dismissed', async () => {
    renderAt('/social/chat?channel=room:demo');
    fireEvent.click(await screen.findByTestId('room-go-live'));
    await screen.findByTestId('go-live-prejoin-shell');

    // "Back to rooms" became the green room's plain Cancel in the Teams-style
    // redesign — same escape hatch, named for what it does here.
    fireEvent.click(screen.getByTestId('prejoin-cancel'));

    await waitFor(() => expect(screen.queryByTestId('go-live-prejoin-shell')).toBeNull());
    expect(joinRoomBySlug).not.toHaveBeenCalled();
    expect(chatSend).not.toHaveBeenCalled();
    // And the control is offered again, rather than stuck mid-press.
    expect(screen.getByTestId('room-go-live')).toHaveAttribute('data-live', 'false');
  });

  // A room may be audio-only, and a laptop may have no camera at all. Gating
  // the press on camera permission — which is the shell's own default — would
  // be a worse control than the unconfirmed click it replaces.
  it('lets an audio broadcaster go live without a camera', async () => {
    renderAt('/social/chat?channel=room:demo');
    fireEvent.click(await screen.findByTestId('room-go-live'));
    expect(await screen.findByTestId('prejoin-join-button')).not.toBeDisabled();
  });

  // The gap between the click and being watchable is seconds of WHIP
  // negotiation. The control used to flip to "You are live" the instant a
  // session object existed — so the honest waiting state lasted one frame and
  // the pill claimed an audience that could not yet reach it.
  it('is not live while the call is still connecting', async () => {
    const { rerender } = renderAt('/social/chat?channel=room:demo');
    await pressGoLive();

    live('demo', 'connecting');
    rerender(
      <MemoryRouter initialEntries={['/social/chat?channel=room:demo']}>
        <MessagesPage />
      </MemoryRouter>,
    );
    const control = screen.getByTestId('room-go-live');
    expect(control).toHaveAttribute('data-live', 'false');
    // And not pressable again — a second press starts a second nothing.
    expect(control).toBeDisabled();
  });

  it('is live only once the session is actually active', async () => {
    const { rerender } = renderAt('/social/chat?channel=room:demo');
    await screen.findByTestId('room-go-live');

    live('demo', 'active');
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-bob', verified: true, loading: false, refresh: vi.fn() };
    rerender(
      <MemoryRouter initialEntries={['/social/chat?channel=room:demo']}>
        <MessagesPage />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('room-go-live')).toHaveAttribute('data-live', 'true');
  });
});

describe('announcing a broadcast', () => {
  // The announcement is permanent and it is posted under your name. Posting it
  // on the CLICK made it a prediction: a broadcast that never came up left
  // "press Watch to join the audience" in the transcript forever, pointing at
  // a black stage for everyone who believed it.
  it('says nothing until there is something to watch', async () => {
    const { rerender } = renderAt('/social/chat?channel=room:demo');
    await pressGoLive();
    expect(chatSend).not.toHaveBeenCalled();

    // The call is up — and that is still not enough. This is exactly the
    // LVS-down shape: a healthy call publishing no channel, so there is
    // nothing for a reader of the announcement to press Watch on.
    live('demo', 'active');
    rerender(
      <MemoryRouter initialEntries={['/social/chat?channel=room:demo']}>
        <MessagesPage />
      </MemoryRouter>,
    );
    expect(chatSend).not.toHaveBeenCalled();

    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-bob', verified: true, loading: false, refresh: vi.fn() };
    rerender(
      <MemoryRouter initialEntries={['/social/chat?channel=room:demo']}>
        <MessagesPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(chatSend).toHaveBeenCalledTimes(1));
    expect(chatSend.mock.calls[0][0]).toMatch(/started a broadcast in #demo/);
    expect(chatSend.mock.calls[0][1]).toMatchObject({ kind: 'broadcast', roomSlug: 'demo' });
  });

  // Intent, not just truth. Joining a room call the ordinary way publishes a
  // channel too — announcing off that alone would post a broadcast nobody
  // asked for, in a room where somebody only wanted to talk.
  it('never announces a call the user did not go live with', async () => {
    live('demo', 'active');
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-bob', verified: true, loading: false, refresh: vi.fn() };
    renderAt('/social/chat?channel=room:demo');

    await screen.findByTestId('room-go-live');
    await waitFor(() => expect(screen.getByTestId('room-go-live')).toHaveAttribute('data-live', 'true'));
    expect(chatSend).not.toHaveBeenCalled();
  });
});

describe('a broadcast that fails', () => {
  // `ended` is the phase a FAILED session lands in — the busy-camera and
  // denied-permission shape. It used to satisfy `phase !== 'idle'`, so the
  // pill said "You are live" over a call that had never come up, and the
  // spinner it replaced never came back.
  it('does not report a failed call as a live broadcast', async () => {
    const { rerender } = renderAt('/social/chat?channel=room:demo');
    await pressGoLive();

    live('demo', 'connecting');
    rerender(
      <MemoryRouter initialEntries={['/social/chat?channel=room:demo']}>
        <MessagesPage />
      </MemoryRouter>,
    );
    live('demo', 'ended');
    rerender(
      <MemoryRouter initialEntries={['/social/chat?channel=room:demo']}>
        <MessagesPage />
      </MemoryRouter>,
    );

    const control = screen.getByTestId('room-go-live');
    expect(control).toHaveAttribute('data-live', 'false');
    // Offered again, rather than stuck on "Going live…" — a spinner with no
    // terminating condition is a worse lie than an error.
    expect(control).not.toBeDisabled();
    // And nothing was said to the channel about a broadcast that never was.
    expect(chatSend).not.toHaveBeenCalled();
  });

  // Your own failure is not a broadcast.
  //
  // `liveChannels` folds in your own session's lobby, because a call you are
  // in alone appears in no gateway roster. It counted the `ended` phase too —
  // which is where a FAILED call lands, and the session keeps its lobby until
  // the call window is closed. So the room was badged Live in the rail and
  // captioned "Live now — a call is live here" directly above the error saying
  // the call ended before it started. The only witness that anything was on
  // was the failure itself.
  it('does not call the room live on the strength of your own failed call', async () => {
    live('demo', 'ended');
    renderAt('/social/chat?channel=room:demo');

    await screen.findByTestId('room-go-live');
    expect(screen.queryByTestId('watch-invite')).toBeNull();
  });

  // The same `phase !== 'idle'` bug on the audience side: a call that failed
  // for YOU used to keep suppressing this room's Watch invite, so a broadcast
  // somebody else was running became permanently invisible to you.
  it('gives the audience affordances back after a failed call', async () => {
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-frank', verified: true, loading: false, refresh: vi.fn() };
    live('demo', 'ended');
    renderAt('/social/chat?channel=room:demo');

    const invite = await screen.findByTestId('watch-invite');
    expect(invite).toHaveTextContent('Frank Davis is broadcasting.');
  });
});

/**
 * What the press is about to do, said before it is pressed.
 *
 * Both of these were discoverable only afterwards, and only from somebody
 * else's screen: a room whose settings say audio-only publishes no video
 * track, so the audience gets a mic glyph where a face should be; and going
 * live REPLACES whatever session is already open, so pressing this while
 * broadcasting in another room ends that broadcast and takes its audience
 * with it.
 *
 * `label` is the only lever the resting control exposes — its hint line is the
 * library's own text and `endHint` renders only once live — so that is where
 * the page has to say it.
 */
describe('what going live will cost', () => {
  it('says an audio-only room is audio-only, before anyone presses', async () => {
    rooms = [{ slug: 'demo', name: 'demo', settings: { audioOnly: true } }];
    renderAt('/social/chat?channel=room:demo');
    expect(await screen.findByTestId('room-go-live')).toHaveTextContent('audio only');
  });

  it('says nothing about the medium in a room that has video', async () => {
    rooms = [{ slug: 'demo', name: 'demo', settings: { audioOnly: false } }];
    renderAt('/social/chat?channel=room:demo');
    const control = await screen.findByTestId('room-go-live');
    expect(control).toHaveTextContent('Go live');
    expect(control).not.toHaveTextContent('audio only');
  });

  it('claims nothing when the room list has not arrived', async () => {
    // A list that has not loaded is not evidence of a video room. Read
    // positively — only a record actually in hand makes this claim.
    renderAt('/social/chat?channel=room:demo');
    expect(await screen.findByTestId('room-go-live')).not.toHaveTextContent('audio only');
  });

  it('says the press will move a broadcast that is running elsewhere', async () => {
    // One hangout state: openHangout overwrites it, so this is a switch, not a
    // second broadcast. The library's resting hint says only "Starts a
    // broadcast in #demo", which is true and leaves out the part that costs
    // somebody else their audience.
    live('other-room', 'active');
    renderAt('/social/chat?channel=room:demo');
    expect(await screen.findByTestId('room-go-live'))
      .toHaveTextContent('Switch to broadcasting here');
  });

  it('says it for a plain call too, which is replaced the same way', async () => {
    session = {
      inCall: true, phase: 'active', lobbyName: 'dm:dev-bob:dev-frank',
      roomSlug: null, roomName: null, callId: 'call-1', participantCount: 2,
      inRoomNotOnCall: false,
    };
    renderAt('/social/chat?channel=room:demo');
    expect(await screen.findByTestId('room-go-live'))
      .toHaveTextContent('Switch to broadcasting here');
  });
});

/**
 * The announcement across a dropped socket.
 *
 * `sendMessage` no-ops when the socket is not OPEN (useWebSocket.ts), so
 * announcing at that moment cleared the intent, emitted nothing, and left a
 * live broadcast the room was never told about — while the broadcaster's own
 * control read "You are live". There is no retry and no error: the failure is
 * a message that simply never exists.
 */
describe('announcing across a reconnect', () => {
  const at = (path: string, rerender: (ui: React.ReactElement) => void) =>
    rerender(
      <MemoryRouter initialEntries={[path]}>
        <MessagesPage />
      </MemoryRouter>,
    );

  it('holds the announcement while the socket is down and posts it on reconnect', async () => {
    const path = '/social/chat?channel=room:demo';
    const { rerender } = renderAt(path);
    await pressGoLive();

    // The stream comes up during the outage — the one window where the old
    // code spent the intent on a send that went nowhere.
    gatewayConnection = 'reconnecting';
    live('demo', 'active');
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-bob', verified: true, loading: false, refresh: vi.fn() };
    at(path, rerender);
    expect(chatSend).not.toHaveBeenCalled();

    gatewayConnection = 'connected';
    at(path, rerender);
    await waitFor(() => expect(chatSend).toHaveBeenCalledTimes(1));
    expect(chatSend.mock.calls[0][0]).toMatch(/started a broadcast in #demo/);
  });

  it('still posts exactly once when the socket never drops', async () => {
    const path = '/social/chat?channel=room:demo';
    const { rerender } = renderAt(path);
    await pressGoLive();

    live('demo', 'active');
    watchable = { channelArn: 'arn:ch-1', startedBy: 'dev-bob', verified: true, loading: false, refresh: vi.fn() };
    at(path, rerender);
    await waitFor(() => expect(chatSend).toHaveBeenCalledTimes(1));

    at(path, rerender);
    expect(chatSend).toHaveBeenCalledTimes(1);
  });
});
