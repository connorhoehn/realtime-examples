// What this hook is willing to claim about a stream.
//
// Every answer here becomes a claim on screen — a Watch button that either
// appears or does not, and a name over an audio-only broadcast that has no
// picture to identify it. The tests are about which claims survive which
// answers from platform-api, not about fetch mechanics.

import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWatchableStream } from '../useWatchableStream';

const ROOM = 'room:asdf';

function answer(body: unknown, ok = true) {
  return vi.fn().mockResolvedValue({
    ok,
    json: async () => body,
  } as unknown as Response);
}

beforeEach(() => { vi.stubGlobal('fetch', answer({ live: false, channelArn: null })); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('useWatchableStream', () => {
  it('carries the broadcaster through when a stream is live', async () => {
    vi.stubGlobal('fetch', answer({
      live: true,
      channelArn: 'arn:ch-1',
      startedBy: 'dev-bob',
    }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));
    // A RAW id, deliberately — resolving it to a person is the caller's job,
    // because the caller is the one holding the people directory.
    expect(result.current.startedBy).toBe('dev-bob');
  });

  // The two travel together or the name outlives the stream: a `startedBy`
  // from a session the route has just disbelieved names whoever started
  // something that is over.
  it('drops the broadcaster with the channel when nothing is live', async () => {
    vi.stubGlobal('fetch', answer({ live: false, channelArn: null, startedBy: 'dev-bob' }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.channelArn).toBeNull();
    expect(result.current.startedBy).toBeNull();
  });

  it('is null rather than guessing when the route omits it', async () => {
    vi.stubGlobal('fetch', answer({ live: true, channelArn: 'arn:ch-1' }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));
    expect(result.current.startedBy).toBeNull();
  });

  it('says nothing at all when the service refuses or is down', async () => {
    vi.stubGlobal('fetch', answer({}, false));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.channelArn).toBeNull();
    expect(result.current.startedBy).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const { result: down } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(down.current.loading).toBe(false));
    expect(down.current.startedBy).toBeNull();
  });

  // Another conversation's broadcaster must never linger under this one — a
  // stale name over a different room's stream is a more confident lie than no
  // name at all.
  it('forgets the previous conversation the moment the channel changes', async () => {
    vi.stubGlobal('fetch', answer({ live: true, channelArn: 'arn:ch-1', startedBy: 'dev-bob' }));
    const { result, rerender } = renderHook(
      ({ ch }: { ch: string }) => useWatchableStream(ch, 'tok'),
      { initialProps: { ch: ROOM } },
    );
    await waitFor(() => expect(result.current.startedBy).toBe('dev-bob'));

    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => { /* never settles */ })));
    rerender({ ch: 'room:other' });
    expect(result.current.startedBy).toBeNull();
    expect(result.current.channelArn).toBeNull();
  });
});
