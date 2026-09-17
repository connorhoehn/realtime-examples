// Tests for the `autoArrange` shim.
//
// The layout itself is exercised in `canvas/layout/__tests__/layeredLayout.test.ts`.
// What matters here is the surface the toolbar and the keybindings call, and the
// invariants the editor depends on. These are deliberately behavioural rather
// than arithmetic: the previous suite pinned exact pixel math for a 280px column
// pitch against 320px-wide nodes, so it stayed green while every stock pipeline
// rendered with its columns overlapping.

import { describe, it, expect } from 'vitest';
import { autoArrange } from '../autoArrange';
import { countOverlaps } from '../layout/layoutHealth';
import { DEFAULT_NODE_SIZE } from '../layout/layeredLayout';
import type { NodeSize } from '../layout/layeredLayout';
import type {
  PipelineDefinition,
  PipelineNode,
  PipelineEdge,
  NodeData,
} from '../../../../types/pipeline';

// ---------------------------------------------------------------------------
// Helpers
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

function apply(d: PipelineDefinition, sizes?: ReadonlyMap<string, NodeSize>): PipelineDefinition {
  const pos = new Map(autoArrange(d, { sizes }).map((p) => [p.id, p.position]));
  return { ...d, nodes: d.nodes.map((n) => ({ ...n, position: pos.get(n.id) ?? n.position })) };
}

function posMap(result: ReturnType<typeof autoArrange>) {
  return new Map(result.map((r) => [r.id, r.position]));
}

// ---------------------------------------------------------------------------

describe('autoArrange', () => {
  it('returns [] for an empty definition', () => {
    expect(autoArrange(def([], []))).toEqual([]);
  });

  it('returns one position per node', () => {
    const d = def([node('t', 'trigger'), node('a'), node('b')], [edge('e1', 't', 'a')]);
    expect(autoArrange(d)).toHaveLength(3);
  });

  it('never overlaps two nodes', () => {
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
    expect(countOverlaps(apply(d))).toBe(0);
  });

  it('leaves at least a full node width between adjacent columns', () => {
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    const pos = posMap(autoArrange(d));
    expect(pos.get('a')!.x - pos.get('t')!.x).toBeGreaterThan(DEFAULT_NODE_SIZE.width);
  });

  it('flows left-to-right from the trigger', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('b')],
      [edge('e1', 't', 'a'), edge('e2', 'a', 'b')],
    );
    const pos = posMap(autoArrange(d));
    expect(pos.get('t')!.x).toBeLessThan(pos.get('a')!.x);
    expect(pos.get('a')!.x).toBeLessThan(pos.get('b')!.x);
  });

  it('straightens a linear chain onto one row', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('b')],
      [edge('e1', 't', 'a'), edge('e2', 'a', 'b')],
    );
    const pos = posMap(autoArrange(d));
    expect(pos.get('a')!.y).toBe(pos.get('t')!.y);
    expect(pos.get('b')!.y).toBe(pos.get('t')!.y);
  });

  it('spreads siblings vertically', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('b')],
      [edge('e1', 't', 'a'), edge('e2', 't', 'b')],
    );
    const pos = posMap(autoArrange(d));
    expect(pos.get('a')!.x).toBe(pos.get('b')!.x);
    expect(pos.get('a')!.y).not.toBe(pos.get('b')!.y);
  });

  it('places a disconnected sub-graph below the main flow', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('orphan')],
      [edge('e1', 't', 'a')],
    );
    const pos = posMap(autoArrange(d));
    expect(pos.get('orphan')!.y).toBeGreaterThan(pos.get('t')!.y);
    expect(countOverlaps(apply(d))).toBe(0);
  });

  it('uses measured sizes when they are supplied', () => {
    const sizes = new Map<string, NodeSize>([
      ['t', { width: 700, height: 104 }],
      ['a', { width: 320, height: 104 }],
    ]);
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    const pos = posMap(autoArrange(d, { sizes }));
    expect(pos.get('a')!.x - pos.get('t')!.x).toBeGreaterThan(700);
    expect(countOverlaps(apply(d, sizes), sizes)).toBe(0);
  });

  it('honours startX and startY', () => {
    const d = def([node('t', 'trigger')], []);
    expect(autoArrange(d, { startX: 100, startY: 200 })[0].position).toEqual({ x: 100, y: 200 });
  });

  it('is deterministic', () => {
    const d = def(
      [node('t', 'trigger'), node('a'), node('b')],
      [edge('e1', 't', 'a'), edge('e2', 't', 'b')],
    );
    expect(autoArrange(d)).toEqual(autoArrange(d));
  });

  it('tolerates edges referencing ids that are not in the node list', () => {
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'ghost')]);
    expect(autoArrange(d)).toHaveLength(2);
  });
});
