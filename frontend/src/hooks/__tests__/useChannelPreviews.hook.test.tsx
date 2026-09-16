import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useChannelPreviews } from '../useChannelPreviews';

const fetchMock = vi.fn();

afterEach(() => { fetchMock.mockReset(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function answer(messages: unknown[]) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve({ messages }) });
}

describe('useChannelPreviews', () => {
  it('waits for the token, then fetches once, and keeps the answer', async () => {
    vi.stubEnv('VITE_WS_URL', 'ws://gw.test');
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(() => answer([{ userId: 'carol', message: 'hi there', timestamp: '2026-09-16T00:00:00.000Z' }]));
    const signals = new Map<string, number>([['room:x', 1]]);
    const { result, rerender } = renderHook(
      ({ idToken }: { idToken: string | null }) => useChannelPreviews({ channels: ['room:x'], idToken, me: 'eve', nameOf: () => 'Carol', signals }),
      { initialProps: { idToken: null as string | null } },
    );
    // No token: no request, nothing recorded as seen.
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock).not.toHaveBeenCalled();
    rerender({ idToken: 'tok' });
    await waitFor(() => expect(result.current.get('room:x')?.preview).toBe('Carol: hi there'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/chat/channel/room%3Ax/history?limit=1');
    // Same signal again: already answered, no second request.
    rerender({ idToken: 'tok' });
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
