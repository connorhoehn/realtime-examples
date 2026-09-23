// frontend/src/components/doc-editor/__tests__/CanvasGutterPreference.test.ts
//
// The margin toggle is CONTROLLED by CanvasDocumentView on purpose, so the host
// can persist it. This is the host keeping its side of that bargain: a
// preference that forgot itself on navigation would make the toggle pointless.

import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useGutterPreference } from '../canvas/useGutterPreference';

const KEY = 'doc-editor:canvas:gutter-visible';

describe('useGutterPreference', () => {
  beforeEach(() => localStorage.clear());

  it('starts closed when nobody has chosen (WS-H: the mockup shows "Comments 3" and no margin)', () => {
    // The threads stay discoverable: marks in the prose open a ghost card,
    // "Open thread" opens the margin, and the Comments tab lists them.
    expect(renderHook(() => useGutterPreference()).result.current.visible).toBe(false);
  });

  it('honours an explicit "on"', () => {
    localStorage.setItem(KEY, '1');
    expect(renderHook(() => useGutterPreference()).result.current.visible).toBe(true);
  });

  it('remembers a hidden gutter across a remount', () => {
    localStorage.setItem(KEY, '1');
    const first = renderHook(() => useGutterPreference());
    act(() => first.result.current.toggle());
    expect(first.result.current.visible).toBe(false);
    expect(localStorage.getItem(KEY)).toBe('0');

    // A second mount is what a navigation looks like to this hook.
    expect(renderHook(() => useGutterPreference()).result.current.visible).toBe(false);
  });

  it('comes back on and stays on', () => {
    localStorage.setItem(KEY, '0');
    const { result } = renderHook(() => useGutterPreference());
    act(() => result.current.toggle());
    expect(result.current.visible).toBe(true);
    expect(renderHook(() => useGutterPreference()).result.current.visible).toBe(true);
  });
});
