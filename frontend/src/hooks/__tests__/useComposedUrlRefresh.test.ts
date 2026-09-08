// frontend/src/hooks/__tests__/useComposedUrlRefresh.test.ts
//
// Tests for useComposedUrlRefresh:
//   - returns null while recordingId / idToken are absent
//   - fetches playback-token on mount and exposes resolvedUrl
//   - prefers composedUrl over playlistUrl in the response
//   - refresh() triggers an immediate re-fetch
//   - <video onError> path: refresh() triggers re-fetch that resolves to a new URL
//   - keeps the last known-good URL on a failed re-fetch
//   - periodic timer fires every refreshIntervalMs (fake timers)

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useComposedUrlRefresh } from '../useComposedUrlRefresh';

const PLATFORM_API_URL = 'http://platform-api.test';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.stubEnv('VITE_PLATFORM_API_URL', PLATFORM_API_URL);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// ── idle when inputs are absent ──────────────────────────────────────────────

describe('useComposedUrlRefresh — idle', () => {
  it('returns null resolvedUrl when recordingId is absent', () => {
    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: null, idToken: 'tok' }),
    );
    expect(result.current.resolvedUrl).toBeNull();
    expect(result.current.isRefreshing).toBe(false);
  });

  it('returns null resolvedUrl when idToken is absent', () => {
    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: null }),
    );
    expect(result.current.resolvedUrl).toBeNull();
    expect(result.current.isRefreshing).toBe(false);
  });
});

// ── mount fetch ──────────────────────────────────────────────────────────────

describe('useComposedUrlRefresh — mount fetch', () => {
  it('sets resolvedUrl to composedUrl from playback-token response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ composedUrl: 'https://lvs.example/api/channels/arn/recordings/rec-1/segments/composed.mp4', playlistUrl: null }),
    );

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );

    // isRefreshing is true during the in-flight fetch
    expect(result.current.isRefreshing).toBe(true);

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.resolvedUrl).toBe(
      'https://lvs.example/api/channels/arn/recordings/rec-1/segments/composed.mp4',
    );
    expect(result.current.refreshError).toBeNull();
  });

  it('falls back to playlistUrl when composedUrl is absent', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ composedUrl: null, playlistUrl: 'https://lvs.example/playlist.mp4' }),
    );

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-2', idToken: 'tok' }),
    );

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.resolvedUrl).toBe('https://lvs.example/playlist.mp4');
  });

  it('POSTs to the playback-token URL with correct auth and method', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ composedUrl: 'https://lvs.example/ok.mp4' }));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-abc', idToken: 'bearer-xyz' }),
    );
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));

    // PLATFORM_API_URL is resolved at module-import time from import.meta.env,
    // so we can't predict the exact base URL in tests. Assert the path suffix
    // and auth contract instead.
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/recordings\/rec-abc\/playback-token$/);
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer bearer-xyz');
    expect(init.method).toBe('POST');
  });
});

// ── manual refresh ───────────────────────────────────────────────────────────

describe('useComposedUrlRefresh — refresh()', () => {
  it('re-fetches and updates resolvedUrl when refresh() is called', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ composedUrl: 'https://lvs.example/v1.mp4' }))
      .mockResolvedValueOnce(jsonResponse({ composedUrl: 'https://lvs.example/v2.mp4' }));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );
    await waitFor(() => expect(result.current.resolvedUrl).toBe('https://lvs.example/v1.mp4'));

    act(() => { result.current.refresh(); });
    await waitFor(() => expect(result.current.resolvedUrl).toBe('https://lvs.example/v2.mp4'));
  });

  it('sets isRefreshing to true while the refresh is in-flight', async () => {
    let resolveSecond!: (v: Response) => void;
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ composedUrl: 'https://lvs.example/v1.mp4' }))
      .mockReturnValueOnce(new Promise<Response>((res) => { resolveSecond = res; }));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));

    act(() => { result.current.refresh(); });
    expect(result.current.isRefreshing).toBe(true);

    await act(async () => {
      resolveSecond(jsonResponse({ composedUrl: 'https://lvs.example/v2.mp4' }));
    });
    expect(result.current.isRefreshing).toBe(false);
    expect(result.current.resolvedUrl).toBe('https://lvs.example/v2.mp4');
  });
});

// ── onError / <video> error path ──────────────────────────────────────────────

describe('useComposedUrlRefresh — onError trigger', () => {
  it('refresh() (used as onError handler) triggers re-fetch and resolves to fresh URL', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ composedUrl: 'https://lvs.example/v1.mp4' }))
      .mockResolvedValueOnce(jsonResponse({ composedUrl: 'https://lvs.example/v1-fresh.mp4' }));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-err', idToken: 'tok' }),
    );
    await waitFor(() => expect(result.current.resolvedUrl).toBe('https://lvs.example/v1.mp4'));

    // Simulate what RecordingsPage does: pass refresh as the onError handler.
    const onError = result.current.refresh;
    act(() => { onError(); });

    await waitFor(() =>
      expect(result.current.resolvedUrl).toBe('https://lvs.example/v1-fresh.mp4'),
    );
    expect(result.current.refreshError).toBeNull();
  });
});

// ── error handling ────────────────────────────────────────────────────────────

