// frontend/src/components/pipelines/chaos/__tests__/chaosState.test.ts
//
// Tests for chaosState module singleton: getChaosState, setChaosState (merge +
// listener notification), resetChaosState, subscribeChaosState (unsubscribe,
// multiple listeners, error isolation).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getChaosState,
  setChaosState,
  resetChaosState,
  subscribeChaosState,
} from '../chaosState';

beforeEach(() => {
  resetChaosState();
});

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe('chaosState — initial state', () => {
  it('starts with injectedLatencyMs=0', () => {
    expect(getChaosState().injectedLatencyMs).toBe(0);
  });

  it('starts with injectedFailureRate=0', () => {
    expect(getChaosState().injectedFailureRate).toBe(0);
  });

  it('starts with paused=false', () => {
    expect(getChaosState().paused).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getChaosState / setChaosState
// ---------------------------------------------------------------------------

describe('getChaosState', () => {
  it('reflects updates made via setChaosState', () => {
    setChaosState({ injectedLatencyMs: 200 });
    expect(getChaosState().injectedLatencyMs).toBe(200);
  });
});

describe('setChaosState', () => {
  it('merges partial patch — preserves untouched fields', () => {
    setChaosState({ injectedLatencyMs: 100, injectedFailureRate: 0.5 });
    setChaosState({ paused: true });
    const state = getChaosState();
    expect(state.injectedLatencyMs).toBe(100);
    expect(state.injectedFailureRate).toBe(0.5);
    expect(state.paused).toBe(true);
  });

  it('overwrites a field on successive calls', () => {
    setChaosState({ injectedLatencyMs: 100 });
    setChaosState({ injectedLatencyMs: 999 });
    expect(getChaosState().injectedLatencyMs).toBe(999);
  });
});

// ---------------------------------------------------------------------------
// resetChaosState
// ---------------------------------------------------------------------------

describe('resetChaosState', () => {
  it('restores all fields to initial values', () => {
    setChaosState({ injectedLatencyMs: 500, injectedFailureRate: 0.9, paused: true });
    resetChaosState();
    const state = getChaosState();
    expect(state.injectedLatencyMs).toBe(0);
    expect(state.injectedFailureRate).toBe(0);
    expect(state.paused).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// subscribeChaosState
// ---------------------------------------------------------------------------

describe('subscribeChaosState', () => {
  it('listener is called with the new state on setChaosState', () => {
    const listener = vi.fn();
    subscribeChaosState(listener);
    setChaosState({ injectedLatencyMs: 300 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ injectedLatencyMs: 300 }));
  });

  it('unsubscribe removes the listener', () => {
    const listener = vi.fn();
    const unsub = subscribeChaosState(listener);
    unsub();
    setChaosState({ paused: true });
    expect(listener).not.toHaveBeenCalled();
  });

  it('multiple listeners are all called', () => {
    const l1 = vi.fn();
    const l2 = vi.fn();
    subscribeChaosState(l1);
    subscribeChaosState(l2);
    setChaosState({ injectedFailureRate: 0.3 });
    expect(l1).toHaveBeenCalledTimes(1);
    expect(l2).toHaveBeenCalledTimes(1);
  });

  it('error in one listener does not prevent others from being called', () => {
    const badListener = vi.fn(() => { throw new Error('listener threw'); });
    const goodListener = vi.fn();
    subscribeChaosState(badListener);
    subscribeChaosState(goodListener);
    // Should not throw despite badListener throwing
    expect(() => setChaosState({ paused: true })).not.toThrow();
    expect(goodListener).toHaveBeenCalledTimes(1);
  });

  it('resetChaosState also notifies listeners', () => {
    const listener = vi.fn();
    subscribeChaosState(listener);
    resetChaosState();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
