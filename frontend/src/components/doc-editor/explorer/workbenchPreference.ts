// frontend/src/components/doc-editor/explorer/workbenchPreference.ts
//
// Where the documents explorer's right column starts, per surface, and how
// the reader's choice is remembered — the `sidebarPreference.ts` pattern for
// the other side of the page.
//
// The column holds the workbench (task, comments, activity, details) beside a
// file, and only the activity feed beside the list. The documents mockups
// start it FOLDED on both: a rail of icons at the right edge, the page keeps
// the width, and a badge on an icon (open comments, a running task) is what
// asks for it. It used to open itself beside a file on any window ≥ 1280px,
// which put a static 320px column beside every page nobody had asked for.
//
// Remembered per surface: the width someone wanted for a conversation on a
// document is not the width they want beside the list. The keys are the ones
// the explorer wrote before this file existed, so a remembered choice still
// applies.

import type { ContextColumnState } from '@connorhoehn/ui-components/shared';
import type { SidebarStorageReader, SidebarStorageWriter } from '../../sidebarPreference';

export type WorkbenchSurface = 'document' | 'list';

/** Folded on both, until the reader opens it. */
export const WORKBENCH_DEFAULT_STATE: Readonly<Record<WorkbenchSurface, ContextColumnState>> = {
  document: 'collapsed',
  list: 'collapsed',
};

export function workbenchStorageKey(surface: WorkbenchSurface): string {
  return surface === 'document' ? 'documents:column:state' : 'documents:column:state:list';
}

const STATES: ReadonlySet<string> = new Set<ContextColumnState>(['collapsed', 'open', 'wide']);

/**
 * Guarded like the sidebar's: storage can throw, and junk or a value from an
 * older format falls back to the surface's default rather than an unknown
 * state the column cannot render.
 */
export function readWorkbenchState(storage: SidebarStorageReader | null | undefined, surface: WorkbenchSurface): ContextColumnState {
  try {
    const stored = storage?.getItem(workbenchStorageKey(surface));
    if (stored && STATES.has(stored)) return stored as ContextColumnState;
  } catch {
    /* the default */
  }
  return WORKBENCH_DEFAULT_STATE[surface];
}

export function writeWorkbenchState(storage: SidebarStorageWriter | null | undefined, surface: WorkbenchSurface, state: ContextColumnState): void {
  try {
    storage?.setItem(workbenchStorageKey(surface), state);
  } catch {
    // Not remembered this time; the column still works.
  }
}
