// Tests for the layered layout engine.
//
// These assert INVARIANTS (no overlap, a real gutter, edges point right,
// determinism) rather than pixel coordinates. The old autoArrange tests pinned
// exact arithmetic, so they could not notice that no pipeline in the system was
// actually laid out by that code — every stored definition arrived on its own
// zero-gutter 200px pitch and stayed there.

import { describe, it, expect } from 'vitest';
import { bandColumns, layeredLayout, DEFAULT_NODE_SIZE } from '../layeredLayout';
import type { NodeSize } from '../layeredLayout';
import { assessLayout, countOverlaps, minClearance } from '../layoutHealth';
import type {
  PipelineDefinition,
  PipelineNode,
  PipelineEdge,
  NodeData,
} from '../../../../../types/pipeline';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function node(id: string, type: PipelineNode['type'] = 'llm'): PipelineNode {
  const data: NodeData =
    type === 'trigger'
      ? { type: 'trigger', triggerType: 'manual' }
      : {
          type: 'llm',
          provider: 'anthropic',
          model: 'x',
          systemPrompt: '',
          userPromptTemplate: '',
          streaming: false,
        };
  return { id, type, position: { x: 0, y: 0 }, data };
}

function edge(id: string, source: string, target: string): PipelineEdge {
  return { id, source, target, sourceHandle: 'out', targetHandle: 'in' };
}

function def(nodes: PipelineNode[], edges: PipelineEdge[]): PipelineDefinition {
  return {
    id: 'pd',
    name: 'Test',
    version: 1,
    status: 'draft',
    nodes,
    edges,
    triggerBindings: [],
    createdBy: 'u1',
    createdAt: '',
    updatedAt: '',
  };
}

/** Re-apply computed positions onto the definition so health checks can run. */
function applied(
  d: PipelineDefinition,
  sizes?: ReadonlyMap<string, NodeSize>,
): PipelineDefinition {
  const positions = new Map(
    layeredLayout(d, { sizes }).map((p) => [p.id, p.position]),
  );
  return {
    ...d,
    nodes: d.nodes.map((n) => ({ ...n, position: positions.get(n.id) ?? n.position })),
  };
}

function xOf(d: PipelineDefinition, sizes?: ReadonlyMap<string, NodeSize>) {
  return new Map(layeredLayout(d, { sizes }).map((p) => [p.id, p.position.x]));
}

// ---------------------------------------------------------------------------

describe('layeredLayout — degenerate inputs', () => {
  it('returns [] for an empty definition', () => {
    expect(layeredLayout(def([], []))).toEqual([]);
  });

  it('returns one position per node', () => {
    const d = def([node('t', 'trigger'), node('a'), node('b')], [edge('e1', 't', 'a')]);
    expect(layeredLayout(d)).toHaveLength(3);
  });

  it('ignores edges referencing unknown ids', () => {
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'ghost')]);
    expect(() => layeredLayout(d)).not.toThrow();
    expect(layeredLayout(d)).toHaveLength(2);
  });

  it('survives a self-loop', () => {
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 'a', 'a')]);
    expect(layeredLayout(d)).toHaveLength(2);
  });

  it('survives a cycle with no entry point', () => {
    const d = def(
      [node('a'), node('b'), node('c')],
      [edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'c', 'a')],
    );
    expect(layeredLayout(d)).toHaveLength(3);
    expect(countOverlaps(applied(d))).toBe(0);
  });
});

// ---------------------------------------------------------------------------

