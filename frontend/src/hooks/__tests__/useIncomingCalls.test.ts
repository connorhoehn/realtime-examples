// frontend/src/hooks/__tests__/useIncomingCalls.test.ts
//
// Regression for the "late localUserId self-filter dropped real invites"
// bug. The hook's self-filter (useIncomingCalls.ts:77) compares
// `callerId === localUserId` to suppress invites the user originated
// from another tab. Before the fix, when `localUserId` arrived
// asynchronously (auth bootstrap raced the first WS frame), an invite
// landing during the gap was incorrectly self-filtered because both
// sides were "falsy" or only the localUserId-null branch was checked.
//
// The correct behavior — and what this test locks in — is:
//
//   • When localUserId is `null` (identity not yet resolved), invites
//     from any callerId should still reach the queue. Self-filter is
//     OPT-IN: it only applies once localUserId is known.
//   • Once localUserId hydrates, NEW invites where callerId === me are
//     filtered, but already-queued invites are NOT retroactively dropped.
//
// We exercise the hook directly with a synthetic onMessage bus so the
// test isolates the queue logic from any browser / DOM context.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { GatewayMessage } from '../../types/gateway';
import { useIncomingCalls } from '../useIncomingCalls';

type MessageHandler = (msg: GatewayMessage) => void;

function makeBus() {
  const handlers: MessageHandler[] = [];
  const onMessage = (h: MessageHandler) => {
    handlers.push(h);
    return () => {
      const i = handlers.indexOf(h);
      if (i !== -1) handlers.splice(i, 1);
    };
  };
  const dispatch = (msg: GatewayMessage) => {
    // Snapshot handlers — a handler that unmounts during dispatch
    // would otherwise mutate the array mid-iteration.
    for (const h of handlers.slice()) h(msg);
  };
  return { onMessage, dispatch };
}

function inviteMsg(opts: {
  callId: string;
  callerId: string;
  callerName?: string;
  targetUserIds?: string[];
  lobbyName?: string;
}): GatewayMessage {
  return {
    type: 'call',
    action: 'invite',
    data: {
      callId: opts.callId,
      callerId: opts.callerId,
      callerName: opts.callerName ?? opts.callerId,
      targetUserIds: opts.targetUserIds ?? [],
      lobbyName: opts.lobbyName ?? 'global-hangout',
    },
    timestamp: new Date().toISOString(),
  } as GatewayMessage;
}

beforeEach(() => {
  // Silence the hook's console.info breadcrumbs in the test output.
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useIncomingCalls — late localUserId self-filter', () => {
  it('invite arriving with localUserId=null is NOT self-filtered (queued)', () => {
    const bus = makeBus();
    const { result } = renderHook(() =>
      useIncomingCalls({
        onMessage: bus.onMessage,
        localUserId: null, // identity not yet resolved
      }),
    );

    expect(result.current.current).toBeNull();

    act(() => {
      bus.dispatch(
        inviteMsg({
          callId: 'call-late-1',
          callerId: 'dev-hank',
          targetUserIds: ['dev-bob'],
        }),
      );
    });

    expect(
      result.current.current,
      'invite arriving before localUserId hydrates must still queue',
    ).not.toBeNull();
    expect(result.current.current?.callId).toBe('call-late-1');
    // `targeted` requires localUserId to match, which it can't when null —
    // banner copy should fall through to broadcast styling but the invite
    // still rings.
    expect(result.current.current?.targeted).toBe(false);
  });

  it('once localUserId is known, NEW self-invites are filtered (existing queue is preserved)', () => {
    const bus = makeBus();
    let localUserId: string | null = null;
    const { result, rerender } = renderHook(() =>
      useIncomingCalls({
        onMessage: bus.onMessage,
        localUserId,
      }),
    );

    // First invite arrives with no identity → queued.
    act(() => {
      bus.dispatch(
        inviteMsg({
          callId: 'call-pre-identity',
          callerId: 'dev-bob', // arguably my own (if I am bob), but unknown
          targetUserIds: ['dev-bob'],
        }),
      );
    });
    expect(result.current.current?.callId).toBe('call-pre-identity');

    // Identity hydrates: I'm Bob.
    localUserId = 'dev-bob';
    rerender();

    // Existing queue head must NOT be retroactively dropped — the user
    // already saw the toast, and silently dropping it would be surprising.
    expect(
      result.current.current?.callId,
      'identity hydrating after the fact should not retroactively drop queued invites',
    ).toBe('call-pre-identity');

    // NEW invite where callerId === me is filtered.
    act(() => {
      bus.dispatch(
        inviteMsg({
          callId: 'call-self',
          callerId: 'dev-bob',
          targetUserIds: ['dev-carol'],
        }),
      );
    });
    // Head is still the pre-identity invite (the self-invite never queued).
    expect(result.current.current?.callId).toBe('call-pre-identity');

    // NEW invite from someone else queues normally.
    act(() => {
      bus.dispatch(
        inviteMsg({
          callId: 'call-from-hank',
          callerId: 'dev-hank',
          targetUserIds: ['dev-bob'],
        }),
      );
    });

    // Drain the head; the hank invite should auto-promote.
    act(() => {
      result.current.dismiss();
    });
    expect(result.current.current?.callId).toBe('call-from-hank');
    // targeted flips on once localUserId matches.
    expect(result.current.current?.targeted).toBe(true);
  });
});
