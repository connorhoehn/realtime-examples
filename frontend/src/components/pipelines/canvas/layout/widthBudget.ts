// frontend/src/components/pipelines/canvas/layout/widthBudget.ts
//
// Turns the canvas pane's pixel width into the width budget the layout wraps to.
//
// Kept separate from both callers because the two of them — the Auto-arrange
// button and the arrange-on-load pass — have to agree. If they disagree, opening
// a pipeline and then pressing Auto-arrange would shuffle it for no visible
// reason.

/**
 * Width budget in flow units for a canvas pane `pxWidth` CSS pixels wide.
 *
 * Returns `undefined` — meaning "lay it out in one unbounded run" — when the
 * pane has no width yet (not mounted, or display:none), because wrapping to a
 * budget of zero would stack every node in a single column.
 *
 * The budget is slightly under the pane so the fit that follows lands a little
 * below 1.0 zoom with its padding, rather than overflowing and clamping.
 */
export function widthBudget(pxWidth: number | undefined): number | undefined {
  if (!pxWidth || pxWidth < MIN_USABLE_PANE_PX) return undefined;
  return Math.round(pxWidth * USABLE_FRACTION);
}

/**
 * Below this the pane is a slither — a collapsed rail or a mid-transition
 * measurement — and wrapping to it would produce a layout the user never asked
 * for and cannot read either. Leave those alone.
 */
const MIN_USABLE_PANE_PX = 240;

/** Leaves room for the fit's padding and the canvas controls. */
const USABLE_FRACTION = 0.92;
