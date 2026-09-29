// frontend/src/chat/labPanel.ts
//
// An agent loop beside the chat: how the `lab` side panel is addressed.
//
// The lab used to BE the chat column — `?lab=<runId>` swapped the message
// list, the composer and (because it lives in ChatPanel's `dock` slot) the
// call shelf for `ChatLabShell`. It is now a side pane like the run, the
// work graph and the call's People/Devices pane (LAB-PANE-PLAN.md), so a loop
// is written the way every other pane is: `?panel=lab:<runId>`. Old `?lab=`
// links are rewritten once, on arrival, by `migrateLabSearch`.

import { sidePanelToSearch, type ChatSidePanelRef } from '@connorhoehn/ui-components/social';

/** The side-panel kind. No ':' — `sidePanelToSearch` refuses one. */
export const LAB_PANEL_KIND = 'lab';

/** The retired search param that used to put the column into lab mode. */
export const LEGACY_LAB_PARAM = 'lab';

/** A loop's lab, as a side-panel ref. */
export function labPanelRef(runId: string): ChatSidePanelRef {
  return { kind: LAB_PANEL_KIND, id: runId };
}

/** The run a panel shows when it is a lab; null for any other panel or none. */
export function labRunIdOf(panel: ChatSidePanelRef | null | undefined): string | null {
  return panel?.kind === LAB_PANEL_KIND && panel.id ? panel.id : null;
}

/**
 * `?lab=<runId>` → `?panel=lab:<runId>`, keeping every other param; null when
 * there is nothing to migrate. The lab replaces whatever pane was open, the
 * same as opening it by hand would.
 */
export function migrateLabSearch(search: URLSearchParams): URLSearchParams | null {
  const runId = search.get(LEGACY_LAB_PARAM);
  if (search.has(LEGACY_LAB_PARAM) && !runId) {
    const next = new URLSearchParams(search);
    next.delete(LEGACY_LAB_PARAM);
    return next;
  }
  if (!runId) return null;
  const next = sidePanelToSearch(labPanelRef(runId), search);
  next.delete(LEGACY_LAB_PARAM);
  next.delete('workGraphFull');
  return next;
}
