// frontend/src/components/pipelines/canvas/layout/layeredLayout.ts
//
// Dimension-aware layered graph layout for the pipeline canvas.
//
// What was wrong before: every stored definition — templates, seeds, and the
// agent-authored ones platform-api writes — lays its nodes out on a hardcoded
// 200px pitch, and a node card is ~200 flow units wide. So every pipeline in
// the system opens with its columns edge-to-edge, no gutter at all, which is
// what reads as "the nodes are stacked on each other". The old auto-arrange
// used a wider pitch but was a manual toolbar button nobody pressed, ranked by
// BFS first-visit depth (so a node reachable by both a short and a long path
// drew one incoming edge backwards), ignored node dimensions entirely, and
// dumped every disconnected node into one far-right column.
//
// The engine here is a compact Sugiyama-style pipeline:
//
//   1. sanitize  — drop self-loops and edges pointing at unknown ids
//   2. component — split into weakly-connected components so unrelated
//                  sub-graphs get their own horizontal band instead of being
//                  dumped into one far-right "orphan" column
//   3. rank      — longest-path layering, so a node always sits to the right of
//                  EVERY predecessor
//   4. order     — median/barycenter sweeps to reduce edge crossings
//   5. position  — x from the running width of preceding columns (so a column
//                  is as wide as its widest card, plus a real gutter), y from
//                  real node heights plus a predecessor-alignment pass that
//                  straightens chains
//
// Everything is pure and deterministic: same definition + same sizes in, same
// positions out. That matters because agents — not humans — are increasingly
// the authors here, and a stable layout makes rendered pipelines diffable.

import type { PipelineDefinition } from '../../../../types/pipeline';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface LayoutPosition {
  id: string;
  position: { x: number; y: number };
}

export interface NodeSize {
  width: number;
  height: number;
}

export interface LayeredLayoutOptions {
  /**
   * Measured render sizes, keyed by node id. React Flow exposes these on
   * `node.measured` once a node has painted; pass them in so the layout
   * reserves the space the node actually occupies. Missing entries fall back
   * to `defaultSize`.
   */
  sizes?: ReadonlyMap<string, NodeSize>;
  /** Fallback size for nodes with no measurement yet. */
  defaultSize?: NodeSize;
  /** Horizontal gutter between the widest node of a column and the next column. */
  columnGap?: number;
  /** Vertical gutter between two nodes in the same column. */
  rowGap?: number;
  /** Vertical gutter between two disconnected components. */
  componentGap?: number;
  /** Origin of the whole layout. */
  startX?: number;
  startY?: number;
  /** Number of crossing-reduction sweeps. 0 keeps the seed order. */
  orderingPasses?: number;
  /**
   * Width budget, in flow units, that the laid-out graph should stay inside.
   *
   * Nearly every pipeline here is a long left-to-right chain, and the editor's
   * canvas pane is the SMALLEST panel on the screen — 704 flow units at a
   * 1600px window, 204 once the window narrows. An eight-step chain is ~2300
   * units wide, so unwrapped it can only be seen four steps at a time.
   *
   * When set, the run of columns is broken into bands that each fit the budget
   * and the bands are stacked, the way a paragraph wraps. Reading order is
   * left-to-right within a band, then down to the next. Omit it to lay the
   * graph out in a single unbounded run.
   */
  maxWidth?: number;
  /** Vertical gutter between two wrapped bands of the same component. */
  bandGap?: number;
}

// Fallback box for a node React Flow has not measured yet. A stock card is
// ~200x64 in flow units; the fallback is deliberately a little larger so an
// unmeasured node reserves too much space rather than too little.
export const DEFAULT_NODE_SIZE: NodeSize = { width: 220, height: 80 };
const DEFAULT_COLUMN_GAP = 96;
const DEFAULT_ROW_GAP = 48;
const DEFAULT_COMPONENT_GAP = 120;
const DEFAULT_BAND_GAP = 72;
const DEFAULT_START_X = 40;
const DEFAULT_START_Y = 40;
const DEFAULT_ORDERING_PASSES = 4;

// ---------------------------------------------------------------------------
// Internal graph shape
// ---------------------------------------------------------------------------

interface Graph {
  ids: string[];
  succ: Map<string, string[]>;
  pred: Map<string, string[]>;
  isTrigger: Set<string>;
}

