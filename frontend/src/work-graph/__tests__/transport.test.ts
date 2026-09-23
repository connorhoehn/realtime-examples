import { describe, expect, it, vi } from 'vitest';
import { createWorkGraphTransport } from '../transport';

const scope = {
  viewerId: 'reader',
  personId: 'owner',
  day: '2026-09-19',
  timezone: 'America/New_York',
};

describe('work graph gateway transport', () => {
  it('uses the authenticated shared gateway and exact subscribe/unsubscribe framing', () => {
    let inbound: ((message: unknown) => void) | null = null;
    const remove = vi.fn();
    const gateway = {
      send: vi.fn(),
      onMessage: vi.fn((handler: (message: unknown) => void) => {
        inbound = handler;
        return remove;
      }),
    };
    const onMessage = vi.fn();
    const transport = createWorkGraphTransport({ getGraph: vi.fn() }, gateway);
    const onClose = vi.fn();
    const socket = transport.openWebSocket({
      scope,
      cursor: 'signed.cursor',
      subscriptionGeneration: 'generation-1',
      onMessage,
      onClose,
      onError: vi.fn(),
    });

    expect(gateway.send).toHaveBeenCalledWith({
      service: 'work-graph', action: 'subscribe', personId: 'owner',
      day: '2026-09-19', timezone: 'America/New_York', cursor: 'signed.cursor',
      subscriptionGeneration: 'generation-1',
    });
    expect(gateway.send.mock.calls[0][0]).not.toHaveProperty('viewerId');
    expect(gateway.send.mock.calls[0][0]).not.toHaveProperty('token');

    inbound?.({ type: 'work-graph', action: 'stream', payload: { kind: 'invalidate' } });
    inbound?.({ type: 'work-graph', action: 'snapshot', payload: { private: true } });
    inbound?.({ type: 'chat', action: 'stream', payload: { private: true } });
    expect(onMessage).toHaveBeenCalledOnce();
    expect(onMessage).toHaveBeenCalledWith({ kind: 'invalidate' });

    window.dispatchEvent(new CustomEvent('websocket:resync'));
    expect(onClose).toHaveBeenCalledOnce();

    socket.close();
    socket.close();
    window.dispatchEvent(new CustomEvent('websocket:resync'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
    expect(gateway.send).toHaveBeenLastCalledWith({
      service: 'work-graph', action: 'unsubscribe', subscriptionGeneration: 'generation-1',
    });
    expect(gateway.send).toHaveBeenCalledTimes(2);
  });

  it('a refused reader waits without a cursor and is released by the same unsubscribe (NFR #109)', () => {
    let inbound: ((message: unknown) => void) | null = null;
    const gateway = {
      send: vi.fn(),
      onMessage: vi.fn((handler: (message: unknown) => void) => {
        inbound = handler;
        return vi.fn();
      }),
    };
    const onMessage = vi.fn();
    const transport = createWorkGraphTransport({ getGraph: vi.fn() }, gateway);
    const socket = transport.openWebSocket({
      scope,
      awaitAccess: 1,
      subscriptionGeneration: 'generation-2',
      onMessage,
      onClose: vi.fn(),
      onError: vi.fn(),
    });

    expect(gateway.send).toHaveBeenCalledWith({
      service: 'work-graph', action: 'subscribe', personId: 'owner',
      day: '2026-09-19', timezone: 'America/New_York', awaitAccess: 1,
      subscriptionGeneration: 'generation-2',
    });
    expect(gateway.send.mock.calls[0][0]).not.toHaveProperty('cursor');

    inbound?.({ type: 'work-graph', action: 'stream', payload: { kind: 'reset-required', subscriptionGeneration: 'generation-2', reason: 'access-restored' } });
    expect(onMessage).toHaveBeenCalledWith({ kind: 'reset-required', subscriptionGeneration: 'generation-2', reason: 'access-restored' });

    socket.close();
    expect(gateway.send).toHaveBeenLastCalledWith({
      service: 'work-graph', action: 'unsubscribe', subscriptionGeneration: 'generation-2',
    });
  });

  it('delegates snapshots without forwarding viewer identity', async () => {
    const getGraph = vi.fn().mockResolvedValue({ cursor: 'signed' });
    const transport = createWorkGraphTransport(
      { getGraph },
      { send: vi.fn(), onMessage: vi.fn(() => vi.fn()) },
    );
    const controller = new AbortController();
    await transport.fetchSnapshot({ scope, signal: controller.signal });
    expect(getGraph).toHaveBeenCalledWith(
      { personId: 'owner', day: '2026-09-19', timezone: 'America/New_York' },
      controller.signal,
      undefined,
      undefined,
    );
  });

  it('forwards an opted-in v2 activity request to the snapshot and the subscribe frame', () => {
    const activity = {
      schemaVersion: 2 as const,
      windowStart: '2026-09-19T04:00:00.000Z',
      windowEnd: '2026-09-20T04:00:00.000Z',
      mode: 'live' as const,
    };
    const getGraph = vi.fn().mockResolvedValue({ cursor: 'signed' });
    const gateway = { send: vi.fn(), onMessage: vi.fn(() => vi.fn()) };
    const transport = createWorkGraphTransport({ getGraph }, gateway);

    void transport.fetchSnapshot({ scope, signal: new AbortController().signal, activity });
    expect(getGraph).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined, activity);

    transport.openWebSocket({
      scope,
      cursor: 'signed.cursor',
      subscriptionGeneration: 'generation-1',
      activity,
      onMessage: vi.fn(),
      onClose: vi.fn(),
      onError: vi.fn(),
    });
    // The gateway validates this window against the person's own local day, so
    // it must be the window the snapshot asked for, not one recomputed here.
    expect(gateway.send).toHaveBeenCalledWith(expect.objectContaining({
      schemaVersion: 2,
      view: {
        windowStart: activity.windowStart,
        windowEnd: activity.windowEnd,
        mode: 'live',
      },
    }));
    expect(gateway.send.mock.calls[0]?.[0]).not.toHaveProperty('viewPatch');

    // A hook that applies view patches (NFR #66) says so on the subscribe frame.
    transport.openWebSocket({
      scope,
      cursor: 'signed.cursor',
      subscriptionGeneration: 'generation-2',
      activity,
      viewPatch: 1,
      onMessage: vi.fn(),
      onClose: vi.fn(),
      onError: vi.fn(),
    });
    expect(gateway.send).toHaveBeenLastCalledWith(expect.objectContaining({ schemaVersion: 2, viewPatch: 1 }));
    expect(gateway.send.mock.lastCall?.[0]).not.toHaveProperty('baseViewHash');

    // NFR #85: the snapshot view the stream starts from travels with the subscribe.
    const baseViewHash = 'B'.repeat(43);
    transport.openWebSocket({
      scope,
      cursor: 'signed.cursor',
      subscriptionGeneration: 'generation-3',
      activity,
      viewPatch: 1,
      baseViewHash,
      onMessage: vi.fn(),
      onClose: vi.fn(),
      onError: vi.fn(),
    });
    expect(gateway.send).toHaveBeenLastCalledWith(expect.objectContaining({ viewPatch: 1, baseViewHash }));
  });

  it('sends no schemaVersion or view on a v1 subscribe', () => {
    const gateway = { send: vi.fn(), onMessage: vi.fn(() => vi.fn()) };
    createWorkGraphTransport({ getGraph: vi.fn() }, gateway).openWebSocket({
      scope,
      cursor: 'c',
      subscriptionGeneration: 'g',
      onMessage: vi.fn(),
      onClose: vi.fn(),
      onError: vi.fn(),
    });
    expect(gateway.send.mock.calls[0][0]).not.toHaveProperty('schemaVersion');
    expect(gateway.send.mock.calls[0][0]).not.toHaveProperty('view');
  });
});
