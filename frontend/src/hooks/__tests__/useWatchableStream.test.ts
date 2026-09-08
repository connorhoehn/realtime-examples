// What this hook is willing to claim about a stream.
//
// Every answer here becomes a claim on screen — a Watch button that either
// appears or does not, and a name over an audio-only broadcast that has no
// picture to identify it. The tests are about which claims survive which
// answers from platform-api, not about fetch mechanics.

import { act, renderHook, waitFor } from '@testing-library/react';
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

  // Sign-in is a state change the hook has to notice. A conversation opened
  // while auth was still resolving asked with no bearer, gave up, and never
  // asked again — the Watch button stayed missing until you left the
  // conversation and came back.
  it('asks again when the token turns up after the conversation', async () => {
    const fetchMock = answer({ live: true, channelArn: 'arn:ch-1', startedBy: 'dev-bob' });
    vi.stubGlobal('fetch', fetchMock);
    const { result, rerender } = renderHook(
      ({ tok }: { tok: string | null }) => useWatchableStream(ROOM, tok),
      { initialProps: { tok: null as string | null } },
    );
    // No bearer, no request — and nothing claimed.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.channelArn).toBeNull();

    rerender({ tok: 'tok' });
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));
  });

  // ...and the other half: a routine token ROTATION is not news. The answer
  // cannot change because the credential was reissued, so re-asking on every
  // refresh would be a request nobody reads.
  it('stays quiet when the token merely rotates', async () => {
    const fetchMock = answer({ live: true, channelArn: 'arn:ch-1' });
    vi.stubGlobal('fetch', fetchMock);
    const { result, rerender } = renderHook(
      ({ tok }: { tok: string }) => useWatchableStream(ROOM, tok),
      { initialProps: { tok: 'tok-1' } },
    );
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender({ tok: 'tok-2' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

// ---------------------------------------------------------------------------
// verified — did the SFU actually confirm this, or is it the roster's word?
// ---------------------------------------------------------------------------
//
// platform-api asks LVS whether the channel is publishing. When LVS cannot be
// reached it does not call the room dead (that would hide a running broadcast)
// — it falls back to the session's participant list. But that list leaks: a
// room call joins twice and hangs up once, so the count never reaches zero,
// and while LVS is down EVERY room that ever hosted a call answers "live".
// Callers cannot tell that apart from a real broadcast unless the route says
// so, which is what this flag is for.

describe('useWatchableStream verified', () => {
  it('is true when the route says the SFU confirmed it', async () => {
    vi.stubGlobal('fetch', answer({ live: true, verified: true, channelArn: 'arn:ch-1' }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));
    expect(result.current.verified).toBe(true);
  });

  it('is false when the route answered from the roster instead', async () => {
    vi.stubGlobal('fetch', answer({ live: true, verified: false, channelArn: 'arn:ch-1' }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));
    expect(result.current.verified).toBe(false);
  });

  it('reads a MISSING flag as unverified, not as confirmed', async () => {
    // An older platform-api does not report this. It checked no more than the
    // ones that do, so absent must not be read as a promise.
    vi.stubGlobal('fetch', answer({ live: true, channelArn: 'arn:ch-1' }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));
    expect(result.current.verified).toBe(false);
  });

  it('is false when nothing is live at all', async () => {
    vi.stubGlobal('fetch', answer({ live: false, verified: true, channelArn: null }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.channelArn).toBeNull();
    expect(result.current.verified).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// A re-ask is not a retraction
// ---------------------------------------------------------------------------
//
// `refresh()` is called a lot, and by things whose whole purpose is to CONFIRM
// a stream: MessagesPage fires it on every liveness flip plus two follow-ups
// at 3s and 8s, the broadcaster polls it every 5s until a channel publishes,
// and the stage's own "Try again" is wired to it. The clear used to sit at the
// top of the fetch, so each of those blanked a perfectly good answer for one
// round trip. Everything downstream reads the transient null as "the broadcast
// stopped": StreamStage tears the HLS player down and rebuilds it, the live-now
// banner swaps its Watch button for "nothing to watch yet", and the dismissal
// key (`channelArn ?? 'starting'`) changes, so a banner someone just waved off
// comes back.
//
// Only a lobby change — or losing the credential the answer was obtained
// under — retracts. An ended broadcast still clears a round trip later, on the
// server's word rather than on a guess.

describe('holding the last answer through a re-ask', () => {
  it('keeps the channel and the broadcaster while the same lobby is re-asked', async () => {
    vi.stubGlobal('fetch', answer({
      live: true, channelArn: 'arn:ch-1', startedBy: 'dev-bob', verified: true,
    }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));

    // A re-ask that never comes back — the whole window the flicker lived in.
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => { /* pending */ })));
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.loading).toBe(true));

    expect(result.current.channelArn).toBe('arn:ch-1');
    expect(result.current.startedBy).toBe('dev-bob');
    expect(result.current.verified).toBe(true);
  });

  it('still lets the server end a broadcast', async () => {
    vi.stubGlobal('fetch', answer({ live: true, channelArn: 'arn:ch-1', verified: true }));
    const { result } = renderHook(() => useWatchableStream(ROOM, 'tok'));
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));

    vi.stubGlobal('fetch', answer({ live: false, channelArn: null }));
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.channelArn).toBeNull());
    expect(result.current.verified).toBe(false);
  });

  it('drops a stream that outlived the credential it was fetched with', async () => {
    vi.stubGlobal('fetch', answer({ live: true, channelArn: 'arn:ch-1', verified: true }));
    const { result, rerender } = renderHook(
      ({ tok }: { tok: string | null }) => useWatchableStream(ROOM, tok),
      { initialProps: { tok: 'tok' as string | null } },
    );
    await waitFor(() => expect(result.current.channelArn).toBe('arn:ch-1'));

    rerender({ tok: null });
    expect(result.current.channelArn).toBeNull();
    expect(result.current.verified).toBe(false);
  });

  it('clears the verdict, not just the channel, when the conversation changes', async () => {
    // `verified` used to survive a lobby change on its own — it was the one
    // field the clear at the top of the fetch did not touch.
    vi.stubGlobal('fetch', answer({ live: true, channelArn: 'arn:ch-1', verified: true }));
    const { result, rerender } = renderHook(
      ({ ch }: { ch: string }) => useWatchableStream(ch, 'tok'),
      { initialProps: { ch: ROOM } },
    );
    await waitFor(() => expect(result.current.verified).toBe(true));

    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => { /* pending */ })));
    rerender({ ch: 'room:other' });
    expect(result.current.verified).toBe(false);
  });
});
