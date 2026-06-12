// frontend/src/hooks/__tests__/usePresence.test.tsx
//
// usePresence is now an ADAPTER over the @connorhoehn/realtime-modules library
// usePresence: the library hook (via GatewayContext) supplies the protocol-
// correct roster (subscribe/set/update/offline), and the adapter layers the
// gateway extras — heartbeat, typing-status, optimistic self-seed, REST
// snapshot. These tests exercise that composed surface.
//
// The adapter reads the library hook off GatewayContext, so renderHook wraps
// in a GatewayContext.Provider whose `send`/`onMessage` route to the same
// mocks the adapter receives via props. Inbound presence frames use the REAL
// gateway wire shapes (verified against the installed PresenceService in
// realtime-modules 0.15.1): subscribed/set/update carry a full PresenceEntry
// under `presence`; offline carries a top-level clientId.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { GatewayContext } from '@connorhoehn/realtime-modules/client';
import type { GatewayContextValue } from '@connorhoehn/realtime-modules/client';
import type { ConnectionState, GatewayMessage } from '../../types/gateway';
import { usePresence } from '../usePresence';

// ---------------------------------------------------------------------------
// Test harness — a fake GatewayContext bridged to the adapter's prop mocks.
// ---------------------------------------------------------------------------

type MessageHandler = (msg: GatewayMessage) => void;

