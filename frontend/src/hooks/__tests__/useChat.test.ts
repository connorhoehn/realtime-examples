// frontend/src/hooks/__tests__/useChat.test.tsx
//
// useChat is now an ADAPTER over the @connorhoehn/realtime-modules library
// useChat: the library hook (via GatewayContext) supplies the protocol-correct
// messages (join/leave/send + history/message parsing), and the adapter maps
// them onto the in-tree ChatMessage surface ({ content, displayName, avatarUrl })
// and layers gateway extras — outbound metadata, dedup-by-id, reconnect re-join.
//
// The adapter reads the library hook off GatewayContext, so renderHook wraps in
// a GatewayContext.Provider whose send/onMessage route to the same mocks the
// adapter receives via props. Inbound chat frames use the REAL gateway wire
// shapes (verified against the installed ChatService in realtime-modules 0.15.1):
// every messageData carries id + clientId + channel + message + timestamp; the
// library parser requires id + channel (which the gateway always stamps).

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { GatewayContext } from '@connorhoehn/realtime-modules/client';
import type { GatewayContextValue } from '@connorhoehn/realtime-modules/client';
import type { ConnectionState, GatewayMessage } from '../../types/gateway';
import { useChat } from '../useChat';

type MessageHandler = (msg: GatewayMessage) => void;

function makeChatHarness(overrides: {
  connectionState?: ConnectionState;
  currentChannel?: string;
  displayName?: string;
  avatarUrl?: string;
  sendMessageMock?: ReturnType<typeof vi.fn>;
} = {}) {
  const sendMessage = (overrides.sendMessageMock ?? vi.fn()) as unknown as ((msg: Record<string, unknown>) => void) & ReturnType<typeof vi.fn>;
  const handlers: MessageHandler[] = [];

  const onMessage = (handler: MessageHandler) => {
    handlers.push(handler);
    return () => {
      const idx = handlers.indexOf(handler);
      if (idx !== -1) handlers.splice(idx, 1);
    };
  };

  const dispatch = (msg: GatewayMessage) => handlers.slice().forEach((h) => h(msg));

  const connectionState = overrides.connectionState ?? ('connected' as ConnectionState);
  const currentChannel = overrides.currentChannel ?? 'general';

  const ctx: GatewayContextValue = {
    connectionState,
    lastError: null,
    sessionToken: null,
    clientId: null,
    currentChannel,
    switchChannel: vi.fn() as unknown as (c: string) => void,
    sendMessage,
    disconnect: vi.fn() as unknown as () => void,
    reconnect: vi.fn() as unknown as () => void,
    send: sendMessage,
    subscribe: vi.fn() as unknown as (ch: string) => void,
    unsubscribe: vi.fn() as unknown as (ch: string) => void,
    publish: vi.fn() as unknown as (ch: string, frame: Record<string, unknown>) => void,
    onMessage,
  };

  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(GatewayContext.Provider, { value: ctx }, children);

  const opts = {
    sendMessage,
    onMessage,
    connectionState,
    currentChannel,
    displayName: overrides.displayName ?? 'tester',
    avatarUrl: overrides.avatarUrl,
  };

  return { sendMessage, onMessage, dispatch, connectionState, currentChannel, wrapper, opts };
}

