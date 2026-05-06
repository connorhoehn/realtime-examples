// frontend/src/components/pipelines/canvas/__tests__/autoArrange.test.ts
//
// Tests for autoArrange: empty graph, no trigger, single trigger, linear chain,
// diamond, orphans, custom options, multiple triggers (determinism), and
// corrupt edges (source/target not in nodes).

import { describe, it, expect } from 'vitest';
import { autoArrange } from '../autoArrange';
import type { PipelineDefinition, PipelineNode, PipelineEdge, NodeData } from '../../../../types/pipeline';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function node(id: string, type: PipelineNode['type'] = 'llm'): PipelineNode {
  const data: NodeData = type === 'trigger'
    ? { type: 'trigger', triggerType: 'manual' }
    : { type: 'llm', provider: 'anthropic', model: 'x', systemPrompt: '', userPromptTemplate: '', streaming: false };
  return { id, type, position: { x: 0, y: 0 }, data };
}

function edge(id: string, source: string, target: string): PipelineEdge {
  return { id, source, target, sourceHandle: 'out', targetHandle: 'in' };
}

function def(nodes: PipelineNode[], edges: PipelineEdge[]): PipelineDefinition {
  return {
    id: 'pd', name: 'Test', version: 1, status: 'draft',
    nodes, edges, triggerBindings: [], createdBy: 'u1', createdAt: '', updatedAt: '',
  };
}

function posMap(result: ReturnType<typeof autoArrange>) {
  return new Map(result.map((r) => [r.id, r.position]));
}

const DEFAULT_LAYER_X = 280;
const DEFAULT_START_X = 40;
const DEFAULT_START_Y = 40;
const DEFAULT_NODE_SPACING_Y = 120;

// ---------------------------------------------------------------------------
// Empty graph
// ---------------------------------------------------------------------------

