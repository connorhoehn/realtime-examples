// frontend/src/components/pipelines/canvas/autoArrange.ts
//
// Thin compatibility shim over the real layout engine in `layout/layeredLayout`.
//
// This module used to hold the layout itself: a BFS from the trigger, one
// column every 280px, one row every 120px. Both numbers predate the current
// node chrome — nodes render ~320px wide, so every column overlapped the next
// one by 40px, which is what made stock pipelines look like a pile. The BFS
// also ranked by first-visit depth, so a node reachable by both a short and a
// long path drew one of its incoming edges backwards.
//
// The engine now lives next door and is dimension-aware. `autoArrange` stays as
// the name the toolbar, keybindings and tests already use.
//
// Refs: PIPELINES_PLAN.md §18.4.3 (canvas) / §18.11 (editor UX polish).

import type { PipelineDefinition } from '../../../types/pipeline';
import { layeredLayout } from './layout/layeredLayout';
import type { NodeSize } from './layout/layeredLayout';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ArrangedPosition {
  id: string;
  position: { x: number; y: number };
}

export interface AutoArrangeOptions {
  /**
   * Measured node sizes keyed by id (React Flow's `node.measured`). Pass these
   * whenever they are available — the layout reserves exactly the space each
   * node occupies instead of guessing.
   */
  sizes?: ReadonlyMap<string, NodeSize>;
  /** Horizontal gutter between one column's widest node and the next column. */
  columnGap?: number;
  /** Vertical gutter between two nodes in the same column. */
  rowGap?: number;
  /** Origin x for the first column. Default 40. */
  startX?: number;
  /** Origin y for the top of the first component band. Default 40. */
  startY?: number;
  /**
   * Width budget in flow units. The editor passes the canvas pane's width so a
   * long chain wraps into rows that fit rather than running off the side.
   */
  maxWidth?: number;
}

/**
 * Compute non-overlapping positions for every node in the definition.
 *
 * Left-to-right layered layout: triggers and other sources on the left, each
 * node strictly to the right of all of its predecessors, disconnected
 * sub-graphs stacked as their own bands below the main flow.
 *
 * Pure and deterministic for a given (definition, sizes) pair.
 */
export function autoArrange(
  def: PipelineDefinition,
  opts?: AutoArrangeOptions,
): ArrangedPosition[] {
  return layeredLayout(def, {
    sizes: opts?.sizes,
    columnGap: opts?.columnGap,
    rowGap: opts?.rowGap,
    startX: opts?.startX,
    startY: opts?.startY,
    maxWidth: opts?.maxWidth,
  });
}
