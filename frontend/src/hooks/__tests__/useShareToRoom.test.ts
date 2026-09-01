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
  it('canShare is false when there is no room, so the caller can hide the action', () => {
    const { result } = renderHook(() => useShareToRoom());

    expect(result.current.canShare).toBe(false);
    expect(result.current.roomName).toBeNull();
  });

  it('canShare is true in a room and names it', () => {
    inRoom();
    const { result } = renderHook(() => useShareToRoom());

    expect(result.current.canShare).toBe(true);
    expect(result.current.roomName).toBe('Design');
  });

  it('posts exactly one chat message carrying the title and a reopening link', async () => {
    inRoom();
    const { result } = renderHook(() => useShareToRoom());

    let pending!: Promise<boolean>;
    act(() => { pending = result.current.share(DOC); });

    const frames = sendFrames();
    expect(frames).toHaveLength(1);
    const frame = frames[0];

    // Joined before sending — the gateway rejects a send on an unjoined channel.
    expect(h.state.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ service: 'chat', action: 'join', channel: roomFeedChannel('room:design') }),
    );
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
