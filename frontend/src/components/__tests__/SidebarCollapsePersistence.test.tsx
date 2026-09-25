/**
 * The sidebar's collapsed/open choice survives a reload, and is made PER
 * SURFACE.
 *
 * The control already existed and worked — it reset to open on every load, so
 * collapsing was something you did again and again and it never stayed done.
 * A preference the app forgets is not a preference, which is why this read as
 * "there is no option to collapse the sidebar".
 *
 * Then the Pipelines and Documents mockups started the rail folded: on those
 * surfaces the page is its own navigation. Social keeps it open. Someone who
 * expands it on Pipelines should find it expanded on Pipelines next time, and
 * should not find Social folded because of it.
 *
 * The reads MUST be guarded: localStorage throws outright in some contexts (a
 * private window with site data blocked, a thumbnail renderer), and the shell
 * has to mount there — an unreadable preference is simply the default.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import {
  documentsRailDefaultOpen,
  readSidebarOpen,
  sidebarStorageKey,
  sidebarSurfaceFor,
  writeSidebarOpen,
} from '../sidebarPreference';
import { useFullBleedRoute, type AppChromeContext } from '../AppLayout';

const memoryStore = (initial: Record<string, string> = {}) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    read: (k: string) => map.get(k) ?? null,
  };
};

describe('which surface a route is on', () => {
  it('puts the Pipelines directory and everything under it on pipelines', () => {
    expect(sidebarSurfaceFor('/pipelines')).toBe('pipelines');
    expect(sidebarSurfaceFor('/pipelines/abc/runs/r1')).toBe('pipelines');
  });

  it('puts the documents explorer and every document on documents', () => {
    expect(sidebarSurfaceFor('/documents')).toBe('documents');
    expect(sidebarSurfaceFor('/documents/inbox')).toBe('documents');
    expect(sidebarSurfaceFor('/documents/doc-1')).toBe('documents');
  });

  it('leaves Social, the previews and the rest on the workspace', () => {
    expect(sidebarSurfaceFor('/social/chat')).toBe('workspace');
    expect(sidebarSurfaceFor('/social/inbox')).toBe('workspace');
    expect(sidebarSurfaceFor('/')).toBe('workspace');
    // Adjacent names are not the same surface.
    expect(sidebarSurfaceFor('/document-types')).toBe('workspace');
  });
});

describe('the default per surface, when nothing has been chosen', () => {
  it('opens on the workspace (Social)', () => {
    expect(readSidebarOpen(memoryStore(), 'workspace')).toBe(true);
  });

  it('starts folded to the icon rail on Pipelines', () => {
    expect(readSidebarOpen(memoryStore(), 'pipelines')).toBe(false);
  });

  it('starts folded to the icon rail on Documents', () => {
    expect(readSidebarOpen(memoryStore(), 'documents')).toBe(false);
  });
});

describe('remembering the sidebar', () => {
  it('keeps the pre-split key for the workspace, so an older choice still applies', () => {
    expect(sidebarStorageKey('workspace')).toBe('gw:shell:sidebar');
    expect(readSidebarOpen(memoryStore({ 'gw:shell:sidebar': 'collapsed' }), 'workspace')).toBe(false);
    expect(readSidebarOpen(memoryStore({ 'gw:shell:sidebar': 'open' }), 'workspace')).toBe(true);
  });

  it('a user who expands it on Pipelines finds it expanded on Pipelines', () => {
    const store = memoryStore();
    writeSidebarOpen(store, 'pipelines', true);
    expect(store.read('gw:shell:sidebar:pipelines')).toBe('open');
    expect(readSidebarOpen(store, 'pipelines')).toBe(true);
  });

  it('round-trips a collapse on the workspace', () => {
    const store = memoryStore();
    writeSidebarOpen(store, 'workspace', false);
    expect(store.read('gw:shell:sidebar')).toBe('collapsed');
    expect(readSidebarOpen(store, 'workspace')).toBe(false);
  });

  it('a choice on one surface does not move another', () => {
    const store = memoryStore();
    writeSidebarOpen(store, 'pipelines', true);
    expect(readSidebarOpen(store, 'documents')).toBe(false);
    expect(readSidebarOpen(store, 'workspace')).toBe(true);
    writeSidebarOpen(store, 'workspace', false);
    expect(readSidebarOpen(store, 'pipelines')).toBe(true);
  });

  // Only the two recognised values count. Anything else — a stale value from
  // an older format, junk from another tab — falls back to the surface's own
  // default rather than hiding or forcing the navigation.
  it('treats an unrecognised value as the surface default', () => {
    expect(readSidebarOpen(memoryStore({ 'gw:shell:sidebar': 'yes' }), 'workspace')).toBe(true);
    expect(readSidebarOpen(memoryStore({ 'gw:shell:sidebar:pipelines': 'yes' }), 'pipelines')).toBe(false);
  });

  it('falls back to the default when storage THROWS rather than failing the shell', () => {
    const hostile = { getItem: () => { throw new Error('site data blocked'); } };
    expect(readSidebarOpen(hostile, 'workspace')).toBe(true);
    expect(readSidebarOpen(hostile, 'pipelines')).toBe(false);
  });

  it('falls back to the default when storage is unreachable altogether', () => {
    expect(readSidebarOpen(null, 'workspace')).toBe(true);
    expect(readSidebarOpen(null, 'documents')).toBe(false);
  });

  it('does not blow up when a write is refused', () => {
    const hostile = { setItem: () => { throw new Error('quota exceeded'); } };
    expect(() => writeSidebarOpen(hostile, 'workspace', false)).not.toThrow();
  });
});

/**
 * A route's claim on the frame goes through the NON-remembering setter. A
 * diagram folding the rail for its canvas is not the user saying they want it
 * folded; if it wrote the preference, opening a diagram once would undo an
 * "expanded on Documents" choice for good.
 */