function buildGraph(def: PipelineDefinition): Graph {
  const ids = def.nodes.map((n) => n.id);
  const known = new Set(ids);
  const succ = new Map<string, string[]>();
  const pred = new Map<string, string[]>();
  for (const id of ids) {
    succ.set(id, []);
    pred.set(id, []);
  }
  const seen = new Set<string>();
  for (const e of def.edges) {
    if (!known.has(e.source) || !known.has(e.target)) continue;
    if (e.source === e.target) continue;
    const key = `${e.source} ${e.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    (succ.get(e.source) as string[]).push(e.target);
    (pred.get(e.target) as string[]).push(e.source);
  }
  const isTrigger = new Set(def.nodes.filter((n) => n.type === 'trigger').map((n) => n.id));
  return { ids, succ, pred, isTrigger };
}

// ---------------------------------------------------------------------------
// 2. Weakly-connected components
// ---------------------------------------------------------------------------

/**
 * Split into weakly-connected components. The component holding a trigger
 * leads, then larger components, then by lowest id. Each component is laid out
 * on its own and the bands are stacked vertically, which reads far better than
 * the old single "orphan column" dumping ground.
 */
function components(g: Graph): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const start of g.ids) {
    if (seen.has(start)) continue;
    const bucket: string[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length > 0) {
      const id = stack.pop() as string;
      bucket.push(id);
      for (const next of [...(g.succ.get(id) ?? []), ...(g.pred.get(id) ?? [])]) {
        if (seen.has(next)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
    bucket.sort();
    out.push(bucket);
  }
  out.sort((a, b) => {
    const aTrig = a.some((id) => g.isTrigger.has(id));
    const bTrig = b.some((id) => g.isTrigger.has(id));
    if (aTrig !== bTrig) return aTrig ? -1 : 1;
    if (a.length !== b.length) return b.length - a.length;
    return a[0] < b[0] ? -1 : 1;
  });
  return out;
}

// ---------------------------------------------------------------------------
// 3. Longest-path ranking
// ---------------------------------------------------------------------------

/**
 * Assign each node a column index such that every edge points strictly right.
 *
 * Longest path (rank = 1 + max(rank of predecessors)) rather than BFS depth:
 * with BFS, a node reachable by both a short and a long path lands in the short
 * path's column and its long-path edge renders as a backwards arrow. Cycles —
 * which validation flags but the editor still has to draw — are broken by
 * seeding the lowest remaining id once the acyclic part has drained.
 */
function rank(g: Graph, ids: string[]): Map<string, number> {
  const member = new Set(ids);
  const indegree = new Map<string, number>();
  for (const id of ids) {
    indegree.set(id, (g.pred.get(id) ?? []).filter((p) => member.has(p)).length);
  }

  // Triggers are always roots even if something wired an edge back into them.
  const ranks = new Map<string, number>();
  const ready = ids
    .filter((id) => (indegree.get(id) ?? 0) === 0 || g.isTrigger.has(id))
    .sort();
  for (const id of ready) {
    ranks.set(id, 0);
    indegree.set(id, 0);
  }

  const queue = [...ready];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    const r = ranks.get(id) as number;
    for (const next of (g.succ.get(id) ?? []).filter((n) => member.has(n))) {
      if (g.isTrigger.has(next)) continue;
      ranks.set(next, Math.max(ranks.get(next) ?? 0, r + 1));
      const left = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, left);
      if (left <= 0) queue.push(next);
    }
  }

  // Anything still unranked sits on a cycle with no external entry point.
  // Seed the lowest remaining id and drain again until every node has a rank.
  const remaining = ids.filter((id) => !ranks.has(id)).sort();
  for (const seed of remaining) {
    if (ranks.has(seed)) continue;
    const stack = [seed];
    ranks.set(seed, 0);
    while (stack.length > 0) {
      const id = stack.pop() as string;
      const r = ranks.get(id) as number;
      for (const next of (g.succ.get(id) ?? []).filter((n) => member.has(n))) {
        if (ranks.has(next)) continue;
        ranks.set(next, r + 1);
        stack.push(next);
      }
    }
  }
  return ranks;
}

// ---------------------------------------------------------------------------
// 4. Crossing reduction
// ---------------------------------------------------------------------------

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Median-heuristic ordering. Alternates downward (order a layer by the median
 * index of its predecessors) and upward (by successors) sweeps. Nodes with no
 * neighbor in the reference layer keep their current slot, which keeps the
 * result stable instead of shuffling unconstrained nodes on every pass.
 */
function order(g: Graph, layers: string[][], passes: number): string[][] {
  const current = layers.map((l) => [...l]);

  const indexIn = (layer: string[]): Map<string, number> =>
    new Map(layer.map((id, i) => [id, i]));

  for (let pass = 0; pass < passes; pass++) {
    const down = pass % 2 === 0;
    const range = down
      ? current.map((_, i) => i).slice(1)
      : current.map((_, i) => i).slice(0, -1).reverse();

    for (const li of range) {
      const refIdx = indexIn(current[down ? li - 1 : li + 1]);
      const neighbors = down ? g.pred : g.succ;
      const keep = indexIn(current[li]);
      const scored = current[li].map((id) => {
        const m = median(
          (neighbors.get(id) ?? [])
            .map((n) => refIdx.get(n))
            .filter((v): v is number => v !== undefined),
        );
        return { id, key: m, fallback: keep.get(id) as number };
      });
      scored.sort((a, b) => {
        if (a.key === null || b.key === null) return a.fallback - b.fallback;
        if (a.key !== b.key) return a.key - b.key;
        return a.fallback - b.fallback;
      });
      current[li] = scored.map((s) => s.id);
    }
  }
  return current;
}

// ---------------------------------------------------------------------------
// 5. Coordinates
// ---------------------------------------------------------------------------

/**
 * Break a run of column widths into bands that each fit `maxWidth`.
 *
 * Always puts at least one column in a band: a single node wider than the whole
 * budget still has to go somewhere, and overflowing by one column reads better
 * than an empty band. Returns one band covering everything when there is no
 * budget, which is what keeps the unwrapped path byte-identical.
 */
export function bandColumns(
  columnWidths: number[],
  columnGap: number,
  maxWidth?: number,
): number[][] {
  if (!maxWidth || maxWidth <= 0 || columnWidths.length === 0) {
    return [columnWidths.map((_, i) => i)];
  }
  const bands: number[][] = [];
  let current: number[] = [];
  let used = 0;
  for (let i = 0; i < columnWidths.length; i++) {
    const w = columnWidths[i];
    const cost = current.length === 0 ? w : columnGap + w;
    if (current.length > 0 && used + cost > maxWidth) {
      bands.push(current);
      current = [i];
      used = w;
      continue;
    }
    current.push(i);
    used += cost;
  }
  if (current.length > 0) bands.push(current);
  return bands;
}

interface Placed {
  positions: LayoutPosition[];
  height: number;
}

function placeComponent(
  g: Graph,
  layers: string[][],
  sizeOf: (id: string) => NodeSize,
  geom: { columnGap: number; rowGap: number; bandGap: number; maxWidth?: number },
  originX: number,
  originY: number,
): Placed {
  // --- column widths: a column is as wide as its widest card, so a wide node
  // never bleeds into the next one. This is the fix for "nodes stacked on each
  // other"; the banding below is what keeps the run inside the pane.
  const columnWidth = layers.map((layer) =>
    layer.reduce((m, id) => Math.max(m, sizeOf(id).width), 0),
  );
  const bands = bandColumns(columnWidth, geom.columnGap, geom.maxWidth);
  const bandOfColumn = new Map<number, number>();
  const columnX: number[] = new Array(layers.length).fill(originX);
  for (let b = 0; b < bands.length; b++) {
    let cursorX = originX;
    for (const ci of bands[b]) {
      columnX[ci] = cursorX;
      cursorX += columnWidth[ci] + geom.columnGap;
      bandOfColumn.set(ci, b);
    }
  }

  // --- y: stack each column top-down using real heights.
  const y = new Map<string, number>();
  const columnHeight: number[] = [];
  for (let li = 0; li < layers.length; li++) {
    let cursorY = 0;
    for (const id of layers[li]) {
      y.set(id, cursorY);
      cursorY += sizeOf(id).height + geom.rowGap;
    }
    columnHeight.push(Math.max(0, cursorY - geom.rowGap));
  }

  // Centre every column on the tallest one so the flow reads along a spine.
  const tallest = columnHeight.reduce((m, h) => Math.max(m, h), 0);
  for (let li = 0; li < layers.length; li++) {
    const shift = (tallest - columnHeight[li]) / 2;
    for (const id of layers[li]) y.set(id, (y.get(id) as number) + shift);
  }

  // --- straighten: pull each node toward the vertical centre of its
  // predecessors, then re-separate within the column so nothing collides.
  // Two passes straightens long chains without oscillating.
  for (let pass = 0; pass < 2; pass++) {
    for (let li = 1; li < layers.length; li++) {
      const desired = new Map<string, number>();
      for (const id of layers[li]) {
        const centres = (g.pred.get(id) ?? [])
          .filter((p) => y.has(p))
          .map((p) => (y.get(p) as number) + sizeOf(p).height / 2);
        const target = median(centres);
        if (target === null) continue;
        desired.set(id, target - sizeOf(id).height / 2);
      }
      if (desired.size === 0) continue;
      let floor = -Infinity;
      for (const id of layers[li]) {
        const want = desired.get(id) ?? (y.get(id) as number);
        const next = Math.max(want, floor);
        y.set(id, next);
        floor = next + sizeOf(id).height + geom.rowGap;
      }
    }
  }

  // --- stack the bands. Every band was laid out on the same vertical run, so
  // each one is shifted down to sit below the one before it, and normalised so
  // the first starts at originY.
  const positions: LayoutPosition[] = [];
  let bandTopY = originY;
  let maxBottom = originY;

  for (let b = 0; b < bands.length; b++) {
    const ids = bands[b].flatMap((ci) => layers[ci]);
    if (ids.length === 0) continue;

    let top = Infinity;
    let bottom = -Infinity;
    for (const id of ids) {
      const ny = y.get(id) as number;
      if (ny < top) top = ny;
      if (ny + sizeOf(id).height > bottom) bottom = ny + sizeOf(id).height;
    }
    const shift = bandTopY - top;

    for (const ci of bands[b]) {
      for (const id of layers[ci]) {
        const py = Math.round((y.get(id) as number) + shift);
        positions.push({ id, position: { x: columnX[ci], y: py } });
        if (py + sizeOf(id).height > maxBottom) maxBottom = py + sizeOf(id).height;
      }
    }
    bandTopY += bottom - top + geom.bandGap;
  }

  return { positions, height: maxBottom - originY };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Lay the definition out left-to-right in dimension-aware columns.
 *
 * Guarantees (asserted by the tests):
 *   - no two node boxes overlap
 *   - every edge points strictly rightwards, except edges inside a cycle
 *   - deterministic for a given (definition, sizes) pair
 *   - `[]` for an empty definition
 */
export function layeredLayout(
  def: PipelineDefinition,
  options: LayeredLayoutOptions = {},
): LayoutPosition[] {
  if (def.nodes.length === 0) return [];

  const defaultSize = options.defaultSize ?? DEFAULT_NODE_SIZE;
  const sizes = options.sizes;
  const sizeOf = (id: string): NodeSize => {
    const s = sizes?.get(id);
    if (!s) return defaultSize;
    return {
      width: s.width > 0 ? s.width : defaultSize.width,
      height: s.height > 0 ? s.height : defaultSize.height,
    };
  };

  const geom = {
    columnGap: options.columnGap ?? DEFAULT_COLUMN_GAP,
    rowGap: options.rowGap ?? DEFAULT_ROW_GAP,
    bandGap: options.bandGap ?? DEFAULT_BAND_GAP,
    maxWidth: options.maxWidth,
  };
  const componentGap = options.componentGap ?? DEFAULT_COMPONENT_GAP;
  const startX = options.startX ?? DEFAULT_START_X;
  const startY = options.startY ?? DEFAULT_START_Y;
  const passes = options.orderingPasses ?? DEFAULT_ORDERING_PASSES;

  const g = buildGraph(def);
  const out: LayoutPosition[] = [];
  let bandY = startY;

  for (const ids of components(g)) {
    const ranks = rank(g, ids);
    const maxRank = ids.reduce((m, id) => Math.max(m, ranks.get(id) ?? 0), 0);
    const layers: string[][] = Array.from({ length: maxRank + 1 }, () => []);
    for (const id of [...ids].sort()) {
      layers[ranks.get(id) ?? 0].push(id);
    }
    const ordered = order(g, layers, passes);
    const placed = placeComponent(g, ordered, sizeOf, geom, startX, bandY);
    out.push(...placed.positions);
    bandY += placed.height + componentGap;
  }

  // Stable output order (by id) keeps snapshots and diffs readable.
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}
