// Tests for the draw-time cycle check.
//
// The server already refuses to publish a pipeline with a cycle. This is the
// same rule said earlier, at the moment the edge is drawn, so the shape never
// gets built in the first place.

import { describe, it, expect } from 'vitest';
import { wouldCreateCycle } from '../detectCycles';
import type { PipelineNode, PipelineEdge, NodeData } from '../../../../types/pipeline';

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

const nodes = [node('t', 'trigger'), node('a'), node('b'), node('c')];
const chain = [edge('e1', 't', 'a'), edge('e2', 'a', 'b'), edge('e3', 'b', 'c')];

describe('wouldCreateCycle', () => {
  it('allows an edge that keeps the flow going forwards', () => {
    expect(wouldCreateCycle(nodes, chain, { source: 'a', target: 'c' })).toBe(false);
  });

  it('refuses an edge that closes the chain back on itself', () => {
    expect(wouldCreateCycle(nodes, chain, { source: 'c', target: 'a' })).toBe(true);
  });

  it('refuses the shortest possible loop back', () => {
    expect(wouldCreateCycle(nodes, chain, { source: 'b', target: 'a' })).toBe(true);
  });

  it('refuses an edge back into the start of the pipeline', () => {
    expect(wouldCreateCycle(nodes, chain, { source: 'c', target: 't' })).toBe(true);
  });

  it('refuses a self-loop', () => {
    expect(wouldCreateCycle(nodes, chain, { source: 'a', target: 'a' })).toBe(true);
  });

  it('allows the first edge into an unconnected node', () => {
    const withOrphan = [...nodes, node('d')];
    expect(wouldCreateCycle(withOrphan, chain, { source: 'c', target: 'd' })).toBe(false);
  });

  it('allows a diamond — two paths that rejoin are not a loop', () => {
    const edges = [edge('e1', 't', 'a'), edge('e2', 't', 'b'), edge('e3', 'a', 'c')];
    expect(wouldCreateCycle(nodes, edges, { source: 'b', target: 'c' })).toBe(false);
  });

  it('does not mutate the caller’s edge list', () => {
    const edges = [...chain];
    wouldCreateCycle(nodes, edges, { source: 'c', target: 'a' });
    expect(edges).toHaveLength(chain.length);
  });

  it('reports an existing cycle even when the candidate is innocent', () => {
    // Honest about the check's shape: it asks whether the RESULT has a cycle,
    // not whether this edge caused it. A definition that already loops cannot
    // have edges added to it until the loop is broken.
    const looped = [...chain, edge('e4', 'c', 'a')];
    expect(wouldCreateCycle([...nodes, node('d')], looped, { source: 'c', target: 'd' })).toBe(true);
  });
});