describe('layeredLayout — no overlap (the regression this engine exists for)', () => {
  it('leaves a gutter between columns for default-width nodes', () => {
    // Stored pipelines place nodes on a 200px pitch with 200-unit-wide cards,
    // so every adjacent pair touched with no gutter at all.
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    const x = xOf(d);
    expect(x.get('a')! - x.get('t')!).toBeGreaterThan(DEFAULT_NODE_SIZE.width);
    expect(countOverlaps(applied(d))).toBe(0);
  });

  it('reserves space for the widest node in a column', () => {
    const sizes = new Map<string, NodeSize>([
      ['t', { width: 320, height: 104 }],
      ['wide', { width: 640, height: 104 }],
      ['a', { width: 320, height: 104 }],
      ['z', { width: 320, height: 104 }],
    ]);
    const d = def(
      [node('t', 'trigger'), node('wide'), node('a'), node('z')],
      [edge('e1', 't', 'wide'), edge('e2', 't', 'a'), edge('e3', 'wide', 'z'), edge('e4', 'a', 'z')],
    );
    const x = xOf(d, sizes);
    expect(x.get('z')! - x.get('wide')!).toBeGreaterThan(640);
    expect(countOverlaps(applied(d, sizes), sizes)).toBe(0);
  });

  it('separates tall nodes sharing a column', () => {
    const sizes = new Map<string, NodeSize>([
      ['t', { width: 320, height: 104 }],
      ['a', { width: 320, height: 400 }],
      ['b', { width: 320, height: 400 }],
    ]);
    const d = def(
      [node('t', 'trigger'), node('a'), node('b')],
      [edge('e1', 't', 'a'), edge('e2', 't', 'b')],
    );
    expect(countOverlaps(applied(d, sizes), sizes)).toBe(0);
  });

  it('produces a non-degenerate layout for a fan-out/fan-in graph', () => {
    const nodes = [node('t', 'trigger'), ...['a', 'b', 'c', 'd'].map((id) => node(id)), node('z')];
    const edges = [
      edge('e1', 't', 'a'),
      edge('e2', 't', 'b'),
      edge('e3', 't', 'c'),
      edge('e4', 't', 'd'),
      edge('e5', 'a', 'z'),
      edge('e6', 'b', 'z'),
      edge('e7', 'c', 'z'),
      edge('e8', 'd', 'z'),
    ];
    const d = def(nodes, edges);
    expect(assessLayout(applied(d))).toEqual({ degenerate: false });
  });
});

// ---------------------------------------------------------------------------

describe('layeredLayout — edges point rightwards', () => {
  it('places every node right of all its predecessors in a diamond', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('b'), node('c')],
      [edge('e1', 't', 'a'), edge('e2', 't', 'b'), edge('e3', 'a', 'c'), edge('e4', 'b', 'c')],
    );
    const x = xOf(d);
    expect(x.get('a')).toBeGreaterThan(x.get('t')!);
    expect(x.get('b')).toBeGreaterThan(x.get('t')!);
    expect(x.get('c')).toBeGreaterThan(x.get('a')!);
    expect(x.get('c')).toBeGreaterThan(x.get('b')!);
  });

  it('ranks by longest path, not first-visit depth', () => {
    // t -> z directly, and t -> a -> b -> z. BFS put z in column 1, drawing the
    // b -> z edge backwards. Longest path puts z after b.
    const d = def(
      [node('t', 'trigger'), node('a'), node('b'), node('z')],
      [edge('e1', 't', 'z'), edge('e2', 't', 'a'), edge('e3', 'a', 'b'), edge('e4', 'b', 'z')],
    );
    const x = xOf(d);
    expect(x.get('z')).toBeGreaterThan(x.get('b')!);
  });

  it('keeps the trigger in the leftmost column even with an edge back into it', () => {
    const d = def(
      [node('t', 'trigger'), node('a')],
      [edge('e1', 't', 'a'), edge('e2', 'a', 't')],
    );
    const x = xOf(d);
    expect(x.get('t')).toBeLessThan(x.get('a')!);
  });
});

// ---------------------------------------------------------------------------

describe('layeredLayout — disconnected components', () => {
  it('gives an unconnected sub-graph its own band rather than one orphan column', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('x'), node('y')],
      [edge('e1', 't', 'a'), edge('e2', 'x', 'y')],
    );
    const pos = new Map(layeredLayout(d).map((p) => [p.id, p.position]));
    // Second component starts back at the left margin, below the first.
    expect(pos.get('x')!.x).toBe(pos.get('t')!.x);
    expect(pos.get('x')!.y).toBeGreaterThan(pos.get('t')!.y);
    // ...and still flows left-to-right within itself.
    expect(pos.get('y')!.x).toBeGreaterThan(pos.get('x')!.x);
    expect(countOverlaps(applied(d))).toBe(0);
  });

  it('puts the trigger component first', () => {
    const d = def(
      [node('lonely'), node('t', 'trigger'), node('a')],
      [edge('e1', 't', 'a')],
    );
    const pos = new Map(layeredLayout(d).map((p) => [p.id, p.position]));
    expect(pos.get('t')!.y).toBeLessThan(pos.get('lonely')!.y);
  });
});

// ---------------------------------------------------------------------------

