// frontend/src/hooks/__tests__/usePrefersReducedMotion.test.ts
//
// Tests for usePrefersReducedMotion: initial value reflects matchMedia.matches,
// re-renders when the media query fires a change event.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePrefersReducedMotion } from '../usePrefersReducedMotion';

// ---------------------------------------------------------------------------
// matchMedia stub — jsdom doesn't implement it natively
// ---------------------------------------------------------------------------

type ChangeListener = () => void;

function makeMatchMediaMock(initialMatches: boolean) {
  const listeners: ChangeListener[] = [];
  let matches = initialMatches;

  const mq = {
    get matches() { return matches; },
    addEventListener: vi.fn((_: string, fn: ChangeListener) => listeners.push(fn)),
    removeEventListener: vi.fn((_: string, fn: ChangeListener) => {
      const idx = listeners.indexOf(fn);
      if (idx !== -1) listeners.splice(idx, 1);
    }),
    /** Test helper — simulate the query firing a change */
    trigger(newMatches: boolean) {
      matches = newMatches;
      for (const fn of listeners) fn();
    },
  };

  return mq;
}

let mqMock: ReturnType<typeof makeMatchMediaMock>;

beforeEach(() => {
  mqMock = makeMatchMediaMock(false);
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue(mqMock));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Initial value
// ---------------------------------------------------------------------------

describe('usePrefersReducedMotion — initial value', () => {
  it('returns false when matchMedia.matches is false', () => {
    mqMock = makeMatchMediaMock(false);
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue(mqMock));

    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(false);
  });

  it('returns true when matchMedia.matches is true', () => {
    mqMock = makeMatchMediaMock(true);
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue(mqMock));

    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Reactive updates
// ---------------------------------------------------------------------------

describe('usePrefersReducedMotion — reactive updates', () => {
  it('updates to true when the media query fires with matches=true', () => {
    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(false);

    act(() => { mqMock.trigger(true); });
    expect(result.current).toBe(true);
  });

  it('updates back to false when media query fires with matches=false', () => {
    mqMock = makeMatchMediaMock(true);
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue(mqMock));

    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(true);

    act(() => { mqMock.trigger(false); });
    expect(result.current).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

describe('usePrefersReducedMotion — cleanup', () => {
  it('removes the change listener on unmount', () => {
    const { unmount } = renderHook(() => usePrefersReducedMotion());
    unmount();
    expect(mqMock.removeEventListener).toHaveBeenCalledTimes(1);
  });

  it('does not update after unmount', () => {
    const { result, unmount } = renderHook(() => usePrefersReducedMotion());
    unmount();

    // Should not throw or update after unmount
    act(() => { mqMock.trigger(true); });
    expect(result.current).toBe(false);
  });
});
