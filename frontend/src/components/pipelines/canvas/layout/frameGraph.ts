// frontend/src/components/pipelines/canvas/layout/frameGraph.ts
//
// How the canvas frames a pipeline when it opens.
//
// React Flow's `fitView` fits the whole bounding box, which is the wrong answer
// for the shape most pipelines actually have: a long left-to-right chain, far
// wider than it is tall. Eight steps across a half-width editor pane fit only at
// about 0.3 zoom, where no node label is legible — technically the whole graph,
// practically a row of grey smudges. And it gets worse, not better, in the split
// screen views where a pipeline opens beside a chat.
//
// So: fit when the graph fits at a readable zoom, and otherwise clamp the zoom
// and anchor on the top-left of the graph. A clipped view that starts at the
// trigger is readable and orients you; a clipped view centred on the middle of
// the chain hides the one node you always want to see first.

export interface Bounds {
  minX: number;
  minY: number;
}

export interface FramePorts {
  fitView: (opts?: {
    padding?: number;
    duration?: number;
    minZoom?: number;
    maxZoom?: number;
  }) => void;
  getViewport: () => { x: number; y: number; zoom: number };
  setViewport: (
    viewport: { x: number; y: number; zoom: number },
    opts?: { duration?: number },
  ) => void;
}

/** Padding passed to `fitView`, as a fraction of the viewport. */
export const FRAME_PADDING = 0.16;

/**
 * Smallest zoom we will fit to. Below this a node card's title stops being
 * readable, so showing "all of it" stops being worth anything.
 */
export const FRAME_MIN_ZOOM = 0.55;

/** What framing did, for a caller that wants to tell the person about it. */
export interface FrameResult {
  /** True when the graph did not fit at a readable zoom and was anchored. */
  clipped: boolean;
  /** The zoom the view settled at. */
  zoom: number;
}

/** How long to wait for `fitView` to commit before reading the viewport back. */
const READ_BACK_MS = 60;

/** Margin above and to the left of the graph when the frame is anchored. */
const ANCHOR_INSET = 32;

/**
 * Frame the graph: fit if it fits legibly, otherwise anchor its top-left corner.
 *
 * `bounds` is the graph's top-left in flow coordinates — the caller has it
 * either from the layout it just computed or from the stored node positions.
 *
 * `onFramed` reports which of the two happened. Anchoring is the right default
 * — a readable half of a pipeline beats a legible-to-nobody whole one — but it
 * happens SILENTLY, and a chain of eleven steps that opens showing six looks
 * exactly like a pipeline with six steps. The caller uses this to say so.
 */
export function frameGraph(
  ports: FramePorts,
  bounds: Bounds,
  opts: { duration?: number; onFramed?: (result: FrameResult) => void } = {},
): void {
  const duration = opts.duration ?? 240;
  ports.fitView({ padding: FRAME_PADDING, duration: 0, minZoom: FRAME_MIN_ZOOM });

  // Read the result back after the fit has settled. Reading synchronously — or
  // even on the next animation frame — returns the PRE-fit viewport, so the
  // anchor gets computed for the wrong zoom and the fit that lands afterwards
  // overwrites it anyway. React Flow commits the fit through its store and a
  // short timeout is what reliably lands after it.
  const readBack = () => {
    const vp = ports.getViewport();
    // A zoom above the floor means the whole graph fitted; nothing to anchor.
    if (vp.zoom > FRAME_MIN_ZOOM + 1e-3) {
      opts.onFramed?.({ clipped: false, zoom: vp.zoom });
      return;
    }
    opts.onFramed?.({ clipped: true, zoom: vp.zoom });
    ports.setViewport(
      {
        zoom: vp.zoom,
        x: ANCHOR_INSET - bounds.minX * vp.zoom,
        y: ANCHOR_INSET - bounds.minY * vp.zoom,
      },
      { duration },
    );
  };

  setTimeout(readBack, READ_BACK_MS);
}

/** Top-left of a set of positions, in flow coordinates. */
export function boundsOf(
  positions: Array<{ position: { x: number; y: number } }>,
): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  for (const p of positions) {
    if (p.position.x < minX) minX = p.position.x;
    if (p.position.y < minY) minY = p.position.y;
  }
  return {
    minX: Number.isFinite(minX) ? minX : 0,
    minY: Number.isFinite(minY) ? minY : 0,
  };
}