describe('layeredLayout — determinism and options', () => {
  it('is deterministic across runs', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('b'), node('c')],
      [edge('e1', 't', 'a'), edge('e2', 't', 'b'), edge('e3', 'a', 'c'), edge('e4', 'b', 'c')],
    );
    expect(layeredLayout(d)).toEqual(layeredLayout(d));
  });

  it('honours startX and startY', () => {
    const d = def([node('t', 'trigger')], []);
    const [only] = layeredLayout(d, { startX: 100, startY: 200 });
    expect(only.position).toEqual({ x: 100, y: 200 });
  });

  it('honours columnGap', () => {
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    const tight = xOf(d, undefined);
    const wide = new Map(
      layeredLayout(d, { columnGap: 400 }).map((p) => [p.id, p.position.x]),
    );
    expect(wide.get('a')! - wide.get('t')!).toBeGreaterThan(tight.get('a')! - tight.get('t')!);
  });

  it('falls back to the default size for unmeasured nodes', () => {
    const sizes = new Map<string, NodeSize>([['t', { width: 0, height: 0 }]]);
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    const x = xOf(d, sizes);
    expect(x.get('a')! - x.get('t')!).toBeGreaterThan(DEFAULT_NODE_SIZE.width);
  });
});

// ---------------------------------------------------------------------------

describe('assessLayout', () => {
  it('passes a single node', () => {
    expect(assessLayout(def([node('a')], []))).toEqual({ degenerate: false });
  });

  it('flags a definition whose nodes all sit at the origin', () => {
    const d = def([node('a'), node('b')], []);
    const verdict = assessLayout(d);
    expect(verdict.degenerate).toBe(true);
    expect(verdict.degenerate && verdict.reason).toBe('unpositioned');
  });

  it('flags the 200px-pitch layout every stored pipeline ships with', () => {
    // 200-unit-wide cards on a 200px pitch: no overlap, but zero gutter.
    const sizes = new Map<string, NodeSize>([
      ['t', { width: 200, height: 64 }],
      ['a', { width: 200, height: 64 }],
    ]);
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    d.nodes[0].position = { x: 0, y: 0 };
    d.nodes[1].position = { x: 200, y: 0 };
    const verdict = assessLayout(d, sizes);
    expect(verdict.degenerate).toBe(true);
    expect(verdict.degenerate && verdict.reason).toBe('cramped');
  });

  it('flags a genuine overlap as overlapping, not cramped', () => {
    const sizes = new Map<string, NodeSize>([
      ['t', { width: 200, height: 64 }],
      ['a', { width: 200, height: 64 }],
    ]);
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    d.nodes[0].position = { x: 0, y: 0 };
    d.nodes[1].position = { x: 90, y: 0 };
    const verdict = assessLayout(d, sizes);
    expect(verdict.degenerate && verdict.reason).toBe('overlapping');
  });

  it('leaves a hand-arranged layout alone', () => {
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    d.nodes[0].position = { x: 0, y: 0 };
    d.nodes[1].position = { x: 480, y: 120 };
    expect(assessLayout(d)).toEqual({ degenerate: false });
  });

  it('leaves nodes alone once they clear the minimum gutter', () => {
    const sizes = new Map<string, NodeSize>([
      ['a', { width: 200, height: 64 }],
      ['b', { width: 200, height: 64 }],
    ]);
    const d = def([node('a'), node('b')], []);
    d.nodes[0].position = { x: 0, y: 0 };
    d.nodes[1].position = { x: 240, y: 0 };
    expect(assessLayout(d, sizes)).toEqual({ degenerate: false });
  });

  it('gives every re-laid-out graph a real gutter', () => {
    const sizes = new Map<string, NodeSize>(
      ['t', 'a', 'b', 'c'].map((id) => [id, { width: 200, height: 64 }]),
    );
    const d = def(
      [node('t', 'trigger'), node('a'), node('b'), node('c')],
      [edge('e1', 't', 'a'), edge('e2', 't', 'b'), edge('e3', 'a', 'c'), edge('e4', 'b', 'c')],
    );
    expect(minClearance(applied(d, sizes), sizes)).toBeGreaterThanOrEqual(32);
  });

  it('reports every re-laid-out graph as healthy', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('b'), node('c'), node('d')],
      [
        edge('e1', 't', 'a'),
        edge('e2', 't', 'b'),
        edge('e3', 'a', 'c'),
        edge('e4', 'b', 'c'),
        edge('e5', 'c', 'd'),
      ],
    );
    expect(assessLayout(applied(d))).toEqual({ degenerate: false });
  });
});

// ---------------------------------------------------------------------------

