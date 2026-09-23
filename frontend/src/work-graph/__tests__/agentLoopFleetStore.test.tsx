import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLEET_POLL_MS, refreshAgentLoopFleets, useAgentLoopFleet } from '../agentLoopFleet';
import { runIdOfFrame } from '../runChannelSignal';

const options = { idToken: 'tok', personId: 'dev-connor', day: '2026-09-23', timezone: 'America/New_York', enabled: true };
let fetchMock: ReturnType<typeof vi.fn>;
let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ loops: [{ runId: 'r1', status: 'completed' }] }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe('one shared fleet poller (NFR #10)', () => {
  it('two consumers of the same listing make one request, then one per 30 s', async () => {
    const a = renderHook(() => useAgentLoopFleet(options));
    const b = renderHook(() => useAgentLoopFleet(options));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(b.result.current.loops.map((loop) => loop.runId)).toEqual(['r1']);
    await flush(FLEET_POLL_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flush(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    a.unmount(); b.unmount();
  });

  it('stops polling while the tab is hidden and re-reads on return', async () => {
    const hook = renderHook(() => useAgentLoopFleet(options));
    await flush();
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await flush(FLEET_POLL_MS * 4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  it('a started loop re-reads the listing now, once for a burst', async () => {
    const hook = renderHook(() => useAgentLoopFleet(options));
    await flush();
    refreshAgentLoopFleets(); refreshAgentLoopFleets(); refreshAgentLoopFleets();
    await flush(500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    hook.unmount();
  });
});

describe('runIdOfFrame', () => {
  it('reads the run from the channel, else the payload', () => {
    expect(runIdOfFrame({ channel: 'pipeline:run:abc', payload: {} })).toBe('abc');
    expect(runIdOfFrame({ channel: 'pipeline:all', payload: { runId: 'xyz' } })).toBe('xyz');
    expect(runIdOfFrame({ payload: null })).toBeNull();
  });
});
