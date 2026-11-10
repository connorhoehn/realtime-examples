// frontend/src/hooks/__tests__/useStageTokenProvider.test.ts
//
// The binding between a call surface and platform-api's token refresh: a
// stable getAuthToken whose forced refresh (lvs-client, after a publish grant)
// reaches POST /api/video/sessions/:id/refresh-token with the ids join gave,
// and whose refusals surface as React state.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useStageTokenProvider } from '../useStageTokenProvider';

afterEach(() => { vi.unstubAllGlobals(); });

function stub(status: number, body: unknown) {
  const fn = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

const base = { stageToken: 'join-token', sessionId: 'sess-1', lobbyName: 'room:abc', participantId: 'p-1', idToken: 'id-1' };

describe('useStageTokenProvider', () => {
  it('a forced refresh posts the join ids, and the new token serves every later request', async () => {
    const fetchFn = stub(200, { token: 'promoted', participantId: 'p-1', role: 'publisher' });
    const { result } = renderHook(() => useStageTokenProvider(base));
    let tok = '';
    await act(async () => { tok = await result.current.getAuthToken({ forceRefresh: true, reason: 'publish-granted' }); });
    expect(tok).toBe('promoted');
    expect(fetchFn.mock.calls[0][0]).toBe('http://platform-api.test/api/video/sessions/sess-1/refresh-token');
    expect(JSON.parse(String((fetchFn.mock.calls[0][1] as RequestInit).body))).toEqual({ lobbyName: 'room:abc', participantId: 'p-1' });
    expect(((fetchFn.mock.calls[0][1] as RequestInit).headers as Record<string, string>).Authorization).toBe('Bearer id-1');
    expect(await result.current.getAuthToken()).toBe('promoted');
  });

  it('keeps one function identity across renders', () => {
    stub(200, {});
    const { result, rerender } = renderHook((p) => useStageTokenProvider(p), { initialProps: base });
    const first = result.current.getAuthToken;
    rerender({ ...base, idToken: 'id-2' });
    expect(result.current.getAuthToken).toBe(first);
  });

  it('a 403 publish_revoked becomes the refusal state', async () => {
    stub(403, { error: 'Publishing was revoked for this participant', reason: 'publish_revoked' });
    const { result } = renderHook(() => useStageTokenProvider(base));
    await act(async () => {
      await result.current.getAuthToken({ forceRefresh: true, reason: 'publish-granted' }).catch(() => undefined);
    });
    expect(result.current.refusal).toEqual({ code: 'publish-revoked', message: 'Publishing was revoked for this participant' });
  });

  it('a re-join token replaces the old one and clears the refusal', async () => {
    stub(409, { error: 'Your role in this call is subscriber; only the host can change it', role: 'subscriber' });
    const { result, rerender } = renderHook((p) => useStageTokenProvider(p), { initialProps: base });
    await act(async () => {
      await result.current.getAuthToken({ forceRefresh: true, reason: 'publish-granted' }).catch(() => undefined);
    });
    expect(result.current.refusal?.code).toBe('role-locked');
    act(() => { rerender({ ...base, stageToken: 'rejoined' }); });
    expect(result.current.refusal).toBeNull();
    expect(await result.current.getAuthToken()).toBe('rejoined');
  });

  it('without a session id it serves the join token and never calls platform-api', async () => {
    const fetchFn = stub(200, { token: 'never' });
    const { result } = renderHook(() => useStageTokenProvider({ ...base, sessionId: null }));
    expect(await result.current.getAuthToken({ forceRefresh: true, reason: 'publish-granted' })).toBe('join-token');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
