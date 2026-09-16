// frontend/src/hooks/__tests__/callLogGaps.test.tsx
//
// The two holes the Calls page showed in the running app, both locked down:
//
//   1. Only rings were logged. Room mode and every joiner short-circuit
//      HangoutSession's `invite` broadcast, so joining a room or the shared
//      hangout emitted no `call` frame — nothing for useCallLogReporter to
//      overhear, and no row at all. `useJoinedCallLog` reports the join
//      itself.
//   2. An outgoing ring nobody answered stayed `ringing` forever, because
//      only the CALLEE's tab ran the sixty-second clock. The caller's tab
//      now runs it too for any invite it sees itself send.
//
// Both hooks POST through `reportCallEvent`, so that is what these assert on.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { GatewayMessage } from '../../types/gateway';
import type { CallEventReport } from '../useCallLog';

const reported: CallEventReport[] = [];
vi.mock('../useCallLog', async () => {
  const actual = await vi.importActual<typeof import('../useCallLog')>('../useCallLog');
  return {
    ...actual,
    reportCallEvent: (_token: string, event: CallEventReport) => {
      reported.push(event);
      return Promise.resolve();
    },
  };
});

const { useJoinedCallLog } = await import('../useJoinedCallLog');
const { useCallLogReporter } = await import('../useCallLogReporter');

type MessageHandler = (msg: GatewayMessage) => void;

function makeBus() {
  const handlers: MessageHandler[] = [];
  return {
    onMessage: (h: MessageHandler) => {
      handlers.push(h);
      return () => {
        const i = handlers.indexOf(h);
        if (i !== -1) handlers.splice(i, 1);
      };
    },
    dispatch: (msg: GatewayMessage) => { for (const h of [...handlers]) h(msg); },
  };
}

const invite = (over: Record<string, unknown>) => ({
  type: 'call',
  action: 'invite',
  timestamp: '2026-09-16T01:39:31.269Z',
  data: { callId: 'c1', callerId: 'eve', lobbyName: 'dm:eve:ana', targetUserIds: ['ana'], ...over },
}) as unknown as GatewayMessage;

beforeEach(() => { reported.length = 0; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('a call you joined reaches the log', () => {
  const opts = {
    idToken: 'tok', userId: 'eve', displayName: 'Eve',
    callId: 'call-1', lobbyName: 'room:design-standup', audioOnly: false, isJoined: false,
  };

  it('reports the join for a room, naming the place and nobody else', () => {
    const { rerender } = renderHook((p: typeof opts) => useJoinedCallLog(p), { initialProps: opts });
    expect(reported).toHaveLength(0); // not yet connected — attendance is not a claim you make on hope
    rerender({ ...opts, isJoined: true });
    expect(reported).toEqual([expect.objectContaining({
      callId: 'call-1',
      action: 'joined',
      callerId: 'eve',
      lobbyName: 'room:design-standup',
      // A place is not a person: no targets, so the server writes only my row.
      targetUserIds: [],
    })]);
  });

  it('reports the join for the shared hangout, and an end when the session goes', () => {
    const shared = { ...opts, lobbyName: 'global-hangout', isJoined: true };
    const { unmount } = renderHook((p: typeof opts) => useJoinedCallLog(p), { initialProps: shared });
    expect(reported.map((e) => e.action)).toEqual(['joined']);
    unmount();
    expect(reported.map((e) => e.action)).toEqual(['joined', 'ended']);
  });

  it('stays out of a dm call — its ring frames already write both rows', () => {
    renderHook((p: typeof opts) => useJoinedCallLog(p), {
      initialProps: { ...opts, lobbyName: 'dm:eve:ana', isJoined: true },
    });
    expect(reported).toHaveLength(0);
  });

  it('does not report an end for a session that never reported a join', () => {
    const { unmount } = renderHook((p: typeof opts) => useJoinedCallLog(p), { initialProps: opts });
    unmount();
    expect(reported).toHaveLength(0);
  });
});

describe('an outgoing call nobody answers resolves', () => {
  it('reports missed when the ring this tab sent runs out', () => {
    const bus = makeBus();
    renderHook(() => useCallLogReporter({ onMessage: bus.onMessage, idToken: 'tok', userId: 'eve', ringTtlMs: 60_000 }));
    act(() => { bus.dispatch(invite({})); });
    expect(reported.map((e) => e.action)).toEqual(['invite']);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(reported.map((e) => e.action)).toEqual(['invite', 'missed']);
    // Named on the callee's row too: the report the callee's own clock
    // would have filed, so both ends agree without a second round-trip.
    expect(reported[1]).toMatchObject({ callId: 'c1', callerId: 'eve', targetUserIds: ['ana'] });
  });

  it('resolves the shared hangout ambient ring, which names nobody', () => {
    const bus = makeBus();
    renderHook(() => useCallLogReporter({ onMessage: bus.onMessage, idToken: 'tok', userId: 'eve', ringTtlMs: 60_000 }));
    act(() => { bus.dispatch(invite({ lobbyName: 'global-hangout', targetUserIds: [] })); });
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(reported.map((e) => e.action)).toEqual(['invite', 'missed']);
    expect(reported[1]).toMatchObject({ lobbyName: 'global-hangout', targetUserIds: [] });
  });

  it('does not call it missed once somebody answers', () => {
    const bus = makeBus();
    renderHook(() => useCallLogReporter({ onMessage: bus.onMessage, idToken: 'tok', userId: 'eve', ringTtlMs: 60_000 }));
    act(() => { bus.dispatch(invite({})); });
    act(() => { bus.dispatch({ ...(invite({}) as unknown as Record<string, unknown>), action: 'accepted', timestamp: '2026-09-16T01:39:40.000Z' } as unknown as GatewayMessage); });
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(reported.map((e) => e.action)).toEqual(['invite', 'accepted']);
  });

  it('still runs the callee clock for a ring aimed at this person', () => {
    const bus = makeBus();
    renderHook(() => useCallLogReporter({ onMessage: bus.onMessage, idToken: 'tok', userId: 'ana', ringTtlMs: 60_000 }));
    act(() => { bus.dispatch(invite({})); });
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(reported[1]).toMatchObject({ action: 'missed', callerId: 'eve', targetUserIds: ['ana'] });
  });
});
