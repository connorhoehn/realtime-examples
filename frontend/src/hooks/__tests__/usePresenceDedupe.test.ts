// frontend/src/hooks/__tests__/usePresenceDedupe.test.ts
//
// REGRESSION GUARD for the duplicate-people bug (three independent UX audits,
// 2026-08-25: "13 rows for 4 real humans", one person rendering in five
// different avatar colours, an identity that stayed "Online" for a 45-minute
// audit with no session open).
//
// Three invariants, one per root cause:
//   1. presence is keyed by per-WS `clientId`, so ONE human with N tabs must
//      still collapse to exactly ONE row in `users`;
//   2. the REST snapshot must not pin peers into the roster forever — a peer
//      the server has evicted has to disappear;
//   3. avatar colour must hash off the stable userId, never the clientId.
//
// These are wire-level tests against the same fake GatewayContext the sibling
// usePresence suite uses, so they bite without a browser.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { GatewayContext } from '@connorhoehn/realtime-modules/client';
import type { GatewayContextValue } from '@connorhoehn/realtime-modules/client';
import type { ConnectionState, GatewayMessage } from '../../types/gateway';
import { usePresence, PRESENCE_STALE_MS } from '../usePresence';
import { identityToColor, presenceColorKey } from '../../utils/identity';

type MessageHandler = (msg: GatewayMessage) => void;

function makeHarness(opts: { clientId?: string; userId?: string } = {}) {
  const sendMessage = vi.fn() as unknown as ((m: Record<string, unknown>) => void) &
    ReturnType<typeof vi.fn>;
  const handlers: MessageHandler[] = [];
  const onMessage = (h: MessageHandler) => {
    handlers.push(h);
    return () => {
      const i = handlers.indexOf(h);
      if (i !== -1) handlers.splice(i, 1);
    };
  };
  const dispatch = (m: GatewayMessage) => handlers.slice().forEach((h) => h(m));

  const connectionState = 'connected' as ConnectionState;
  const currentChannel = 'general';

  const ctx = {
    connectionState,
    lastError: null,
    sessionToken: null,
    clientId: null,
    currentChannel,
    switchChannel: vi.fn(),
    sendMessage,
    disconnect: vi.fn(),
    reconnect: vi.fn(),
    send: sendMessage,
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    publish: vi.fn(),
    onMessage,
  } as unknown as GatewayContextValue;

  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(GatewayContext.Provider, { value: ctx }, children);

  return {
    dispatch,
    wrapper,
    opts: {
      sendMessage,
      onMessage,
      connectionState,
      currentChannel,
      displayName: 'Hank Anderson',
      userId: opts.userId ?? 'dev-hank',
      clientId: opts.clientId ?? null,
    },
  };
}

/** One session of one human, on the wire exactly as the gateway sends it. */
function session(clientId: string, userId: string, displayName: string, extra: Record<string, unknown> = {}) {
  return {
    clientId,
    status: 'online',
    metadata: { userId, displayName },
    channels: ['general'],
    nodeId: 'node-1',
    timestamp: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
    lastHeartbeat: Date.now(),
    ...extra,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  // The REST snapshot fetch is a UX-latency optimisation; these tests drive
  // the WS path, so stub it to a never-resolving no-op unless overridden.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('usePresence — one row per human', () => {
  it('collapses N sessions of the SAME user into exactly one row', () => {
    const h = makeHarness();
    const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

    // Hank has five live sessions (five tabs / reconnects); Carol has one.
    act(() => {
      h.dispatch({
        type: 'presence',
        action: 'subscribed',
        channel: 'general',
        presence: [
          session('ws-1', 'dev-hank', 'Hank Anderson'),
          session('ws-2', 'dev-hank', 'Hank Anderson'),
          session('ws-3', 'dev-hank', 'Hank Anderson'),
          session('ws-4', 'dev-hank', 'Hank Anderson'),
          session('ws-5', 'dev-hank', 'Hank Anderson'),
          session('ws-6', 'dev-carol', 'Carol Johnson'),
        ],
      } as unknown as GatewayMessage);
    });

    const hankRows = result.current.users.filter((u) => u.metadata.userId === 'dev-hank');
    expect(hankRows).toHaveLength(1);
    expect(result.current.users).toHaveLength(2);
    // The per-session view is preserved for features that need it.
    expect(result.current.sessions).toHaveLength(6);
    expect(hankRows[0]?.sessionCount).toBe(5);
  });

  it('keeps one row as the same human joins on more tabs, one frame at a time', () => {
    const h = makeHarness();
    const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

    for (const id of ['ws-1', 'ws-2', 'ws-3', 'ws-4']) {
      act(() => {
        h.dispatch({
          type: 'presence',
          action: 'update',
          channel: 'general',
          presence: session(id, 'dev-hank', 'Hank Anderson'),
        } as unknown as GatewayMessage);
      });
      expect(result.current.users).toHaveLength(1);
    }
    expect(result.current.users[0]?.metadata.displayName).toBe('Hank Anderson');
  });

  it('keeps the most-alive session and never loses metadata a quieter tab published', () => {
    const h = makeHarness();
    const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

    act(() => {
      h.dispatch({
        type: 'presence',
        action: 'subscribed',
        channel: 'general',
        presence: [
          // Older tab is the only one that published an avatar.
          {
            ...session('ws-old', 'dev-hank', 'Hank Anderson'),
            status: 'away',
            lastHeartbeat: Date.now() - 20_000,
            metadata: { userId: 'dev-hank', displayName: 'Hank Anderson', avatarUrl: 'https://x/y.png' },
          },
          { ...session('ws-new', 'dev-hank', 'Hank Anderson'), status: 'online' },
        ],
      } as unknown as GatewayMessage);
    });

    expect(result.current.users).toHaveLength(1);
    const row = result.current.users[0]!;
    expect(row.status).toBe('online');
    expect(row.clientId).toBe('ws-new');
    expect(row.metadata.avatarUrl).toBe('https://x/y.png');
  });

  it('does NOT merge two different people who share a display name', () => {
    const h = makeHarness();
    const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

    act(() => {
      h.dispatch({
        type: 'presence',
        action: 'subscribed',
        channel: 'general',
        presence: [
          session('ws-1', 'dev-carol', 'Carol Johnson'),
          session('ws-2', 'dev-e2e-carol-zb6syn', 'Carol Johnson'),
        ],
      } as unknown as GatewayMessage);
    });

    expect(result.current.users).toHaveLength(2);
  });
});

