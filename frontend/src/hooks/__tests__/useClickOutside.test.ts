// frontend/src/hooks/__tests__/useClickOutside.test.ts
//
// Tests for useClickOutside: callback fires on click outside the ref, skips
// clicks inside the ref, disabled flag suppresses the listener, and listener
// is removed on unmount.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useClickOutside } from '../useClickOutside';

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Helper — build a ref manually wired to a DOM element
// ---------------------------------------------------------------------------

import type { MutableRefObject } from 'react';

function makeRef<T extends HTMLElement>(el: T): MutableRefObject<T> {
  return { current: el };
}

function fireMouseDownOn(target: EventTarget) {
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'target', { value: target, configurable: true });
  document.dispatchEvent(event);
}

// ---------------------------------------------------------------------------
// Outside click fires callback
// ---------------------------------------------------------------------------

describe('useClickOutside — outside click', () => {
  it('calls onClickOutside when mousedown lands outside the ref', () => {
    const callback = vi.fn();

    const container = document.createElement('div');
    const outside = document.createElement('span');
    document.body.appendChild(container);
    document.body.appendChild(outside);

    const ref = makeRef(container);

    renderHook(() => useClickOutside(ref, callback));

    fireMouseDownOn(outside);
    expect(callback).toHaveBeenCalledTimes(1);

    document.body.removeChild(container);
    document.body.removeChild(outside);
  });
});

// ---------------------------------------------------------------------------
// Inside click does NOT fire callback
// ---------------------------------------------------------------------------

describe('useClickOutside — inside click', () => {
  it('does not call onClickOutside when mousedown is inside the ref', () => {
    const callback = vi.fn();

    const container = document.createElement('div');
    const inner = document.createElement('span');
    container.appendChild(inner);
    document.body.appendChild(container);

    const ref = makeRef(container);
    renderHook(() => useClickOutside(ref, callback));

    // Mousedown on inner (which is inside container)
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'target', { value: inner, configurable: true });
    document.dispatchEvent(event);

    expect(callback).not.toHaveBeenCalled();

    document.body.removeChild(container);
  });
});

// ---------------------------------------------------------------------------
// enabled=false suppresses listener
// ---------------------------------------------------------------------------

describe('useClickOutside — disabled', () => {
  it('does not attach listener when enabled=false', () => {
    const callback = vi.fn();

    const container = document.createElement('div');
    const outside = document.createElement('span');
    document.body.appendChild(container);
    document.body.appendChild(outside);

    const ref = makeRef(container);
    renderHook(() => useClickOutside(ref, callback, false));

    fireMouseDownOn(outside);
    expect(callback).not.toHaveBeenCalled();

    document.body.removeChild(container);
    document.body.removeChild(outside);
  });

  it('re-attaches listener when enabled flips from false to true', () => {
    const callback = vi.fn();

    const container = document.createElement('div');
    const outside = document.createElement('span');
    document.body.appendChild(container);
    document.body.appendChild(outside);

    const ref = makeRef(container);

    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useClickOutside(ref, callback, enabled),
      { initialProps: { enabled: false } },
    );

    fireMouseDownOn(outside);
    expect(callback).not.toHaveBeenCalled();

    rerender({ enabled: true });

    fireMouseDownOn(outside);
    expect(callback).toHaveBeenCalledTimes(1);

    document.body.removeChild(container);
    document.body.removeChild(outside);
  });
});

// ---------------------------------------------------------------------------
// Cleanup on unmount
// ---------------------------------------------------------------------------

describe('useClickOutside — cleanup', () => {
  it('removes the listener on unmount', () => {
    const callback = vi.fn();

    const container = document.createElement('div');
    const outside = document.createElement('span');
    document.body.appendChild(container);
    document.body.appendChild(outside);

    const ref = makeRef(container);
    const { unmount } = renderHook(() => useClickOutside(ref, callback));

    unmount();

    fireMouseDownOn(outside);
    expect(callback).not.toHaveBeenCalled();

    document.body.removeChild(container);
    document.body.removeChild(outside);
  });
});