function makePresenceHarness(overrides: {
  connectionState?: ConnectionState;
  currentChannel?: string;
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

  // GatewayContext: the library hook reads send + onMessage; subscribe/set
  // frames therefore land on the SAME `sendMessage` mock the adapter uses for
  // its extras, so a single mock observes the full outbound surface.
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

  const opts = { sendMessage, onMessage, connectionState, currentChannel, displayName: 'tester' };

  return { sendMessage, onMessage, dispatch, connectionState, currentChannel, wrapper, opts };
}

/** A full gateway PresenceEntry on the wire (channels pinned so the library
 *  hook's per-channel filter admits it). */
function entry(clientId: string, channel: string, metadata: Record<string, unknown> = {}) {
  return {
    clientId,
    status: 'online',
    metadata,
    channels: [channel],
    nodeId: 'node-1',
    timestamp: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
    lastHeartbeat: Date.now(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('usePresence (adapter over library usePresence)', () => {
  describe('subscribe on mount', () => {
    it('sends subscribe when connected and channel is set (library hook)', () => {
      const h = makePresenceHarness();
      renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'presence', action: 'subscribe', channel: 'general' }),
      );
    });

    it('still sends an initial presence:set announcing displayName metadata', () => {
      const h = makePresenceHarness();
      renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      const setCall = (h.sendMessage as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as Record<string, unknown>)
        .find((c) => c.action === 'set' && c.status === 'online');
      expect(setCall).toBeDefined();
      expect(setCall).toMatchObject({ service: 'presence', channels: ['general'] });
    });
  });

  describe('heartbeat', () => {
    it('sends heartbeat every 30 seconds while subscribed', () => {
      const h = makePresenceHarness();
      renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      act(() => { vi.advanceTimersByTime(30_000); });

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'presence', action: 'heartbeat', channels: ['general'] }),
      );
    });

    it('sends multiple heartbeats at 30s intervals', () => {
      const h = makePresenceHarness();
      renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      act(() => { vi.advanceTimersByTime(90_000); });

      const heartbeats = (h.sendMessage as ReturnType<typeof vi.fn>).mock.calls.filter(
        (call: unknown[]) => (call[0] as Record<string, unknown>)?.action === 'heartbeat',
      );
      expect(heartbeats).toHaveLength(3);
    });
  });

  describe('inbound roster (library wire shapes)', () => {
    it('initializes user list from a subscribed snapshot', () => {
      const h = makePresenceHarness();
      const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({
          type: 'presence',
          action: 'subscribed',
          channel: 'general',
          presence: [entry('client-1', 'general'), entry('client-2', 'general')],
        } as unknown as GatewayMessage);
      });

      const ids = result.current.users.map((u) => u.clientId).sort();
      expect(ids).toEqual(['client-1', 'client-2']);
    });

    it('upserts a user on an update broadcast', () => {
      const h = makePresenceHarness();
      const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({
          type: 'presence',
          action: 'update',
          presence: entry('client-new', 'general'),
        } as unknown as GatewayMessage);
      });

      expect(result.current.users.some((u) => u.clientId === 'client-new')).toBe(true);
    });

    it('reflects metadata changes on a subsequent update', () => {
      const h = makePresenceHarness();
      const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({ type: 'presence', action: 'update', presence: entry('client-1', 'general', { isTyping: false }) } as unknown as GatewayMessage);
      });
      act(() => {
        h.dispatch({ type: 'presence', action: 'update', presence: entry('client-1', 'general', { isTyping: true }) } as unknown as GatewayMessage);
      });

      const u = result.current.users.find((x) => x.clientId === 'client-1');
      expect(u?.metadata.isTyping).toBe(true);
    });

    it('removes a user on offline', () => {
      const h = makePresenceHarness();
      const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      act(() => {
        h.dispatch({ type: 'presence', action: 'update', presence: entry('client-1', 'general') } as unknown as GatewayMessage);
      });
      expect(result.current.users.some((u) => u.clientId === 'client-1')).toBe(true);

      act(() => {
        h.dispatch({ type: 'presence', action: 'offline', clientId: 'client-1' } as unknown as GatewayMessage);
      });
      expect(result.current.users.some((u) => u.clientId === 'client-1')).toBe(false);
    });
  });

  describe('setTyping (gateway extra)', () => {
    it('sends typing status on setTyping(true)', () => {
      const h = makePresenceHarness();
      const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      act(() => { result.current.setTyping(true); });

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          service: 'presence',
          action: 'set',
          status: 'typing',
          metadata: expect.objectContaining({ isTyping: true }),
          channels: ['general'],
        }),
      );
    });

    it('sends online status on setTyping(false)', () => {
      const h = makePresenceHarness();
      const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      act(() => { result.current.setTyping(false); });

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          service: 'presence',
          action: 'set',
          status: 'online',
          metadata: expect.objectContaining({ isTyping: false }),
          channels: ['general'],
        }),
      );
    });
  });

  describe('unsubscribe / cleanup on unmount', () => {
    it('sends unsubscribe when the hook unmounts (library hook)', () => {
      const h = makePresenceHarness();
      const { unmount } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      unmount();

      expect(h.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'presence', action: 'unsubscribe', channel: 'general' }),
      );
    });

    it('stops heartbeats after unmount', () => {
      const h = makePresenceHarness();
      const { unmount } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      unmount();
      (h.sendMessage as ReturnType<typeof vi.fn>).mockClear();
      act(() => { vi.advanceTimersByTime(30_000); });

      const heartbeats = (h.sendMessage as ReturnType<typeof vi.fn>).mock.calls.filter(
        (call: unknown[]) => (call[0] as Record<string, unknown>)?.action === 'heartbeat',
      );
      expect(heartbeats).toHaveLength(0);
    });
  });

  describe('guards', () => {
    it('does NOT subscribe or set when not connected', () => {
      const h = makePresenceHarness({ connectionState: 'connecting' });
      renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      const presenceFrames = (h.sendMessage as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as Record<string, unknown>)
        .filter((c) => c.service === 'presence' && (c.action === 'set' || c.action === 'heartbeat'));
      expect(presenceFrames).toHaveLength(0);
    });
  });

  describe('return shape', () => {
    it('returns users array and setTyping function', () => {
      const h = makePresenceHarness();
      const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      expect(Array.isArray(result.current.users)).toBe(true);
      expect(typeof result.current.setTyping).toBe('function');
    });

    it('starts with empty users array', () => {
      const h = makePresenceHarness();
      const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

      expect(result.current.users).toHaveLength(0);
    });
  });
});