describe('useComposedUrlRefresh — error handling', () => {
  it('sets refreshError on failed fetch', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network error'));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.refreshError).toBe('network error');
  });

  it('sets refreshError on non-2xx HTTP response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'expired' }, 403));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.refreshError).toMatch(/403/);
  });

  it('keeps the last known-good resolvedUrl when a re-fetch fails', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ composedUrl: 'https://lvs.example/good.mp4' }))
      .mockRejectedValueOnce(new Error('temporary outage'));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );
    await waitFor(() => expect(result.current.resolvedUrl).toBe('https://lvs.example/good.mp4'));

    act(() => { result.current.refresh(); });
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));

    // URL preserved — no blank-screen regression
    expect(result.current.resolvedUrl).toBe('https://lvs.example/good.mp4');
    expect(result.current.refreshError).toBe('temporary outage');
  });
});

// ── periodic timer ────────────────────────────────────────────────────────────
// These tests use vi.useFakeTimers() in isolation to test timer behavior
// without blocking on real time. vi.useFakeTimers() / vi.useRealTimers()
// are scoped inside each test to avoid leaking into the Promise-based tests above.

describe('useComposedUrlRefresh — periodic timer', () => {
  it('re-fetches after refreshIntervalMs elapses', async () => {
    const INTERVAL = 1_000;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ composedUrl: 'https://lvs.example/v.mp4' }));

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result } = renderHook(() =>
        useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok', refreshIntervalMs: INTERVAL }),
      );

      // Flush the initial mount fetch via real async resolution
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await Promise.resolve(); });
      const callsAfterMount = fetchSpy.mock.calls.length;
      expect(callsAfterMount).toBeGreaterThan(0);
      expect(result.current.resolvedUrl).toBe('https://lvs.example/v.mp4');

      // Advance past one interval to trigger the periodic re-fetch
      await act(async () => {
        vi.advanceTimersByTime(INTERVAL + 100);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(fetchSpy.mock.calls.length).toBeGreaterThan(callsAfterMount);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the timer when recordingId becomes null', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ composedUrl: 'https://lvs.example/v.mp4' }));

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result, rerender } = renderHook(
        ({ id }: { id: string | null }) =>
          useComposedUrlRefresh({ recordingId: id, idToken: 'tok', refreshIntervalMs: 1_000 }),
        { initialProps: { id: 'rec-1' } },
      );

      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(result.current.resolvedUrl).toBe('https://lvs.example/v.mp4');
      const callsBefore = fetchSpy.mock.calls.length;

      rerender({ id: null });
      expect(result.current.resolvedUrl).toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(5_000);
        await Promise.resolve();
      });

      // No more fetches after recordingId became null
      expect(fetchSpy.mock.calls.length).toBe(callsBefore);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ── refusals, and cross-selection bleed ───────────────────────────────────────
//
// Two things a "watch it later" viewer can hit that used to be reported as
// something else entirely.

describe('useComposedUrlRefresh — a refusal is an answer', () => {
  it('reports 404 as accessDenied, not as a failure to reach the service', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'recording not found' }, 404));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.accessDenied).toBe(true);
  });

  it('reports 403 the same way — both mean "not yours to play"', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'forbidden' }, 403));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.accessDenied).toBe(true);
  });

  it('does NOT set accessDenied for a 500 or a transport failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'boom' }, 500));

    const { result } = renderHook(() =>
      useComposedUrlRefresh({ recordingId: 'rec-1', idToken: 'tok' }),
    );

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.accessDenied).toBe(false);
    expect(result.current.refreshError).toMatch(/500/);
  });
});

describe('useComposedUrlRefresh — selection changes', () => {
  it('never carries one recording’s URL onto the next one', async () => {
    // rec-1 resolves; rec-2's token call is refused. Keeping the last
    // known-good URL is right WITHIN a recording (a blank <video> is worse
    // than a stale src) and wrong across a selection change: mediaState
    // resets to 'playable' on the same tick, so the page rendered rec-1's
    // video, autoplaying, under rec-2's title.
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ composedUrl: 'https://lvs.example/rec-1.mp4' }))
      .mockResolvedValueOnce(jsonResponse({ error: 'recording not found' }, 404));

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useComposedUrlRefresh({ recordingId: id, idToken: 'tok' }),
      { initialProps: { id: 'rec-1' } },
    );
    await waitFor(() => expect(result.current.resolvedUrl).toBe('https://lvs.example/rec-1.mp4'));

    rerender({ id: 'rec-2' });
    await waitFor(() => expect(result.current.accessDenied).toBe(true));
    expect(result.current.resolvedUrl).toBeNull();
  });

  it('clears a stale accessDenied when the next recording resolves', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ error: 'recording not found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ composedUrl: 'https://lvs.example/rec-2.mp4' }));

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useComposedUrlRefresh({ recordingId: id, idToken: 'tok' }),
      { initialProps: { id: 'rec-1' } },
    );
    await waitFor(() => expect(result.current.accessDenied).toBe(true));

    rerender({ id: 'rec-2' });
    await waitFor(() => expect(result.current.resolvedUrl).toBe('https://lvs.example/rec-2.mp4'));
    expect(result.current.accessDenied).toBe(false);
  });
});