describe('bandColumns', () => {
  it('returns one band covering everything when there is no budget', () => {
    expect(bandColumns([200, 200, 200], 96)).toEqual([[0, 1, 2]]);
  });

  it('fills a band up to the budget and then starts the next', () => {
    // 200 + 96 + 200 = 496 fits in 600; adding another costs 296 more.
    expect(bandColumns([200, 200, 200, 200], 96, 600)).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  it('never leaves a band empty, even for a column wider than the budget', () => {
    expect(bandColumns([900, 900], 96, 300)).toEqual([[0], [1]]);
  });

  it('accounts for the gap between columns, not just their widths', () => {
    // Three 200s are 600 of node, but 792 with two gaps — so only two fit.
    expect(bandColumns([200, 200, 200], 96, 700)).toEqual([[0, 1], [2]]);
  });

  it('handles an empty column list', () => {
    expect(bandColumns([], 96, 600)).toEqual([[]]);
  });
});

// ---------------------------------------------------------------------------

describe('layeredLayout — wrapping to a width budget', () => {
  const sizes = new Map<string, NodeSize>(
    ['t', 'a', 'b', 'c', 'd', 'e'].map((id) => [id, { width: 200, height: 64 }]),
  );

  /** Six-step chain: t -> a -> b -> c -> d -> e. */
  function chain(): PipelineDefinition {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    return def(
      [node('t', 'trigger'), ...ids.map((id) => node(id))],
      ids.map((id, i) => edge(`e${i}`, i === 0 ? 't' : ids[i - 1], id)),
    );
  }

  it('lays a long chain out in one run when no budget is given', () => {
    const pos = new Map(layeredLayout(chain(), { sizes }).map((p) => [p.id, p.position]));
    const ys = new Set([...pos.values()].map((p) => p.y));
    expect(ys.size).toBe(1);
  });

  it('wraps the chain into bands that fit the budget', () => {
    const out = layeredLayout(chain(), { sizes, maxWidth: 700 });
    const widest = Math.max(...out.map((p) => p.position.x + 200));
    expect(widest).toBeLessThanOrEqual(40 + 700);
    // Two columns per band over six steps means three rows.
    expect(new Set(out.map((p) => p.position.y)).size).toBe(3);
  });

  it('restarts each band at the left margin', () => {
    const pos = new Map(
      layeredLayout(chain(), { sizes, maxWidth: 700 }).map((p) => [p.id, p.position]),
    );
    expect(pos.get('b')!.x).toBe(pos.get('t')!.x);
    expect(pos.get('d')!.x).toBe(pos.get('t')!.x);
  });

  it('keeps reading order: left-to-right within a band, then down', () => {
    const pos = new Map(
      layeredLayout(chain(), { sizes, maxWidth: 700 }).map((p) => [p.id, p.position]),
    );
    expect(pos.get('a')!.x).toBeGreaterThan(pos.get('t')!.x);
    expect(pos.get('a')!.y).toBe(pos.get('t')!.y);
    expect(pos.get('b')!.y).toBeGreaterThan(pos.get('a')!.y);
  });

  it('still never overlaps once wrapped', () => {
    const d = chain();
    const positions = new Map(
      layeredLayout(d, { sizes, maxWidth: 700 }).map((p) => [p.id, p.position]),
    );
    const laid = {
      ...d,
      nodes: d.nodes.map((n) => ({ ...n, position: positions.get(n.id) ?? n.position })),
    };
    expect(countOverlaps(laid, sizes)).toBe(0);
    expect(minClearance(laid, sizes)).toBeGreaterThanOrEqual(32);
  });

  it('degrades to one node per row when the pane is very narrow', () => {
    // The 204-unit canvas the editor collapses to at a 1100px window.
    const out = layeredLayout(chain(), { sizes, maxWidth: 204 });
    expect(new Set(out.map((p) => p.position.y)).size).toBe(6);
    expect(new Set(out.map((p) => p.position.x)).size).toBe(1);
  });

  it('wraps a fan-out without splitting a column across bands', () => {
    const fanSizes = new Map<string, NodeSize>(
      ['t', 'a', 'b', 'c'].map((id) => [id, { width: 200, height: 64 }]),
    );
    const d = def(
      [node('t', 'trigger'), node('a'), node('b'), node('c')],
      [edge('e1', 't', 'a'), edge('e2', 't', 'b'), edge('e3', 'a', 'c'), edge('e4', 'b', 'c')],
    );
    const pos = new Map(
      layeredLayout(d, { sizes: fanSizes, maxWidth: 500 }).map((p) => [p.id, p.position]),
    );
    // a and b share a column, so they stay on the same band whatever the budget.
    expect(pos.get('a')!.x).toBe(pos.get('b')!.x);
  });
});
