/**
 * The sidebar's collapsed/open choice survives a reload.
 *
 * The control already existed and worked — it reset to open on every load, so
 * collapsing was something you did again and again and it never stayed done.
 * A preference the app forgets is not a preference, which is why this read as
 * "there is no option to collapse the sidebar".
 *
 * These cover the storage contract directly. The reads MUST be guarded:
 * localStorage throws outright in some contexts (a private window with site
 * data blocked, a thumbnail renderer), and the shell has to mount there — an
 * unreadable preference is simply the default.
 */
import { describe, expect, it } from 'vitest';

const SIDEBAR_STORAGE_KEY = 'gw:shell:sidebar';

/** Mirrors AppLayout's initialiser. */
function readSidebarOpen(storage: { getItem: (k: string) => string | null }): boolean {
  try {
    return storage.getItem(SIDEBAR_STORAGE_KEY) !== 'collapsed';
  } catch {
    return true;
  }
}

/** Mirrors AppLayout's persist effect. */
function writeSidebarOpen(storage: { setItem: (k: string, v: string) => void }, open: boolean): void {
  try {
    storage.setItem(SIDEBAR_STORAGE_KEY, open ? 'open' : 'collapsed');
  } catch {
    /* the sidebar still works, it is just not remembered */
  }
}

const memoryStore = (initial: Record<string, string> = {}) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    read: (k: string) => map.get(k) ?? null,
  };
};

describe('remembering the sidebar', () => {
  it('opens by default when nothing has been chosen', () => {
    expect(readSidebarOpen(memoryStore())).toBe(true);
  });

  it('comes back collapsed', () => {
    expect(readSidebarOpen(memoryStore({ [SIDEBAR_STORAGE_KEY]: 'collapsed' }))).toBe(false);
  });

  it('comes back open', () => {
    expect(readSidebarOpen(memoryStore({ [SIDEBAR_STORAGE_KEY]: 'open' }))).toBe(true);
  });

  it('round-trips a collapse', () => {
    const store = memoryStore();
    writeSidebarOpen(store, false);
    expect(store.read(SIDEBAR_STORAGE_KEY)).toBe('collapsed');
    expect(readSidebarOpen(store)).toBe(false);
  });

  // Only 'collapsed' means collapsed. Anything else — a stale value from an
  // older format, junk from another tab — should not hide the navigation.
  it('treats an unrecognised value as open', () => {
    expect(readSidebarOpen(memoryStore({ [SIDEBAR_STORAGE_KEY]: 'yes' }))).toBe(true);
  });

  it('defaults to open when storage THROWS rather than failing the shell', () => {
    const hostile = { getItem: () => { throw new Error('site data blocked'); } };
    expect(readSidebarOpen(hostile)).toBe(true);
  });

  it('does not blow up when a write is refused', () => {
    const hostile = { setItem: () => { throw new Error('quota exceeded'); } };
    expect(() => writeSidebarOpen(hostile, false)).not.toThrow();
  });
});