describe('usePresence — eviction is uniform', () => {
  it('never shows a snapshot row whose heartbeat is already past the stale window', async () => {
    const stale = Date.now() - (PRESENCE_STALE_MS + 60_000);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          channel: 'general',
          presence: [
            {
              clientId: 'ws-live',
              status: 'online',
              metadata: { userId: 'dev-hank', displayName: 'Hank Anderson' },
              lastHeartbeat: Date.now(),
            },
            {
              clientId: 'ws-ghost',
              status: 'online',
              metadata: { userId: 'dev-zombie', displayName: 'Ghost User' },
              lastHeartbeat: stale,
              lastSeen: new Date(stale).toISOString(),
            },
          ],
        }),
      })),
    );

    const h = makeHarness();
    const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    const names = result.current.users.map((u) => u.metadata.displayName);
    expect(names).toContain('Hank Anderson');
    expect(names).not.toContain('Ghost User');
  });

  it('does NOT clock-evict a live roster peer whose broadcast timestamp went cold', () => {
    // Heartbeats refresh lastHeartbeat on the SERVER without re-broadcasting,
    // so a long-connected peer's roster row carries an old timestamp. Evicting
    // on that blanked the entire sidebar ~90s after mount.
    const h = makeHarness();
    const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

    act(() => {
      h.dispatch({
        type: 'presence',
        action: 'subscribed',
        channel: 'general',
        presence: [
          {
            ...session('ws-oldtimer', 'dev-carol', 'Carol Johnson'),
            lastHeartbeat: Date.now() - (PRESENCE_STALE_MS * 4),
            lastSeen: new Date(Date.now() - PRESENCE_STALE_MS * 4).toISOString(),
          },
        ],
      } as unknown as GatewayMessage);
    });

    act(() => { vi.advanceTimersByTime(PRESENCE_STALE_MS * 2); });
    expect(result.current.users.map((u) => u.metadata.displayName)).toContain('Carol Johnson');
  });

  it('a peer only ever seen via the REST snapshot still ages out on the stale timer', async () => {
    const past = Date.now();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          channel: 'general',
          presence: [
            {
              clientId: 'ws-snapshot-only',
              status: 'online',
              metadata: { userId: 'dev-bob', displayName: 'Bob Martinez' },
              lastHeartbeat: past,
            },
          ],
        }),
      })),
    );

    const h = makeHarness();
    const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(result.current.users.map((u) => u.metadata.displayName)).toContain('Bob Martinez');

    // No further heartbeats: he must disappear once the window elapses,
    // WITHOUT any presence frame arriving to trigger the re-render.
    await act(async () => { await vi.advanceTimersByTimeAsync(PRESENCE_STALE_MS + 20_000); });
    expect(result.current.users.map((u) => u.metadata.displayName)).not.toContain('Bob Martinez');
  });

  it('an offline frame removes a peer the REST snapshot also delivered', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          channel: 'general',
          presence: [
            {
              clientId: 'ws-bob',
              status: 'online',
              metadata: { userId: 'dev-bob', displayName: 'Bob Martinez' },
              lastHeartbeat: Date.now(),
            },
          ],
        }),
      })),
    );

    const h = makeHarness();
    const { result } = renderHook(() => usePresence(h.opts), { wrapper: h.wrapper });

    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    // The roster learns about him too (this is what pinned him forever: the
    // snapshot re-supplied whatever the offline frame pruned).
    act(() => {
      h.dispatch({
        type: 'presence',
        action: 'update',
        channel: 'general',
        presence: session('ws-bob', 'dev-bob', 'Bob Martinez'),
      } as unknown as GatewayMessage);
    });
    expect(result.current.users.map((u) => u.metadata.displayName)).toContain('Bob Martinez');

    act(() => {
      h.dispatch({
        type: 'presence',
        action: 'offline',
        channel: 'general',
        clientId: 'ws-bob',
      } as unknown as GatewayMessage);
    });

    expect(result.current.users.map((u) => u.metadata.displayName)).not.toContain('Bob Martinez');
  });
});

describe('avatar colour is pinned to the human', () => {
  it('is identical across every session of the same user', () => {
    const colours = new Set(
      ['ws-1', 'ws-2', 'ws-3', 'ws-4', 'ws-5'].map((clientId) =>
        identityToColor(presenceColorKey('dev-hank', 'Hank Anderson', clientId)),
      ),
    );
    expect(colours.size).toBe(1);
  });

  it('does not fall back to clientId while a userId is available', () => {
    expect(presenceColorKey('dev-hank', 'Hank Anderson', 'ws-1')).toBe('dev-hank');
  });
});
