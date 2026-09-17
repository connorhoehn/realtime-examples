import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useNarrowViewport, NARROW_VIEWPORT_PX } from '../useNarrowViewport';

// The chat rail is a fixed width and never yields, so every pixel a narrowing
// window takes comes out of the transcript. At 500px that left ~120px of
// conversation with author names truncated to "Ha…".

type Listener = (e: MediaQueryListEvent) => void;

function stubMatchMedia(initial: boolean) {
  const listeners = new Set<Listener>();
  let matches = initial;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches,
    media: query,
    addEventListener: (_: string, l: Listener) => listeners.add(l),
    removeEventListener: (_: string, l: Listener) => listeners.delete(l),
  }));
  return {
    cross(next: boolean) {
      matches = next;
      for (const l of listeners) l({ matches: next } as MediaQueryListEvent);
    },
    get listenerCount() { return listeners.size; },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('useNarrowViewport', () => {
  it('is false on a window with room for both', () => {
    stubMatchMedia(false);
    expect(renderHook(() => useNarrowViewport()).result.current).toBe(false);
  });

  it('is true once the window is under the threshold', () => {
    stubMatchMedia(true);
    expect(renderHook(() => useNarrowViewport()).result.current).toBe(true);
  });

  it('follows the window across the threshold', () => {
    const mq = stubMatchMedia(false);
    const { result } = renderHook(() => useNarrowViewport());
    act(() => mq.cross(true));
    expect(result.current).toBe(true);
    act(() => mq.cross(false));
    expect(result.current).toBe(false);
  });

  it('stops listening when unmounted', () => {
    const mq = stubMatchMedia(false);
    const { unmount } = renderHook(() => useNarrowViewport());
    expect(mq.listenerCount).toBe(1);
    unmount();
    expect(mq.listenerCount).toBe(0);
  });

  it('degrades to "not narrow" where matchMedia does not exist', () => {
    // Rather than throwing: a browser without it is not a narrow browser, and
    // the rail's stored preference still applies.
    vi.stubGlobal('matchMedia', undefined);
    expect(renderHook(() => useNarrowViewport()).result.current).toBe(false);
  });

  it('derives its threshold from the layout, not a design scale', () => {
    expect(NARROW_VIEWPORT_PX).toBe(860);
  });
});