describe('useFullBleedRoute and the preference', () => {
  function chromeStub(): AppChromeContext {
    return {
      dockedVideoDocId: null,
      setDockedVideoDocId: vi.fn(),
      sidebarOpen: true,
      setSidebarOpen: vi.fn(),
      setSidebarOpenForRoute: vi.fn(),
      fullBleed: false,
      setFullBleed: vi.fn(),
      activityEvents: [],
      openNewDocument: vi.fn(),
    };
  }

  function wrapperFor(chrome: AppChromeContext) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return (
        <MemoryRouter initialEntries={['/documents/doc-1']}>
          <Routes>
            <Route element={<Outlet context={chrome} />}>
              <Route path="*" element={children} />
            </Route>
          </Routes>
        </MemoryRouter>
      );
    };
  }

  it('folds the rail through the route setter, never the remembered one, and puts it back', () => {
    const chrome = chromeStub();
    const { unmount } = renderHook(() => useFullBleedRoute(), { wrapper: wrapperFor(chrome) });
    expect(chrome.setSidebarOpenForRoute).toHaveBeenCalledWith(false);
    expect(chrome.setFullBleed).toHaveBeenCalledWith(true);
    expect(chrome.setSidebarOpen).not.toHaveBeenCalled();
    unmount();
    expect(chrome.setSidebarOpenForRoute).toHaveBeenLastCalledWith(true);
    expect(chrome.setFullBleed).toHaveBeenLastCalledWith(false);
  });

  it('with collapseSidebar: false, claims only the padding — the surface default and the user decide the rail', () => {
    const chrome = chromeStub();
    const { unmount } = renderHook(() => useFullBleedRoute(true, { collapseSidebar: false }), { wrapper: wrapperFor(chrome) });
    expect(chrome.setFullBleed).toHaveBeenCalledWith(true);
    expect(chrome.setSidebarOpenForRoute).not.toHaveBeenCalled();
    expect(chrome.setSidebarOpen).not.toHaveBeenCalled();
    unmount();
    expect(chrome.setSidebarOpenForRoute).not.toHaveBeenCalled();
  });
});

// WS-K (the All documents mockup): the Workspace rail opens on the All
// documents page from 1440px, folds below it and on every other Documents
// route, and a stored choice still wins.
describe('documentsRailDefaultOpen', () => {
  it('opens on /documents at 1440px and up only', () => {
    expect(documentsRailDefaultOpen('/documents', 1440)).toBe(true);
    expect(documentsRailDefaultOpen('/documents/', 1672)).toBe(true);
    expect(documentsRailDefaultOpen('/documents', 1439)).toBe(false);
    expect(documentsRailDefaultOpen('/documents/doc-1', 1672)).toBe(false);
  });

  it('is only the fallback: a stored fold choice wins', () => {
    const storage = { getItem: () => 'collapsed' };
    expect(readSidebarOpen(storage, 'documents', documentsRailDefaultOpen('/documents', 1672))).toBe(false);
    expect(readSidebarOpen(null, 'documents', documentsRailDefaultOpen('/documents', 1672))).toBe(true);
  });
});
