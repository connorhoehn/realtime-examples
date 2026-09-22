import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';

// `findBy*` / `waitFor` default to a 1s budget. On a loaded machine (several
// vitest workers, a Vite build and a dev server at once — load average ~11
// while the migration loops ran on 2026-09-22) the FIRST page test in a file
// pays the cold module transform inside that budget and times out at
// ~1000ms; the same file passes on the rerun. Five minutes of hunting for a
// regression that was not there. Raise the budget: a real hang still fails,
// it just takes 5s to say so.
configure({ asyncUtilTimeout: 5000 });

// Node >=22 ships an experimental built-in `localStorage` global (gated by
// `--localstorage-file`). When vitest's jsdom environment populates the
// global scope it does NOT override `localStorage` / `sessionStorage`, so
// Node's broken stub leaks through and shadows the real jsdom Storage.
// Symptom: `TypeError: localStorage.setItem is not a function`.
//
// Fix: pull the real Storage objects off the jsdom window vitest exposes
// at `window.jsdom` and install them on globalThis. This restores a working
// localStorage / sessionStorage for every test, isolated per worker.
{
  const jsdom = (globalThis as { jsdom?: { window: Window } }).jsdom
    ?? (typeof window !== 'undefined' ? (window as unknown as { jsdom?: { window: Window } }).jsdom : undefined);
  if (jsdom?.window) {
    Object.defineProperty(globalThis, 'localStorage', {
      value: jsdom.window.localStorage,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: jsdom.window.sessionStorage,
      writable: true,
      configurable: true,
    });
  }
}

// jsdom doesn't implement window.matchMedia; stub it so hooks like
// usePrefersReducedMotion don't throw.
if (typeof window !== 'undefined' && !window.matchMedia) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

// jsdom doesn't implement ResizeObserver; React Flow uses it to measure the
// canvas viewport. A no-op stub is enough for unit tests that don't depend on
// real layout measurements.
if (typeof globalThis !== 'undefined' && !(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).ResizeObserver = ResizeObserverStub;
}

// jsdom gives Range no geometry, and text nodes no getClientRects at all.
// ProseMirror measures the caret on every focused dispatch (scrollToSelection
// → coordsAtPos), so without these an accept/reject that focuses the editor
// throws asynchronously — after the test has passed, as an uncaught exception.
// Empty rects are the honest answer here: these suites assert on document
// state, never on layout.
if (typeof window !== 'undefined') {
  const emptyRect = () => ({
    x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0,
    toJSON: () => ({}),
  }) as DOMRect;
  const emptyList = () => {
    const list = [] as unknown as DOMRectList;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (list as any).item = () => null;
    return list;
  };
  if (!Range.prototype.getClientRects) Range.prototype.getClientRects = emptyList;
  if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = emptyRect;
  if (!(Text.prototype as unknown as { getClientRects?: unknown }).getClientRects) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (Text.prototype as any).getClientRects = emptyList;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (Text.prototype as any).getBoundingClientRect = emptyRect;
  }
}
