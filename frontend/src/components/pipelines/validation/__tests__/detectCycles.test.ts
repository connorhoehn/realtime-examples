// frontend/src/components/pipelines/validation/__tests__/detectCycles.test.ts
//
// Tests for detectCycles: null for acyclic graphs (empty, linear, diamond),
// edge id returned for cycles (self-loop, two-node, longer chain), and
// edges to unknown nodes handled gracefully.

import { describe, it, expect } from 'vitest';
import { detectCycles } from '../detectCycles';
import type { PipelineEdge, PipelineNode } from '../../../../types/pipeline';

function node(id: string): PipelineNode {
  return { id, type: 'llm', position: { x: 0, y: 0 }, data: { type: 'llm' } as PipelineNode['data'] };
}

function edge(id: string, source: string, target: string): PipelineEdge {
  return { id, source, target, sourceHandle: 'out', targetHandle: 'in' };
}

// ---------------------------------------------------------------------------
// Acyclic graphs
// ---------------------------------------------------------------------------

describe('detectCycles — acyclic graphs', () => {
  it('returns null for an empty graph', () => {
    expect(detectCycles([], [])).toBeNull();
  });

  it('returns null for a single node with no edges', () => {
    expect(detectCycles([node('a')], [])).toBeNull();
  });

  it('returns null for a linear chain a→b→c', () => {
    expect(detectCycles(
      [node('a'), node('b'), node('c')],
      [edge('e1', 'a', 'b'), edge('e2', 'b', 'c')],
    )).toBeNull();
  });

  it('returns null for a diamond (a→b, a→c, b→d, c→d)', () => {
    expect(detectCycles(
      [node('a'), node('b'), node('c'), node('d')],
      [edge('e1', 'a', 'b'), edge('e2', 'a', 'c'), edge('e3', 'b', 'd'), edge('e4', 'c', 'd')],
    )).toBeNull();
  });

  it('returns null for two disconnected linear chains', () => {
    expect(detectCycles(
      [node('a'), node('b'), node('c'), node('d')],
      [edge('e1', 'a', 'b'), edge('e2', 'c', 'd')],
    )).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Cyclic graphs
// ---------------------------------------------------------------------------

describe('detectCycles — cyclic graphs', () => {
  it('returns the back-edge id for a self-loop a→a', () => {
    const result = detectCycles([node('a')], [edge('self', 'a', 'a')]);
    expect(result).toBe('self');
  });

  it('returns the back-edge id for a two-node cycle a→b→a', () => {
    const result = detectCycles(
      [node('a'), node('b')],
      [edge('e1', 'a', 'b'), edge('e2', 'b', 'a')],
    );
    expect(result).toBe('e2'); // back-edge is e2 (the closing edge)
  });

  it('returns an edge id for a longer cycle a→b→c→a', () => {
    const result = detectCycles(
      [node('a'), node('b'), node('c')],
      [edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'c', 'a')],
    );
    expect(result).not.toBeNull();
  });

  it('returns an edge id when only one branch of a fork cycles', () => {
    // a→b, a→c, c→a (cycle on right branch)
    const result = detectCycles(
      [node('a'), node('b'), node('c')],
      [edge('e1', 'a', 'b'), edge('e2', 'a', 'c'), edge('e3', 'c', 'a')],
    );
    expect(result).toBe('e3');
  });
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------

describe('detectCycles — edge cases', () => {
  it('handles edges with source not in nodes list without crashing', () => {
    // Edge from unknown node — adjacency.get returns undefined
    const result = detectCycles([node('b')], [edge('e1', 'ghost', 'b')]);
    expect(result).toBeNull(); // ghost source not in adjacency map, ignored
  });

  it('handles disconnected graph where only one component has a cycle', () => {
    // Component 1: a→b (acyclic). Component 2: c→d→c (cyclic).
    const result = detectCycles(
      [node('a'), node('b'), node('c'), node('d')],
      [edge('e1', 'a', 'b'), edge('e2', 'c', 'd'), edge('e3', 'd', 'c')],
    );
    expect(result).not.toBeNull();
  });
});
