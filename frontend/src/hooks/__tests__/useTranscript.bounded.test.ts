// The transcript endpoint returns 202 while a job is in flight. It used to
// return nothing else, so the only available move was to ask again — and a
// job nothing ever picked up stays in flight indefinitely. Six identical
// requests were observed for one recording whose transcript does not exist.
//
// These tests are about STOPPING.

import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useTranscript } from '../useTranscript';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const inflight = (body: Record<string, unknown>) => ({
  ok: false,
  status: 202,
  json: async () => body,
  text: async () => '',
});

describe('useTranscript — bounded polling', () => {
  it('stops asking the moment the server says the answer is terminal', async () => {
    fetchMock.mockResolvedValue(
      inflight({ status: 'stalled', terminal: true, retryAfterMs: null }),
    );

    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.stoppedPolling).toBe(true));

    const callsAfterFirstAnswer = fetchMock.mock.calls.length;
    // Well past any retry delay the old code would have used.
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirstAnswer);
  });

  it("explains a stalled job rather than showing a bare 'failed'", async () => {
    fetchMock.mockResolvedValue(
      inflight({ status: 'stalled', terminal: true, retryAfterMs: null }),
    );
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.stoppedPolling).toBe(true));
    // The panels only know 'failed', so it lands there — but the message
    // keeps "nothing picked the job up" apart from "a worker gave up".
    expect(result.current.status).toBe('failed');
    expect(result.current.errorMessage).toMatch(/nothing picked it up/i);
  });

  it('honours the server-supplied retry delay instead of a fixed interval', async () => {
    fetchMock.mockResolvedValue(
      inflight({ status: 'processing', terminal: false, retryAfterMs: 30_000 }),
    );
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.status).toBe('processing'));
    const before = fetchMock.mock.calls.length;

    // The old hard-coded 5s interval would have fired several times by now.
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(fetchMock.mock.calls.length).toBe(before);

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
  });

  it('stops on its own ceiling even if the server never says terminal', async () => {
    // Belt and braces: the server deciding when to stop is the right
    // design, but this page must not be CAPABLE of an unbounded poll.
    fetchMock.mockResolvedValue(
      inflight({ status: 'pending', terminal: false, retryAfterMs: 5_000 }),
    );
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));

    // One tick per scheduled retry, so each fetch + re-render settles
    // before the next timer is advanced.
    for (let i = 0; i < 40 && !result.current.stoppedPolling; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    }
    expect(result.current.stoppedPolling).toBe(true);

    const settled = fetchMock.mock.calls.length;
    expect(settled).toBeLessThanOrEqual(21); // MAX_POLLS + the first ask
    for (let i = 0; i < 20; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    }
    expect(fetchMock.mock.calls.length).toBe(settled);
  });
});
