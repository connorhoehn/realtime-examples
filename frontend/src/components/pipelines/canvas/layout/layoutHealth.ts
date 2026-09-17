// frontend/src/components/pipelines/canvas/layout/layoutHealth.ts
//
// Decides whether a pipeline's STORED node positions are worth keeping.
//
// Positions reach the editor from three places that all get it wrong the same
// way: hand-written templates, the demo seeds, and agent-authored definitions
// posted over platform-api all place nodes on a hardcoded 200px pitch. A node
// card is also ~200 flow units wide, so every pipeline in the system opens with
// its columns touching edge-to-edge — no gutter, no place for an edge label,
// and no visual separation between one step and the next. Some agent-posted
// definitions omit `position` entirely and land every node on 0,0.
//
// Rather than make the user notice and press Auto-arrange, the canvas asks this
// module on mount and re-lays-out only when the stored layout is actually bad.
//
// Deliberately conservative: a layout a human dragged into shape must survive.

import type { PipelineDefinition } from '../../../../types/pipeline';
import { DEFAULT_NODE_SIZE } from './layeredLayout';
import type { NodeSize } from './layeredLayout';

export type LayoutProblem = 'unpositioned' | 'stacked' | 'overlapping' | 'cramped';

export type LayoutVerdict =
  | { degenerate: false }
  | { degenerate: true; reason: LayoutProblem; detail: string };

/** Fraction of a node's box that may be covered before we call it overlapping. */
const OVERLAP_AREA_TOLERANCE = 0.08;

/**
 * Minimum breathing room, in flow units, between two node boxes that sit side
 * by side or one above the other. Below this the canvas reads as a solid block
 * and there is nowhere to draw an edge label. The stock 200px pitch against a
 * 200-unit-wide card leaves exactly 0.
 */
const MIN_CLEARANCE = 32;

interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function boxes(def: PipelineDefinition, sizes?: ReadonlyMap<string, NodeSize>): Box[] {
  return def.nodes.map((n) => {
    const s = sizes?.get(n.id);
    return {
      id: n.id,
      x: n.position?.x ?? 0,
      y: n.position?.y ?? 0,
      w: s && s.width > 0 ? s.width : DEFAULT_NODE_SIZE.width,
      h: s && s.height > 0 ? s.height : DEFAULT_NODE_SIZE.height,
    };
  });
}

/** Signed overlap along each axis. Positive means the projections intersect. */
function spans(a: Box, b: Box): { ox: number; oy: number } {
  return {
    ox: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x),
    oy: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y),
  };
}

function overlapArea(a: Box, b: Box): number {
  const { ox, oy } = spans(a, b);
  if (ox <= 0 || oy <= 0) return 0;
  return ox * oy;
}

/**
 * Inspect the stored layout and report whether the canvas should re-run
 * auto-arrange on load.
 *
 * Degenerate when:
 *   - `unpositioned`: more than one node sits at the origin
 *   - `stacked`:      two nodes share the exact same coordinates
 *   - `overlapping`:  a pair covers more than 8% of the smaller node's box
 *   - `cramped`:      a pair sits within `MIN_CLEARANCE` of each other along
 *                     the axis that separates them
 *
 * A single node, or an empty pipeline, is never degenerate.
 */
export function assessLayout(
  def: PipelineDefinition,
  sizes?: ReadonlyMap<string, NodeSize>,
): LayoutVerdict {
  if (def.nodes.length < 2) return { degenerate: false };
  const bs = boxes(def, sizes);

  const atOrigin = bs.filter((b) => b.x === 0 && b.y === 0);
  if (atOrigin.length > 1) {
    return {
      degenerate: true,
      reason: 'unpositioned',
      detail: `${atOrigin.length} nodes have no stored position`,
    };
  }

  const seen = new Map<string, string>();
  for (const b of bs) {
    const key = `${b.x},${b.y}`;
    const prev = seen.get(key);
    if (prev) {
      return {
        degenerate: true,
        reason: 'stacked',
        detail: `${prev} and ${b.id} share the same position`,
      };
    }
    seen.set(key, b.id);
  }

  let cramped: { a: string; b: string; gap: number } | null = null;

  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i];
      const b = bs[j];
      const area = overlapArea(a, b);
      if (area > 0) {
        const smaller = Math.min(a.w * a.h, b.w * b.h);
        if (area / smaller > OVERLAP_AREA_TOLERANCE) {
          return {
            degenerate: true,
            reason: 'overlapping',
            detail: `${a.id} and ${b.id} overlap`,
          };
        }
        continue;
      }
      // Not overlapping. If their projections intersect on one axis they are
      // neighbours along the other — measure the gap between them there.
      const { ox, oy } = spans(a, b);
      const gap = oy > 0 ? -ox : ox > 0 ? -oy : Infinity;
      if (gap < MIN_CLEARANCE && (cramped === null || gap < cramped.gap)) {
        cramped = { a: a.id, b: b.id, gap };
      }
    }
  }

  if (cramped) {
    return {
      degenerate: true,
      reason: 'cramped',
      detail: `${cramped.a} and ${cramped.b} sit ${Math.max(0, Math.round(cramped.gap))}px apart`,
    };
  }

  return { degenerate: false };
}

/** Count of node pairs whose boxes intersect at all — used by tests and dev tooling. */
export function countOverlaps(
  def: PipelineDefinition,
  sizes?: ReadonlyMap<string, NodeSize>,
): number {
  const bs = boxes(def, sizes);
  let n = 0;
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      if (overlapArea(bs[i], bs[j]) > 0) n++;
    }
  }
  return n;
}

/** Smallest clearance between any two node boxes. `Infinity` when fewer than 2 nodes. */
export function minClearance(
  def: PipelineDefinition,
  sizes?: ReadonlyMap<string, NodeSize>,
): number {
  const bs = boxes(def, sizes);
  let min = Infinity;
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const { ox, oy } = spans(bs[i], bs[j]);
      if (ox > 0 && oy > 0) return 0;
      const gap = oy > 0 ? -ox : ox > 0 ? -oy : Infinity;
      if (gap < min) min = gap;
    }
  }
  return min;
}
