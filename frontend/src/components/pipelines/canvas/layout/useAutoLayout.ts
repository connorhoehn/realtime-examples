// frontend/src/components/pipelines/canvas/layout/useAutoLayout.ts
//
// Glue between React Flow's measured node boxes and the pure layout engine.
//
// Two jobs:
//
//   measuredSizes()       — lift `node.measured` into the plain Map the engine
//                           takes, so layout reserves the space a node really
//                           occupies rather than a guessed constant.
//   useAutoLayoutOnLoad() — on first paint of a pipeline, re-arrange when the
//                           stored positions are degenerate (see layoutHealth).
//
// The auto-arrange-on-load exists because most definitions here are not drawn
// by a human. Templates, seeds and agent-posted definitions all place nodes on
// a hardcoded 200px pitch — the same width as a node card — so every pipeline
// in the system opened with its steps touching, and some arrived with no
// positions at all. Auto-arrange existed but was a toolbar button, which means
// in practice nothing was ever laid out. Doing it on arrival is the difference
// between a pipeline you can read and one you have to fix before you can read.

import { useEffect, useMemo, useRef } from 'react';
import type { Node } from '@xyflow/react';

import type { PipelineDefinition } from '../../../../types/pipeline';
import { layeredLayout } from './layeredLayout';
import type { NodeSize } from './layeredLayout';
import { assessLayout } from './layoutHealth';
import { boundsOf, frameGraph, type FrameResult } from './frameGraph';
import { widthBudget } from './widthBudget';

/** Lift React Flow's measured boxes into the engine's size map. */
export function measuredSizes(nodes: Node[]): Map<string, NodeSize> {
  const out = new Map<string, NodeSize>();
  for (const n of nodes) {
    const w = n.measured?.width ?? n.width;
    const h = n.measured?.height ?? n.height;
    if (typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0) {
      out.set(n.id, { width: w, height: h });
    }
  }
  return out;
}

/** Stable string form of a size map, for "have the measurements settled?" checks. */
export function sizesFingerprint(sizes: ReadonlyMap<string, NodeSize>): string {
  return [...sizes.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([id, s]) => `${id}:${Math.round(s.width)}x${Math.round(s.height)}`)
    .join('|');
}

/** Poll interval and ceiling for the settle loop below. */
const SETTLE_INTERVAL_MS = 90;
const SETTLE_MAX_TICKS = 12;

/** How long to wait for new positions to reach React Flow before re-framing. */
const FIT_DELAY_MS = 180;

/**
 * Structural fingerprint of a definition: its id, its node ids and stored
 * positions, and its edges.
 *
 * The effect below keys off this rather than the `definition` object. The editor
 * context hands out a fresh object on most renders (WebSocket activity, run
 * updates, autosave round-trips), and an effect that depends on the object
 * identity restarts its settle timer before the timer can ever fire — so the
 * layout pass silently never ran.
 */
function definitionSignature(def: PipelineDefinition | null): string {
  if (!def) return '';
  const nodes = def.nodes
    .map((n) => `${n.id}@${Math.round(n.position?.x ?? 0)},${Math.round(n.position?.y ?? 0)}`)
    .join(';');
  const edges = def.edges.map((e) => `${e.source}>${e.target}`).join(';');
  return `${def.id}|${nodes}|${edges}`;
}

export interface AutoLayoutOnLoadArgs {
  definition: PipelineDefinition | null;
  setPositions: (positions: Array<{ id: string; position: { x: number; y: number } }>) => void;
  fitView: (opts?: {
    padding?: number;
    duration?: number;
    minZoom?: number;
    maxZoom?: number;
  }) => void;
  getNodes: () => Node[];
  /** React Flow's viewport accessors, used to anchor a clamped fit (see below). */
  getViewport: () => { x: number; y: number; zoom: number };
  setViewport: (
    viewport: { x: number; y: number; zoom: number },
    opts?: { duration?: number },
  ) => void;
  /**
   * React Flow's `useNodesInitialized()`. This gates the settle loop below; it
   * is necessary but not sufficient, because React Flow flips it as soon as a
   * node has ANY box — in practice the first reading is a pre-layout
   * placeholder (200x64) rather than the real card.
   */
  nodesInitialized: boolean;
  /** Canvas pane width in CSS pixels; the layout wraps to fit it. */
  getCanvasWidth: () => number;
  /** Set false to leave stored positions alone (e.g. read-only replay views). */
  enabled?: boolean;
  /** Called once when a re-layout actually happened; for telemetry / toasts. */
  onArranged?: (reason: string, detail: string) => void;
  /**
   * Called once the view has been framed, saying whether the whole graph fitted.
   *
   * Clipping is the deliberate choice — a readable half of a pipeline beats an
   * illegible whole one — but it is invisible, and an eleven-step chain that
   * opens showing six looks like a six-step pipeline.
   */
  onFramed?: (result: FrameResult) => void;
}

