// frontend/src/components/pipelines/canvas/layout/layoutHealth.ts
//
// Decides whether a pipeline's STORED node positions are worth keeping.
//
// Positions reach the editor from three places that all get it wrong in
// different ways: hand-written templates (authored before node widths settled
// at ~320px, so they use a 200px pitch and visibly overlap), agent-authored
// definitions posted over the API (which frequently omit `position` entirely,
// leaving every node at 0,0), and the old BFS auto-arrange. Rather than force
// the user to notice and press Auto-arrange, the canvas asks this module on
// mount and re-lays-out only when the stored layout is actually broken.
//
// Deliberately conservative: a layout a human dragged into shape must survive.
// We only report `degenerate` for cases no one would have arranged on purpose.

import type { PipelineDefinition } from '../../../../types/pipeline';
import { DEFAULT_NODE_SIZE } from './layeredLayout';
import type { NodeSize } from './layeredLayout';

export type LayoutVerdict =
  | { degenerate: false }
  | { degenerate: true; reason: 'unpositioned' | 'stacked' | 'overlapping'; detail: string };

/** Fraction of a node's box that may be covered before we call it overlapping. */
const OVERLAP_AREA_TOLERANCE = 0.08;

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

function overlapArea(a: Box, b: Box): number {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ox <= 0 || oy <= 0) return 0;
  return ox * oy;
}

/**
 * Inspect the stored layout and report whether the canvas should re-run
 * auto-arrange on load.
 *
 * Degenerate when:
 *   - `unpositioned`: more than one node sits at the origin (agents that post a
 *     definition without positions land everything on 0,0)
 *   - `stacked`: two or more nodes share the exact same coordinates
 *   - `overlapping`: any pair covers more than 8% of the smaller node's box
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

  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const area = overlapArea(bs[i], bs[j]);
      if (area === 0) continue;
      const smaller = Math.min(bs[i].w * bs[i].h, bs[j].w * bs[j].h);
      if (area / smaller > OVERLAP_AREA_TOLERANCE) {
        return {
          degenerate: true,
          reason: 'overlapping',
          detail: `${bs[i].id} and ${bs[j].id} overlap`,
        };
      }
    }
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
