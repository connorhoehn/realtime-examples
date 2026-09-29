// A15: the gateway's `ended` frame takes a hung-up call off the live list at
// once, and keeps it off while platform-api still reports it (a /end that
// could not reach the SFU), until the server stops listing it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useLiveLobbies } from '../useLiveLobbies';

type Handler = (msg: { type?: string; action?: string; data?: { lobbyName?: unknown } }) => void;

function gateway() {
  const handlers = new Set<Handler>();
  return {
    onMessage: (h: Handler) => { handlers.add(h); return () => { handlers.delete(h); }; },
    emit: (msg: Parameters<Handler>[0]) => handlers.forEach((h) => h(msg)),
  };
}

describe('useLiveLobbies — gateway ended frames', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('drops the channel on `ended` even though the server still lists it', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ lobbies: [{ lobbyName: 'dm:a:b' }] }) });
    vi.stubGlobal('fetch', fetchMock);
    const gw = gateway();
    const { result } = renderHook(() => useLiveLobbies('tok', gw.onMessage));
    await waitFor(() => expect(result.current.size).toBe(1));
    const [channel] = [...result.current];
    expect(result.current.ready).toBe(true);

    act(() => gw.emit({ type: 'call', action: 'ended', data: { lobbyName: 'dm:a:b' } }));
    expect(result.current.has(channel)).toBe(false);
    expect(result.current.ready).toBe(true);

    // Unrelated frames change nothing.
    act(() => gw.emit({ type: 'call', action: 'invite', data: { lobbyName: 'dm:a:b' } }));
    expect(result.current.size).toBe(0);
  });

  it('drops the channel when the call this browser was on ends (the gateway does not echo your own ended)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ lobbies: [{ lobbyName: 'dm:a:b' }] }) });
    vi.stubGlobal('fetch', fetchMock);
    let own = { lobbyName: 'dm:a:b' as string | null, live: true };
    const { result, rerender } = renderHook(() => useLiveLobbies('tok', undefined, own));
    await waitFor(() => expect(result.current.size).toBe(1));
    own = { lobbyName: 'dm:a:b', live: false };
    rerender();
    expect(result.current.size).toBe(0);
  });
});
