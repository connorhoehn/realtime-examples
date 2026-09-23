// frontend/src/components/sidebarPreference.ts
//
// Where the shell's sidebar sits by default, per surface, and how a user's
// choice on that surface is remembered.
//
// The sidebar is the Social workspace's navigation — rooms, conversations,
// activity. On the Pipelines directory and in the Documents explorer the page
// IS the navigation, so the same column is a second list beside the one that
// matters, and the mockups for both start it folded to the 56px icon rail.
// Social keeps it open.
//
// The choice is remembered PER SURFACE, not once for the app: someone who
// wants the rail folded while reading a document and open while chatting
// should not have to redo either every time they cross between the two. A
// user who expands the rail on Pipelines finds it expanded on Pipelines next
// time, and Social is untouched by that.

export type SidebarSurface = 'workspace' | 'pipelines' | 'documents';

/** Which surface a path belongs to, for the sidebar's purposes. */
export function sidebarSurfaceFor(pathname: string): SidebarSurface {
  if (pathname.startsWith('/pipelines')) return 'pipelines';
  if (pathname.startsWith('/documents')) return 'documents';
  return 'workspace';
}

/** Open unless the surface's own navigation makes the column redundant. */
export const SIDEBAR_DEFAULT_OPEN: Readonly<Record<SidebarSurface, boolean>> = {
  workspace: true,
  pipelines: false,
  documents: false,
};

/**
 * The workspace key is the pre-existing one, so a choice made before the
 * split still applies where it was made. The others hang off it.
 */
export function sidebarStorageKey(surface: SidebarSurface): string {
  return surface === 'workspace' ? 'gw:shell:sidebar' : `gw:shell:sidebar:${surface}`;
}

export interface SidebarStorageReader { getItem: (key: string) => string | null }
export interface SidebarStorageWriter { setItem: (key: string, value: string) => void }

/**
 * Guarded: localStorage throws outright in some contexts (a private window
 * with site data blocked, a thumbnail renderer), and the shell must still
 * mount there. An unreadable preference is simply the default. Only the two
 * recognised values count — a stale value from an older format, or junk from
 * another tab, falls back to the surface's default rather than hiding or
 * forcing the navigation.
 */
export function readSidebarOpen(storage: SidebarStorageReader | null | undefined, surface: SidebarSurface): boolean {
  try {
    const stored = storage?.getItem(sidebarStorageKey(surface));
    if (stored === 'open') return true;
    if (stored === 'collapsed') return false;
  } catch {
    /* fall through to the default */
  }
  return SIDEBAR_DEFAULT_OPEN[surface];
}

export function writeSidebarOpen(storage: SidebarStorageWriter | null | undefined, surface: SidebarSurface, open: boolean): void {
  try {
    storage?.setItem(sidebarStorageKey(surface), open ? 'open' : 'collapsed');
  } catch {
    // The sidebar still works, it just will not be remembered. Failing the
    // render over a storage quota would be worse.
  }
}

/**
 * `window.localStorage` can throw on the property access itself, before any
 * read — so even reaching for it is guarded.
 */
export function shellStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
