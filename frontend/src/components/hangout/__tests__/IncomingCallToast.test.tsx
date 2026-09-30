// frontend/src/components/hangout/__tests__/IncomingCallToast.test.tsx
//
// Regression test for the AudioContext leak in IncomingCallToast — see
// `getSharedAudioContext` in IncomingCallToast.tsx for the bug write-up.
// Previously each ring constructed a fresh AudioContext and called
// ctx.close() in the stop fn. close() is async; on rapid invite churn
// the previous context wasn't closed yet when the next one was
// constructed, accumulating against Safari's 6-context-per-page cap and
// silently rejecting subsequent rings. The fix is a module-level
// singleton: this test pins it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, screen } from '@testing-library/react';
import type { GatewayMessage } from '../../../types/gateway';

// Mock @connorhoehn/ui-components/video — the CJS dist bundled there pulls
// its own React copy in via require(), which crashes hooks in vitest (the
// vite.config.ts alias rewriting that fixes this for dev/build only applies
// to the .ts source paths, not the published dist). We don't need the real
// banner UI for these tests — we just need a placeholder that doesn't crash.
vi.mock('@connorhoehn/ui-components/video', () => ({
  CircularIconToggle: () => null,
  UserPlusIcon: () => null,
  CallStartedBanner: ({ onJoin, onDismiss, callerName }: { onJoin?: () => void; onDismiss?: () => void; callerName?: string }) => (
    <div data-testid="mock-call-banner">
      <span>{callerName}</span>
      <button onClick={onJoin}>join</button>
      <button onClick={onDismiss}>dismiss</button>
    </div>
  ),
}));

// Import AFTER the mock so the component resolves the mocked banner.
const { IncomingCallToast, __resetSharedAudioContextForTests } = await import('../IncomingCallToast');

// ---------------------------------------------------------------------------
// AudioContext mock — we count constructor calls to assert the singleton
// ---------------------------------------------------------------------------

let audioContextCtorCalls = 0;
const liveOscillators = new Set<MockOscillator>();

class MockOscillator {
  type = 'sine';
  frequency = { value: 440 };
  onended: (() => void) | null = null;
  private _connectedTo: unknown = null;
  connect(target: unknown) { this._connectedTo = target; return target as MockOscillator; }
  disconnect() { this._connectedTo = null; }
  start(_when?: number) { liveOscillators.add(this); }
  stop(_when?: number) {
    liveOscillators.delete(this);
    if (this.onended) {
      const cb = this.onended;
      // Mirror real WebAudio: onended is fired async.
      queueMicrotask(() => cb());
    }
  }
}

class MockGain {
  gain = {
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  };
  connect(target: unknown) { return target; }
}

class MockAudioContext {
  state: 'running' | 'suspended' | 'closed' = 'running';
  currentTime = 0;
  destination = {};
  constructor() {
    audioContextCtorCalls += 1;
  }
  createOscillator() { return new MockOscillator(); }
  createGain() { return new MockGain(); }
  resume() { this.state = 'running'; return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}

beforeEach(() => {
  audioContextCtorCalls = 0;
  liveOscillators.clear();
  __resetSharedAudioContextForTests();
  // Install AudioContext on the test window. Cast through unknown — jsdom
  // doesn't ship one and TS's lib.dom types disallow the assignment.
  (window as unknown as { AudioContext: typeof MockAudioContext }).AudioContext = MockAudioContext;
  // Default matchMedia stub (prefers-reduced-motion = false). Reset
  // unconditionally so individual tests that override it don't leak
  // their state into the next test.
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    media: '',
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  __resetSharedAudioContextForTests();
});

// ---------------------------------------------------------------------------
// Gateway bus harness — mimic the onMessage/sendMessage contract
// ---------------------------------------------------------------------------

function makeBus() {
  const handlers: Array<(m: GatewayMessage) => void> = [];
  const onMessage = (h: (m: GatewayMessage) => void) => {
    handlers.push(h);
    return () => {
      const i = handlers.indexOf(h);
      if (i !== -1) handlers.splice(i, 1);
    };
  };
  const dispatch = (msg: GatewayMessage) => handlers.forEach((h) => h(msg));
  const sendMessage = vi.fn();
  return { onMessage, dispatch, sendMessage };
}

function makeInvite(callId: string, callerId = 'alice', targeted = true) {
  return {
    type: 'call',
    action: 'invite',
    data: {
      callId,
      callerId,
      callerName: 'Alice',
      lobbyName: `dm:${callerId}-bob`,
      ...(targeted ? { targetUserIds: ['bob'] } : { targetUserIds: [] }),
    },
    timestamp: Date.now(),
  } as unknown as GatewayMessage;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('IncomingCallToast — AudioContext singleton', () => {
  it('constructs AudioContext at most once across many invite swaps', async () => {
    const { onMessage, dispatch, sendMessage } = makeBus();
    render(
      <IncomingCallToast
        onMessage={onMessage}
        sendMessage={sendMessage}
        localUserId="bob"
        onJoin={() => {}}
      />,
    );

    // Simulate rapid invite churn — 5 distinct targeted invites in
    // sequence, each cancelled before the next arrives. Pre-fix this
    // would have constructed 5 separate AudioContexts.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        dispatch(makeInvite(`call-${i}`));
      });
      await act(async () => {
        // Cancel by emitting `ended` for that callId — drops it from the
        // useIncomingCalls queue, which makes `current` swap to null/next.
        dispatch({
          type: 'call',
          action: 'ended',
          data: { callId: `call-${i}`, callerId: 'alice' },
          timestamp: Date.now(),
        } as unknown as GatewayMessage);
      });
    }

    expect(audioContextCtorCalls).toBe(1);
  });