/** A gateway chat messageData on the wire (id + channel always stamped). */
function msg(id: string, clientId: string, channel: string, message: string, timestamp: string, metadata?: Record<string, unknown>) {
  return { id, clientId, channel, message, timestamp, ...(metadata ? { metadata } : {}) };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useChat (adapter over library useChat)', () => {
  describe('join on connect', () => {
    it('sends join when connected and channel is set (library hook)', () => {
      const h = makeChatHarness();
      renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'chat', action: 'join', channel: 'general' }),
      );
    });
  });

  describe('history — initial load', () => {
    it('maps wire `message` → content (chronological)', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({
          type: 'chat',
          action: 'history',
          channel: 'general',
          messages: [msg('1', 'a', 'general', 'hi', 'T1'), msg('2', 'b', 'general', 'hello', 'T2')],
        } as unknown as GatewayMessage);
      });

      expect(result.current.messages).toHaveLength(2);
      expect(result.current.messages[0].clientId).toBe('a');
      expect(result.current.messages[0].content).toBe('hi');
      expect(result.current.messages[0].timestamp).toBe('T1');
      expect(result.current.messages[1].content).toBe('hello');
    });

    it('empty history → empty messages', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({ type: 'chat', action: 'history', channel: 'general', messages: [] } as unknown as GatewayMessage);
      });

      expect(result.current.messages).toHaveLength(0);
    });
  });

  describe('real-time receive', () => {
    it('appends a broadcast message (nested under `message`)', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({ type: 'chat', action: 'history', channel: 'general', messages: [msg('1', 'a', 'general', 'hi', 'T1')] } as unknown as GatewayMessage);
      });
      act(() => {
        h.dispatch({ type: 'chat', action: 'message', channel: 'general', message: msg('2', 'b', 'general', 'hey', 'T2') } as unknown as GatewayMessage);
      });

      expect(result.current.messages).toHaveLength(2);
      expect(result.current.messages[1].content).toBe('hey');
      expect(result.current.messages[1].clientId).toBe('b');
    });

    it('ignores a message for a different channel', () => {
      const h = makeChatHarness({ currentChannel: 'general' });
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({ type: 'chat', action: 'message', channel: 'other-channel', message: msg('9', 'x', 'other-channel', 'nope', 'T1') } as unknown as GatewayMessage);
      });

      expect(result.current.messages).toHaveLength(0);
    });

    it('dedups a re-delivered message by id (gateway extra)', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({ type: 'chat', action: 'message', channel: 'general', message: msg('dup', 'a', 'general', 'once', 'T1') } as unknown as GatewayMessage);
      });
      act(() => {
        h.dispatch({ type: 'chat', action: 'message', channel: 'general', message: msg('dup', 'a', 'general', 'once', 'T1') } as unknown as GatewayMessage);
      });

      expect(result.current.messages).toHaveLength(1);
    });
  });

  describe('send()', () => {
    it('emits a chat send frame with the message', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      act(() => { result.current.send('hello'); });

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'chat', action: 'send', channel: 'general', message: 'hello' }),
      );
    });

    it('emits even with empty string content', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      act(() => { result.current.send(''); });

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'chat', action: 'send', message: '' }),
      );
    });
  });

  describe('reconnect re-join (gateway extra)', () => {
    it('re-issues join when the connection flips back to connected', () => {
      const h0 = makeChatHarness({ currentChannel: 'general' });
      const sendMessage = h0.sendMessage as ReturnType<typeof vi.fn>;

      const { rerender } = renderHook(
        ({ connectionState }: { connectionState: ConnectionState }) =>
          useChat({ ...h0.opts, connectionState }),
        { initialProps: { connectionState: 'connected' as ConnectionState }, wrapper: h0.wrapper },
      );

      sendMessage.mockClear();
      rerender({ connectionState: 'disconnected' });
      rerender({ connectionState: 'connected' });

      const rejoin = sendMessage.mock.calls
        .map((c: unknown[]) => c[0] as Record<string, unknown>)
        .find((c) => c.action === 'join' && c.channel === 'general');
      expect(rejoin).toBeDefined();
    });
  });

  describe('outbox — sends made while the socket is down', () => {
    // The gateway bridge drops a frame handed to it with no open socket, and
    // the composer has already cleared itself by then: the words were gone
    // with nothing anywhere saying so. These pin the three facts that make
    // holding them worth anything — nothing is lost, nothing is duplicated,
    // and nothing goes out before the channel can accept it.

    function offlineHarness() {
      const h = makeChatHarness({ currentChannel: 'chat:dm:a:b' });
      const sendMessage = h.sendMessage as ReturnType<typeof vi.fn>;
      const view = renderHook(
        ({ connectionState }: { connectionState: ConnectionState }) =>
          useChat({ ...h.opts, connectionState }),
        { initialProps: { connectionState: 'connected' as ConnectionState }, wrapper: h.wrapper },
      );
      return { h, sendMessage, ...view };
    }

    const sends = (m: ReturnType<typeof vi.fn>) => m.mock.calls
      .map((c: unknown[]) => c[0] as Record<string, unknown>)
      .filter((c) => c.action === 'send');

    it('holds the message instead of dropping it, and says how many', () => {
      const { sendMessage, result, rerender } = offlineHarness();
      rerender({ connectionState: 'disconnected' });
      sendMessage.mockClear();

      act(() => { result.current.send('written in the dark'); });

      expect(sends(sendMessage)).toHaveLength(0);
      expect(result.current.pendingCount).toBe(1);
    });

    it('does NOT flush on the connection alone — it waits for the join', () => {
      // The gateway refuses a send from a client that has not joined
      // ("You must join the channel before sending messages"), and the state
      // flaps connected → connecting → connected on a real reconnect. Keying
      // the flush on the connection emptied the queue into a socket that was
      // already going away: verified in the browser, the queue drained and
      // NOTHING reached the wire — the exact bug the outbox exists to remove,
      // reintroduced one layer down.
      const { h, sendMessage, result, rerender } = offlineHarness();
      rerender({ connectionState: 'disconnected' });
      act(() => { result.current.send('written in the dark'); });
      sendMessage.mockClear();

      rerender({ connectionState: 'connected' });
      expect(sends(sendMessage)).toHaveLength(0);
      expect(result.current.pendingCount).toBe(1);

      act(() => { h.dispatch({ type: 'chat', action: 'joined', channel: 'chat:dm:a:b' } as never); });
      expect(sends(sendMessage).map((c) => c.message)).toEqual(['written in the dark']);
      expect(result.current.pendingCount).toBe(0);
    });

    it('sends each held message exactly once, in order, once joined', () => {
      const h = makeChatHarness({ currentChannel: 'chat:dm:a:b' });
      const sendMessage = h.sendMessage as ReturnType<typeof vi.fn>;
      const { result, rerender } = renderHook(
        ({ connectionState }: { connectionState: ConnectionState }) =>
          useChat({ ...h.opts, connectionState }),
        { initialProps: { connectionState: 'connected' as ConnectionState }, wrapper: h.wrapper },
      );
      rerender({ connectionState: 'disconnected' });
      act(() => { result.current.send('one'); result.current.send('two'); });
      expect(result.current.pendingCount).toBe(2);

      sendMessage.mockClear();
      rerender({ connectionState: 'connected' });
      // Two joined frames, because a flapping socket produces them — the
      // second must not resend anything.
      act(() => {
        h.dispatch({ type: 'chat', action: 'joined', channel: 'chat:dm:a:b' } as never);
        h.dispatch({ type: 'chat', action: 'joined', channel: 'chat:dm:a:b' } as never);
      });

      expect(sends(sendMessage).map((c) => c.message)).toEqual(['one', 'two']);
      expect(result.current.pendingCount).toBe(0);
    });

    it('holds a message for the channel it was written in', () => {
      const h = makeChatHarness({ currentChannel: 'chat:dm:a:b' });
      const sendMessage = h.sendMessage as ReturnType<typeof vi.fn>;
      const { result, rerender } = renderHook(
        ({ connectionState }: { connectionState: ConnectionState }) =>
          useChat({ ...h.opts, connectionState }),
        { initialProps: { connectionState: 'connected' as ConnectionState }, wrapper: h.wrapper },
      );
      rerender({ connectionState: 'disconnected' });
      act(() => { result.current.send('for a:b'); });
      sendMessage.mockClear();
      rerender({ connectionState: 'connected' });

      // Somewhere else came back first. It must not collect this message.
      act(() => { h.dispatch({ type: 'chat', action: 'joined', channel: 'general' } as never); });
      expect(sends(sendMessage)).toHaveLength(0);
      expect(result.current.pendingCount).toBe(1);

      act(() => { h.dispatch({ type: 'chat', action: 'joined', channel: 'chat:dm:a:b' } as never); });
      expect(sends(sendMessage).map((c) => c.channel)).toEqual(['chat:dm:a:b']);
    });
  });

  describe('leave on unmount', () => {
    it('sends leave when the hook unmounts (library hook)', () => {
      const h = makeChatHarness();
      const { unmount } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      unmount();

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'chat', action: 'leave', channel: 'general' }),
      );
    });
  });

  describe('avatarUrl plumbing', () => {
    it('surfaces avatarUrl from history metadata onto ChatMessage', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({
          type: 'chat',
          action: 'history',
          channel: 'general',
          messages: [
            msg('1', 'a', 'general', 'hi', 'T1', { displayName: 'Ada', avatarUrl: 'https://cdn/a.png' }),
            msg('2', 'b', 'general', 'ho', 'T2', { displayName: 'Bo' }),
          ],
        } as unknown as GatewayMessage);
      });

      expect(result.current.messages[0].avatarUrl).toBe('https://cdn/a.png');
      expect(result.current.messages[0].displayName).toBe('Ada');
      expect(result.current.messages[1].avatarUrl).toBeUndefined();
    });

    it('surfaces avatarUrl from real-time message metadata', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({ type: 'chat', action: 'message', channel: 'general', message: msg('3', 'c', 'general', 'pic', 'T3', { displayName: 'Ci', avatarUrl: 'https://cdn/c.png' }) } as unknown as GatewayMessage);
      });

      expect(result.current.messages[0].avatarUrl).toBe('https://cdn/c.png');
    });

    it('attaches metadata.avatarUrl + displayName to outgoing send when set', () => {
      const h = makeChatHarness({ avatarUrl: 'https://cdn/me.png' });
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      act(() => { result.current.send('hello'); });

      const sendCall = (h.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0] as Record<string, unknown>;
      const meta = sendCall.metadata as { displayName?: string; avatarUrl?: string };
      expect(meta.avatarUrl).toBe('https://cdn/me.png');
      expect(meta.displayName).toBe('tester');
    });

    it('omits metadata.avatarUrl when no avatarUrl option provided', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      act(() => { result.current.send('hi'); });

      const sendCall = (h.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0] as Record<string, unknown>;
      const meta = sendCall.metadata as { displayName?: string; avatarUrl?: string };
      expect(meta.avatarUrl).toBeUndefined();
      expect(meta.displayName).toBe('tester');
    });
  });

  describe('return shape', () => {
    it('returns messages array and send function', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      expect(Array.isArray(result.current.messages)).toBe(true);
      expect(typeof result.current.send).toBe('function');
    });

    it('starts with empty messages array', () => {
      const h = makeChatHarness();
      const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });

      expect(result.current.messages).toHaveLength(0);
    });
  });
});

describe('edit and delete your own message', () => {
  it('sends chat/edit and chat/delete for the current channel', () => {
    const h = makeChatHarness({ currentChannel: 'room:design' });
    const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });
    act(() => result.current.editMessage('m1', '  fixed text  '));
    expect(h.sendMessage).toHaveBeenCalledWith({ service: 'chat', action: 'edit', channel: 'room:design', messageId: 'm1', message: 'fixed text', metadata: { html: '<p>fixed text</p>' } });
    act(() => result.current.deleteMessage('m1'));
    expect(h.sendMessage).toHaveBeenCalledWith({ service: 'chat', action: 'delete', channel: 'room:design', messageId: 'm1' });
  });

  it('refuses an empty edit', () => {
    const h = makeChatHarness();
    const { result } = renderHook(() => useChat(h.opts), { wrapper: h.wrapper });
    const before = h.sendMessage.mock.calls.length;
    act(() => result.current.editMessage('m1', '   '));
    expect(h.sendMessage.mock.calls.length).toBe(before);
  });
});
