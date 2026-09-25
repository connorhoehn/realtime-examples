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
export function readSidebarOpen(
  storage: SidebarStorageReader | null | undefined,
  surface: SidebarSurface,
  fallback: boolean = SIDEBAR_DEFAULT_OPEN[surface],
): boolean {
  try {
    const stored = storage?.getItem(sidebarStorageKey(surface));
    if (stored === 'open') return true;
    if (stored === 'collapsed') return false;
  } catch {
    /* fall through to the default */
  }
  return fallback;
}

/** The window width from which the All documents page opens the Workspace rail. */
export const DOCUMENTS_RAIL_OPEN_MIN_PX = 1440;

/**
 * The Documents surface's default before the user has chosen (WS-K, the All
 * documents mockup): the All documents page opens the Workspace rail when the
 * window is wide enough to hold it beside the folders column and the list —
 * 1440px and up — and folds it below that. Every other Documents route (a
 * document open in the editor wants the width) keeps it folded. A stored fold
 * choice still wins over this; it is only the fallback.
 */
export function documentsRailDefaultOpen(pathname: string, windowWidth: number): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  return path === '/documents' && windowWidth >= DOCUMENTS_RAIL_OPEN_MIN_PX;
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

/**
 * The Documents surface's expanded sidebar: this app's real sections as a
 * grouped `NavRail` (documents-detail PLAN §1.2), in place of the Social
 * workspace's conversation lists. Only routes that exist — the mockup's
 * Initiatives, Designs, Promotions and so on have no page here and are not
 * listed. Folded, the surface keeps the 56px icon strip (R7).
 *
 * `icon` names a ui-components icon; the shell maps it, so this file stays
 * free of JSX and testable on its own.
 */
export interface SurfaceNavEntry {
  label: string;
  to: string;
  group: string;
  icon: 'document' | 'activity' | 'branch' | 'history' | 'chat' | 'phone' | 'people' | 'video' | 'eye' | 'users';
  badge?: string;
}

export function documentsSurfaceNav(badges: { chat?: string; calls?: string; inbox?: string } = {}): SurfaceNavEntry[] {
  return [
    { group: 'Work', label: 'Documents', to: '/documents', icon: 'document' },
    { group: 'Work', label: 'Inbox', to: '/documents/inbox', icon: 'activity', ...(badges.inbox ? { badge: badges.inbox } : {}) },
    { group: 'Work', label: 'Pipelines', to: '/pipelines', icon: 'branch' },
    { group: 'Work', label: 'Runs', to: '/pipelines/runs', icon: 'history' },
    { group: 'Social', label: 'Chat', to: '/social/chat', icon: 'chat', ...(badges.chat ? { badge: badges.chat } : {}) },
    { group: 'Social', label: 'Calls', to: '/social/calls', icon: 'phone', ...(badges.calls ? { badge: badges.calls } : {}) },
    { group: 'Social', label: 'Contacts', to: '/social/contacts', icon: 'people' },
    { group: 'Social', label: 'Recordings', to: '/social/recordings', icon: 'video' },
    { group: 'Media', label: 'Media', to: '/media', icon: 'video' },
    { group: 'Media', label: 'Previews', to: '/previews', icon: 'eye' },
    { group: 'You', label: 'Profile', to: '/social/profile', icon: 'users' },
  ];
}