  it('does not construct an AudioContext when reduced-motion is on', async () => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as unknown as typeof window.matchMedia;

    const { onMessage, dispatch, sendMessage } = makeBus();
    render(
      <IncomingCallToast
        onMessage={onMessage}
        sendMessage={sendMessage}
        localUserId="bob"
        onJoin={() => {}}
      />,
    );
    await act(async () => {
      dispatch(makeInvite('call-rm'));
    });
    expect(audioContextCtorCalls).toBe(0);
  });

  it('reuses the existing context when invites arrive across renders', async () => {
    const { onMessage, dispatch, sendMessage } = makeBus();
    const { rerender } = render(
      <IncomingCallToast
        onMessage={onMessage}
        sendMessage={sendMessage}
        localUserId="bob"
        onJoin={() => {}}
      />,
    );

    await act(async () => {
      dispatch(makeInvite('call-a'));
    });
    expect(audioContextCtorCalls).toBe(1);

    rerender(
      <IncomingCallToast
        onMessage={onMessage}
        sendMessage={sendMessage}
        localUserId="bob"
        onJoin={() => {}}
      />,
    );

    await act(async () => {
      dispatch({
        type: 'call',
        action: 'ended',
        data: { callId: 'call-a', callerId: 'alice' },
        timestamp: Date.now(),
      } as unknown as GatewayMessage);
    });
    await act(async () => {
      dispatch(makeInvite('call-b'));
    });
    // Still one context — no leak across the invite swap.
    expect(audioContextCtorCalls).toBe(1);
  });
});

describe('IncomingCallToast — Join carries the call', () => {
  it("hands the invite's callId to onJoin, so the callee joins the caller's call rather than minting its own", async () => {
    const { onMessage, dispatch, sendMessage } = makeBus();
    const onJoin = vi.fn();
    render(
      <IncomingCallToast
        onMessage={onMessage}
        sendMessage={sendMessage}
        localUserId="bob"
        onJoin={onJoin}
      />,
    );
    await act(async () => {
      dispatch(makeInvite('call-group-1'));
    });
    await act(async () => {
      screen.getByRole('button', { name: 'join' }).click();
    });
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onJoin.mock.calls[0]![1]).toBe('call-group-1');
  });
});

// join-knock: a private (`dm:`) lobby admits the people it names, so a
// knocker is recorded as a guest of the live call BEFORE the admit goes out —
// otherwise their join is refused and no call appears for them.
describe('IncomingCallToast — Admit lets the knocker in first', () => {
  const knockFrame = () => ({
    type: 'call',
    action: 'invite',
    data: {
      callId: 'knock-1', callerId: 'bob', callerName: 'Bob',
      lobbyName: 'dm:carol:hank', targetUserIds: ['carol'], knock: true,
    },
    timestamp: Date.now(),
  } as unknown as GatewayMessage);

  it('grants the guest, then sends the admit invite to the knocker', async () => {
    const { onMessage, dispatch, sendMessage } = makeBus();
    const admitGuest = vi.fn(async () => true);
    render(<IncomingCallToast onMessage={onMessage} sendMessage={sendMessage} localUserId="carol" onJoin={vi.fn()} admitGuest={admitGuest} />);
    await act(async () => { dispatch(knockFrame()); });
    await act(async () => { screen.getByTestId('knock-admit').click(); });
    expect(admitGuest).toHaveBeenCalledWith('dm:carol:hank', 'bob');
    const admit = sendMessage.mock.calls.map((c) => c[0]).find((m) => m.admit === true);
    expect(admit).toMatchObject({ service: 'call', action: 'invite', lobbyName: 'dm:carol:hank', targetUserIds: ['bob'] });
    expect(admitGuest.mock.invocationCallOrder[0]).toBeLessThan(sendMessage.mock.invocationCallOrder.at(-1)!);
  });

  it('a refused grant sends no admit and leaves the knock on screen', async () => {
    const { onMessage, dispatch, sendMessage } = makeBus();
    render(<IncomingCallToast onMessage={onMessage} sendMessage={sendMessage} localUserId="carol" onJoin={vi.fn()} admitGuest={async () => false} />);
    await act(async () => { dispatch(knockFrame()); });
    await act(async () => { screen.getByTestId('knock-admit').click(); });
    expect(sendMessage.mock.calls.map((c) => c[0]).find((m) => m.admit === true)).toBeUndefined();
    expect(screen.getByTestId('knock-request-toast')).toBeTruthy();
  });
});
