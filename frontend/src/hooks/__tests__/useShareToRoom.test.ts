// frontend/src/hooks/__tests__/useShareToRoom.test.ts
//
// The socket is mocked, never opened: these tests pin the FRAMES the hook puts
// on the wire and what it does with the gateway's answer. The four behaviours
// below are the ones that decide whether a share is real or theatre.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { GatewayMessage } from '../../types/gateway';
import { NO_ACTIVE_SESSION } from '../../contexts/activeSession';
import type { ActiveSession } from '../../contexts/activeSession';

// ---------------------------------------------------------------------------
// Mocked collaborators — the session (another lane owns it) and the socket.
// vi.hoisted so the mock factories, which are hoisted above imports, can see
// the shared mutable state.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => {
  const state: {
    session: ActiveSession;
    connectionState: string;
    sendMessage: ReturnType<typeof vi.fn>;
    handlers: ((msg: GatewayMessage) => void)[];
  } = {
    session: {
      inCall: false,
      phase: 'idle',
      lobbyName: null,
      roomSlug: null,
      roomName: null,
      callId: null,
      participantCount: 0,
      inRoomNotOnCall: false,
    },
    connectionState: 'connected',
    sendMessage: vi.fn(),
    handlers: [],
  };
  return { state };
});

vi.mock('../../providers/HangoutDomainProvider', () => ({
  useActiveSession: () => ({
    session: h.state.session,
    registerDockTarget: () => () => {},
    activeDockId: null,
    dockTo: () => {},
  }),
}));

vi.mock('../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({
    sendMessage: h.state.sendMessage,
    onMessage: (handler: (msg: GatewayMessage) => void) => {
      h.state.handlers.push(handler);
      return () => {
        const i = h.state.handlers.indexOf(handler);
        if (i !== -1) h.state.handlers.splice(i, 1);
      };
    },
    connectionState: h.state.connectionState,
  }),
}));

import { useShareToRoom, roomFeedChannel } from '../useShareToRoom';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DOC = { id: 'doc-42', title: 'Q3 Launch Plan', url: '/documents/doc-42' };

function inRoom(overrides: Partial<ActiveSession> = {}) {
  h.state.session = {
    ...NO_ACTIVE_SESSION,
    roomSlug: 'design',
    roomName: 'Design',
    inRoomNotOnCall: true,
    ...overrides,
  };
}

/** The `{service:'chat', action:'send'}` frames the hook actually emitted. */
function sendFrames() {
  return h.state.sendMessage.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((f) => f.service === 'chat' && f.action === 'send');
}

/**
 * Replay the gateway's `chat/joined` ack.
 *
 * Load-bearing, not ceremony: joining is async and the gateway rejects a send
 * on a channel it has not yet acked, so the hook holds the share until this
 * arrives. Tests that skipped it were asserting a send that a real gateway
 * would have refused.
 */
function joinAck(channel: string) {
  h.state.handlers.forEach((fn) =>
    fn({ type: 'chat', action: 'joined', channel } as unknown as GatewayMessage),
  );
}

/** Replay the gateway's echo of a frame we sent, which is the hook's receipt. */
function echo(frame: Record<string, unknown>) {
  const msg: GatewayMessage = {
    type: 'chat',
    action: 'message',
    channel: frame.channel as string,
    message: {
      id: 'srv-1',
      clientId: 'me',
      channel: frame.channel,
      message: frame.message,
      metadata: frame.metadata,
      timestamp: new Date().toISOString(),
    },
  };
  h.state.handlers.forEach((fn) => fn(msg));
}