/**
 * Re-arrange a freshly opened pipeline when its stored layout is unusable.
 *
 * Waits for node measurements to SETTLE — two consecutive identical readings —
 * before judging the layout. Deciding off the first reading gets the wrong
 * answer: React Flow reports a placeholder box before the card has painted its
 * real content, and a placeholder box is narrow enough that genuinely
 * overlapping nodes look fine.
 *
 * Runs at most once per pipeline id. A layout that is already clean is never
 * touched, so a hand-dragged canvas survives a reload.
 */
export function useAutoLayoutOnLoad({
  definition,
  setPositions,
  fitView,
  getNodes,
  getViewport,
  setViewport,
  nodesInitialized,
  getCanvasWidth,
  enabled = true,
  onArranged,
  onFramed,
}: AutoLayoutOnLoadArgs): void {
  const handled = useRef<string | null>(null);

  // The re-frame is scheduled AFTER positions are written, and writing them
  // re-runs this effect — so a timer owned by the effect would be cleared by the
  // very update it is waiting on. Keep it in a ref, cancelled only on unmount.
  const frameTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      if (frameTimer.current !== undefined) clearTimeout(frameTimer.current);
    },
    [],
  );

  // Keep the live definition in a ref so the effect can read it without
  // depending on its identity (see definitionSignature above).
  const defRef = useRef(definition);
  defRef.current = definition;
  const signature = useMemo(() => definitionSignature(definition), [definition]);

  useEffect(() => {
    if (!enabled || !nodesInitialized || signature === '') return;
    const def = defRef.current;
    if (!def || def.nodes.length < 2) return;
    if (handled.current === def.id) return;

    let previous = '';
    let ticks = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const decide = (sizes: Map<string, NodeSize>) => {
      handled.current = def.id;
      const verdict = assessLayout(def, sizes);
      if (!verdict.degenerate) {
        // Healthy layout — nothing to move, but still frame it. React Flow's
        // own mount-time fit has no zoom floor, so a long chain opens at an
        // illegible zoom even when its positions are perfect.
        frameGraph(
          { fitView, getViewport, setViewport },
          boundsOf(def.nodes.map((n) => ({ position: n.position }))),
          { duration: 0, onFramed },
        );
        return;
      }

      const positions = layeredLayout(def, {
        sizes,
        maxWidth: widthBudget(getCanvasWidth()),
      });
      if (positions.length === 0) return;
      setPositions(positions);
      onArranged?.(verdict.reason, verdict.detail);
      // Re-fit once the new positions have round-tripped through the editor
      // context and back into React Flow's store. One animation frame is not
      // enough — the definition update lands a render later, and fitting too
      // early frames the OLD bounding box.
      if (frameTimer.current !== undefined) clearTimeout(frameTimer.current);
      frameTimer.current = setTimeout(
        () => frameGraph({ fitView, getViewport, setViewport }, boundsOf(positions), { onFramed }),
        FIT_DELAY_MS,
      );
    };

    const tick = () => {
      const sizes = measuredSizes(getNodes());
      const fingerprint = sizesFingerprint(sizes);
      ticks += 1;
      if (sizes.size > 0 && (fingerprint === previous || ticks >= SETTLE_MAX_TICKS)) {
        decide(sizes);
        return;
      }
      previous = fingerprint;
      timer = setTimeout(tick, SETTLE_INTERVAL_MS);
    };

    timer = setTimeout(tick, SETTLE_INTERVAL_MS);

    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
    // `signature` stands in for `definition` (read through `defRef`); the rest
    // are stable React Flow and editor-context callbacks.
  }, [
    signature,
    enabled,
    fitView,
    getNodes,
    getViewport,
    setViewport,
    nodesInitialized,
    getCanvasWidth,
    onArranged,
    setPositions,
  ]);
}
