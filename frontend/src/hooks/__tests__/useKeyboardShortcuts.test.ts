// frontend/src/hooks/__tests__/useKeyboardShortcuts.test.ts
//
// Tests for useKeyboardShortcuts: handler invocation on matching key/modifiers,
// skipping editable targets (input/textarea/contentEditable), preventDefault
// default vs opt-out, and listener cleanup on unmount.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useKeyboardShortcuts } from '../useKeyboardShortcuts';

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Helper — fire a keydown event
// ---------------------------------------------------------------------------

function fireKeyDown(opts: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  target?: EventTarget;
}) {
  const event = new KeyboardEvent('keydown', {
    key: opts.key,
    metaKey: opts.metaKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    altKey: opts.altKey ?? false,
    bubbles: true,
    cancelable: true,
  });
  // jsdom doesn't allow setting .target directly; dispatch from document
  if (opts.target) {
    (opts.target as HTMLElement).dispatchEvent(event);
  } else {
    window.dispatchEvent(event);
  }
  return event;
}

// ---------------------------------------------------------------------------
// Basic handler invocation
// ---------------------------------------------------------------------------

describe('useKeyboardShortcuts — handler invocation', () => {
  it('calls the handler when the key matches', () => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key: 's', handler }]),
    );

    fireKeyDown({ key: 's' });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('key matching is case-insensitive', () => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key: 'S', handler }]),
    );

    fireKeyDown({ key: 's' });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does NOT call handler when a different key is pressed', () => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key: 's', handler }]),
    );

    fireKeyDown({ key: 'a' });
    expect(handler).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Modifier requirements
// ---------------------------------------------------------------------------

describe('useKeyboardShortcuts — modifier matching', () => {
  it('requires metaKey (or ctrlKey) when meta:true', () => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key: 's', meta: true, handler }]),
    );

    fireKeyDown({ key: 's' }); // no meta → skip
    expect(handler).not.toHaveBeenCalled();

    fireKeyDown({ key: 's', metaKey: true }); // with meta → fire
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('accepts ctrlKey as alternative to metaKey when meta:true', () => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key: 's', meta: true, handler }]),
    );

    fireKeyDown({ key: 's', ctrlKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('requires shiftKey when shift:true', () => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key: 'f', shift: true, handler }]),
    );

    fireKeyDown({ key: 'f' });
    expect(handler).not.toHaveBeenCalled();

    fireKeyDown({ key: 'f', shiftKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('requires altKey when alt:true', () => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key: 'p', alt: true, handler }]),
    );

    fireKeyDown({ key: 'p' });
    expect(handler).not.toHaveBeenCalled();

    fireKeyDown({ key: 'p', altKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Editable target — shortcuts skipped
// ---------------------------------------------------------------------------

describe('useKeyboardShortcuts — editable targets skipped', () => {
  it('skips handler when event target is an input', () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ key: 's', handler }]));

    const input = document.createElement('input');
    document.body.appendChild(input);
    fireKeyDown({ key: 's', target: input });
    document.body.removeChild(input);

    expect(handler).not.toHaveBeenCalled();
  });

  it('skips handler when event target is a textarea', () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ key: 's', handler }]));

    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    fireKeyDown({ key: 's', target: ta });
    document.body.removeChild(ta);

    expect(handler).not.toHaveBeenCalled();
  });

  it('fires handler when target is a regular div (non-editable)', () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ key: 's', handler }]));

    const div = document.createElement('div');
    document.body.appendChild(div);
    fireKeyDown({ key: 's', target: div });
    document.body.removeChild(div);

    // Regular div is NOT editable → handler fires
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// preventDefault behaviour
// ---------------------------------------------------------------------------

describe('useKeyboardShortcuts — preventDefault', () => {
  it('calls preventDefault by default', () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ key: 's', handler }]));

    const event = new KeyboardEvent('keydown', { key: 's', cancelable: true });
    const spy = vi.spyOn(event, 'preventDefault');
    window.dispatchEvent(event);

    expect(spy).toHaveBeenCalled();
  });

  it('does NOT call preventDefault when preventDefault:false', () => {
    const handler = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ key: 's', handler, preventDefault: false }]),
    );

    const event = new KeyboardEvent('keydown', { key: 's', cancelable: true });
    const spy = vi.spyOn(event, 'preventDefault');
    window.dispatchEvent(event);

    expect(spy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Cleanup on unmount
// ---------------------------------------------------------------------------

describe('useKeyboardShortcuts — cleanup', () => {
  it('stops calling the handler after the hook unmounts', () => {
    const handler = vi.fn();
    const { unmount } = renderHook(() =>
      useKeyboardShortcuts([{ key: 's', handler }]),
    );

    unmount();
    fireKeyDown({ key: 's' });

    expect(handler).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Multiple shortcuts
// ---------------------------------------------------------------------------

describe('useKeyboardShortcuts — multiple shortcuts', () => {
  it('fires the correct handler for each shortcut', () => {
    const handlerA = vi.fn();
    const handlerB = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([
        { key: 'a', handler: handlerA },
        { key: 'b', handler: handlerB },
      ]),
    );

    fireKeyDown({ key: 'a' });
    expect(handlerA).toHaveBeenCalledTimes(1);
    expect(handlerB).not.toHaveBeenCalled();

    fireKeyDown({ key: 'b' });
    expect(handlerB).toHaveBeenCalledTimes(1);
  });

  it('stops after the first matching shortcut (no double-fire)', () => {
    const handlerA = vi.fn();
    const handlerB = vi.fn();
    // Two shortcuts with the same key — only first should fire
    renderHook(() =>
      useKeyboardShortcuts([
        { key: 'z', handler: handlerA },
        { key: 'z', handler: handlerB },
      ]),
    );

    fireKeyDown({ key: 'z' });
    expect(handlerA).toHaveBeenCalledTimes(1);
    expect(handlerB).not.toHaveBeenCalled();
  });
});