describe('autoArrange — empty graph', () => {
  it('returns [] for no nodes', () => {
    expect(autoArrange(def([], []))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// No trigger — all orphans in single column
// ---------------------------------------------------------------------------

describe('autoArrange — no trigger node', () => {
  it('places all nodes in the first column (x = startX)', () => {
    const nodes = [node('a'), node('b'), node('c')];
    const result = autoArrange(def(nodes, []));
    const pos = posMap(result);
    for (const [, p] of pos) {
      expect(p.x).toBe(DEFAULT_START_X);
    }
  });

  it('returns one position per node', () => {
    const nodes = [node('a'), node('b')];
    expect(autoArrange(def(nodes, []))).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Single trigger
// ---------------------------------------------------------------------------

describe('autoArrange — single trigger', () => {
  it('places the trigger at depth 0 (x = startX)', () => {
    const result = autoArrange(def([node('t', 'trigger')], []));
    expect(result[0].position.x).toBe(DEFAULT_START_X);
  });

  it('places the trigger at y = startY - nodeSpacingY/2 (single-node layer formula)', () => {
    const result = autoArrange(def([node('t', 'trigger')], []));
    const expected = DEFAULT_START_Y - DEFAULT_NODE_SPACING_Y / 2;
    expect(result[0].position.y).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// Linear chain: trigger → a → b
// ---------------------------------------------------------------------------

describe('autoArrange — linear chain', () => {
  const nodes = [node('t', 'trigger'), node('a'), node('b')];
  const edges = [edge('e1', 't', 'a'), edge('e2', 'a', 'b')];

  it('assigns x positions in strictly increasing order with correct spacing', () => {
    const result = autoArrange(def(nodes, edges));
    const pos = posMap(result);
    expect(pos.get('t')!.x).toBe(DEFAULT_START_X);
    expect(pos.get('a')!.x).toBe(DEFAULT_START_X + DEFAULT_LAYER_X);
    expect(pos.get('b')!.x).toBe(DEFAULT_START_X + 2 * DEFAULT_LAYER_X);
  });

  it('each single-node layer has identical y (single-node formula)', () => {
    const result = autoArrange(def(nodes, edges));
    const pos = posMap(result);
    const expected = DEFAULT_START_Y - DEFAULT_NODE_SPACING_Y / 2;
    expect(pos.get('t')!.y).toBe(expected);
    expect(pos.get('a')!.y).toBe(expected);
    expect(pos.get('b')!.y).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// Diamond: trigger → a, trigger → b, a → c, b → c
// ---------------------------------------------------------------------------

describe('autoArrange — diamond', () => {
  const nodes = [node('t', 'trigger'), node('a'), node('b'), node('c')];
  const edges = [
    edge('e1', 't', 'a'),
    edge('e2', 't', 'b'),
    edge('e3', 'a', 'c'),
    edge('e4', 'b', 'c'),
  ];

  it('trigger at depth 0, a/b at depth 1, c at depth 2', () => {
    const result = autoArrange(def(nodes, edges));
    const pos = posMap(result);
    expect(pos.get('t')!.x).toBe(DEFAULT_START_X);
    expect(pos.get('a')!.x).toBe(DEFAULT_START_X + DEFAULT_LAYER_X);
    expect(pos.get('b')!.x).toBe(DEFAULT_START_X + DEFAULT_LAYER_X);
    expect(pos.get('c')!.x).toBe(DEFAULT_START_X + 2 * DEFAULT_LAYER_X);
  });

  it('a and b are vertically spread in depth-1 layer', () => {
    const result = autoArrange(def(nodes, edges));
    const pos = posMap(result);
    expect(pos.get('a')!.y).not.toBe(pos.get('b')!.y);
  });
});

// ---------------------------------------------------------------------------
// Orphan nodes
// ---------------------------------------------------------------------------

describe('autoArrange — orphan nodes', () => {
  it('places orphans in a column to the right of the deepest reachable node', () => {
    // t → a → b (chain), c and d are orphans
    const nodes = [node('t', 'trigger'), node('a'), node('b'), node('c'), node('d')];
    const edges = [edge('e1', 't', 'a'), edge('e2', 'a', 'b')];
    const result = autoArrange(def(nodes, edges));
    const pos = posMap(result);
    const orphanX = DEFAULT_START_X + 3 * DEFAULT_LAYER_X; // depth 3
    expect(pos.get('c')!.x).toBe(orphanX);
    expect(pos.get('d')!.x).toBe(orphanX);
  });

  it('orphans are spread vertically within their column', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('b')];
    const edges = [edge('e1', 't', 'a')];
    const result = autoArrange(def(nodes, edges));
    const pos = posMap(result);
    // 'b' is orphan — placed in column at depth 2
    expect(pos.get('b')!.x).toBe(DEFAULT_START_X + 2 * DEFAULT_LAYER_X);
  });
});

// ---------------------------------------------------------------------------
// Custom options
// ---------------------------------------------------------------------------

describe('autoArrange — custom options', () => {
  it('respects layerSpacingX', () => {
    const nodes = [node('t', 'trigger'), node('a')];
    const edges = [edge('e1', 't', 'a')];
    const result = autoArrange(def(nodes, edges), { layerSpacingX: 400 });
    const pos = posMap(result);
    expect(pos.get('a')!.x).toBe(DEFAULT_START_X + 400);
  });

  it('respects startX', () => {
    const nodes = [node('t', 'trigger')];
    const result = autoArrange(def(nodes, []), { startX: 100 });
    expect(result[0].position.x).toBe(100);
  });

  it('respects startY (single-node y = startY - nodeSpacingY/2)', () => {
    const nodes = [node('t', 'trigger')];
    const result = autoArrange(def(nodes, []), { startY: 200 });
    // y = 200 + (0 - 1/2) * 120 = 200 - 60 = 140
    expect(result[0].position.y).toBe(140);
  });

  it('respects nodeSpacingY between siblings', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('b')];
    const edges = [edge('e1', 't', 'a'), edge('e2', 't', 'b')];
    const result = autoArrange(def(nodes, edges), { nodeSpacingY: 60 });
    const pos = posMap(result);
    const dy = Math.abs(pos.get('a')!.y - pos.get('b')!.y);
    expect(dy).toBe(60);
  });
});

// ---------------------------------------------------------------------------
// Multiple triggers — lowest id wins
// ---------------------------------------------------------------------------

describe('autoArrange — multiple trigger nodes', () => {
  it('roots BFS from the lowest-sorted trigger id', () => {
    const nodes = [
      node('trigger-b', 'trigger'),
      node('trigger-a', 'trigger'),
      node('x'),
    ];
    const edges = [
      edge('e1', 'trigger-a', 'x'),
      edge('e2', 'trigger-b', 'x'),
    ];
    const result = autoArrange(def(nodes, edges));
    const pos = posMap(result);
    // trigger-a is lowest alphabetically — it should be at depth 0
    expect(pos.get('trigger-a')!.x).toBe(DEFAULT_START_X);
  });
});

// ---------------------------------------------------------------------------
// Corrupt edges (source or target not in nodes)
// ---------------------------------------------------------------------------

describe('autoArrange — corrupt edges', () => {
  it('ignores edges with source not in nodes', () => {
    const nodes = [node('a')];
    const edges = [edge('e1', 'ghost', 'a')];
    expect(() => autoArrange(def(nodes, edges))).not.toThrow();
    expect(autoArrange(def(nodes, edges))).toHaveLength(1);
  });

  it('ignores edges with target not in nodes', () => {
    const nodes = [node('t', 'trigger')];
    const edges = [edge('e1', 't', 'ghost')];
    expect(() => autoArrange(def(nodes, edges))).not.toThrow();
    expect(autoArrange(def(nodes, edges))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

describe('autoArrange — determinism', () => {
  it('produces identical output on repeated calls', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('b'), node('c')];
    const edges = [edge('e1', 't', 'a'), edge('e2', 't', 'b'), edge('e3', 'b', 'c')];
    const d = def(nodes, edges);
    expect(autoArrange(d)).toEqual(autoArrange(d));
  });

  it('all nodes in the input appear exactly once in the output', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('b'), node('orphan')];
    const edges = [edge('e1', 't', 'a'), edge('e2', 'a', 'b')];
    const result = autoArrange(def(nodes, edges));
    const ids = result.map((r) => r.id).sort();
    expect(ids).toEqual(['a', 'b', 'orphan', 't']);
  });
});