beforeEach(() => {
  h.state.session = { ...NO_ACTIVE_SESSION };
  h.state.connectionState = 'connected';
  h.state.sendMessage = vi.fn();
  h.state.handlers = [];
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useShareToRoom', () => {
  // Sharing needs a live socket, not a room. Requiring a room hid the control
  // in exactly the case a destination picker exists to solve: you are reading
  // a document and want to send it to a channel you are not currently sitting
  // in.
  it('can share outside a room, with no room to name', () => {
    const { result } = renderHook(() => useShareToRoom());

    expect(result.current.canShare).toBe(true);
    expect(result.current.roomName).toBeNull();
  });

  it('refuses when there is no destination and no room to fall back on', async () => {
    const { result } = renderHook(() => useShareToRoom());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.share({ id: 'd1', title: 'Doc', url: '/documents/d1' });
    });

    expect(ok).toBe(false);
    expect(result.current.error).toMatch(/pick somewhere/i);
  });

  it('canShare is true in a room and names it', () => {
    inRoom();
    const { result } = renderHook(() => useShareToRoom());

    expect(result.current.canShare).toBe(true);
    expect(result.current.roomName).toBe('Design');
  });

  // The point of the picker: a document goes where the person sending it says
  // it goes, which is usually not the room they happen to be sitting in.
  it('sends to an explicitly chosen conversation', async () => {
    inRoom(); // in a room, and deliberately sharing somewhere else
    const { result } = renderHook(() => useShareToRoom());

    act(() => { void result.current.share(DOC, { channel: 'chat:dm:alice:bob' }); });

    expect(h.state.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ service: 'chat', action: 'join', channel: 'chat:dm:alice:bob' }),
    );
    act(() => { joinAck('chat:dm:alice:bob'); });

    const frames = sendFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0].channel).toBe('chat:dm:alice:bob');
    // The room's own feed is untouched — sharing elsewhere must not also post
    // into wherever you were standing.
    expect(frames.some((f) => f.channel === roomFeedChannel('room:design'))).toBe(false);
  });

  it('shares to a plain channel with no room in play at all', async () => {
    const { result } = renderHook(() => useShareToRoom());

    act(() => { void result.current.share(DOC, { channel: 'general' }); });
    act(() => { joinAck('general'); });

    const frames = sendFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0].channel).toBe('general');
  });

  it('posts exactly one chat message carrying the title and a reopening link', async () => {
    inRoom();
    const { result } = renderHook(() => useShareToRoom());

    let pending!: Promise<boolean>;
    act(() => { pending = result.current.share(DOC); });

    // Joined FIRST, and nothing sent until the gateway acks it.
    expect(h.state.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ service: 'chat', action: 'join', channel: roomFeedChannel('room:design') }),
    );
    expect(sendFrames()).toHaveLength(0);

    act(() => { joinAck(roomFeedChannel('room:design')); });

    const frames = sendFrames();
    expect(frames).toHaveLength(1);
    const frame = frames[0];
    expect(frame.channel).toBe(roomFeedChannel('room:design'));

    // The card names the document, and the link is absolute so it reopens
    // from anywhere the thread is read.
    expect(frame.message).toContain('Q3 Launch Plan');
    expect(frame.message).toContain('/documents/doc-42');
    const meta = frame.metadata as { share: { kind: string; id: string; title: string; url: string } };
    expect(meta.share).toMatchObject({ kind: 'document', id: 'doc-42', title: 'Q3 Launch Plan' });
    expect(meta.share.url).toMatch(/^https?:\/\/.+\/documents\/doc-42$/);

    await act(async () => {
      echo(frame);
      await expect(pending).resolves.toBe(true);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.sharing).toBe(false);
  });

  it('a second click while the first is in flight does not post again', async () => {
    inRoom();
    const { result } = renderHook(() => useShareToRoom());

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.share(DOC);
      second = result.current.share(DOC);
    });

    act(() => { joinAck(roomFeedChannel('room:design')); });

    expect(sendFrames()).toHaveLength(1);
    await expect(second).resolves.toBe(false);

    await act(async () => {
      echo(sendFrames()[0]);
      await expect(first).resolves.toBe(true);
    });
  });

  it('surfaces a transport failure in error instead of throwing', async () => {
    inRoom();
    const { result } = renderHook(() => useShareToRoom());

    let pending!: Promise<boolean>;
    act(() => { pending = result.current.share(DOC); });

    await act(async () => {
      h.state.handlers.forEach((fn) =>
        fn({
          type: 'error',
          service: 'chat',
          error: { code: 'SERVICE_INTERNAL_ERROR', message: 'chat unavailable', timestamp: '' },
        } as GatewayMessage),
      );
      await expect(pending).resolves.toBe(false);
    });

    expect(result.current.error).toBe('chat unavailable');
    expect(result.current.sharing).toBe(false);
  });

  it('a send that cannot reach the socket fails loudly rather than silently', async () => {
    inRoom();
    h.state.sendMessage = vi.fn(() => { throw new Error('socket closed'); });
    const { result } = renderHook(() => useShareToRoom());

    await act(async () => {
      await expect(result.current.share(DOC)).resolves.toBe(false);
    });

    expect(result.current.error).toBe('socket closed');
  });
});

describe('roomFeedChannel — where a share lands', () => {
  // A room has a durable conversation of its own, and that is where a shared
  // document belongs. Sending it to the in-call thread filed it somewhere
  // that empties when the call ends.
  it('sends a room share to the room conversation', () => {
    expect(roomFeedChannel('room:asdf')).toBe('room:asdf');
  });

  // A DM call has no conversation but the call's, so nothing changes there.
  it('still uses the in-call thread for a lobby that is not a room', () => {
    expect(roomFeedChannel('dm:a:b')).toBe('chat:call:dm:a:b');
  });

  it('keeps the hash fallback for a name too long to be a channel', () => {
    const long = `x${'y'.repeat(200)}`;
    const out = roomFeedChannel(long);
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out.startsWith('chat:call:')).toBe(true);
  });
});

describe('waiting for the join', () => {
  // The gateway rejects a send on a channel it has not acked. This was
  // invisible while shares went to the in-call thread, which the call had
  // already joined; pointing them at the room's own conversation surfaced it
  // as "You must join the channel before sending messages".
  it('sends nothing until the gateway acks the join', () => {
    inRoom();
    const { result } = renderHook(() => useShareToRoom());
    act(() => { void result.current.share(DOC); });
    expect(sendFrames()).toHaveLength(0);
  });

  it('ignores an ack for a different channel', () => {
    inRoom();
    const { result } = renderHook(() => useShareToRoom());
    act(() => { void result.current.share(DOC); });
    act(() => { joinAck('some:other:channel'); });
    expect(sendFrames()).toHaveLength(0);
  });
});
