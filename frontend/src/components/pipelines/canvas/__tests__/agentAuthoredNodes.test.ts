// A definition written by an agent carries steps and wiring, not geometry.
//
// Such a pipeline saved, published, and then opened to a blank canvas: React
// Flow drops a node with no `position`, so nothing rendered, `nodesInitialized`
// never fired, and the auto-layout that exists for exactly this case sat
// waiting for measurements of nodes that were never drawn.

import { describe, it, expect } from 'vitest';
import { toRFNode } from '../PipelineCanvas';
import type { PipelineNode } from '../../../../types/pipeline';

function bare(id: string, type: string): PipelineNode {
  // Deliberately no `position` — this is the shape that arrives from the API.
  return { id, type, data: { type } } as unknown as PipelineNode;
}

describe('mapping an agent-authored node onto the canvas', () => {
  it('gives a node with no position one, so it renders at all', () => {
    const rf = toRFNode(bare('read', 'document:read'));
    expect(rf.position).toEqual({ x: 0, y: 0 });
  });

  it('leaves an authored position alone', () => {
    const node = { ...bare('a', 'action'), position: { x: 120, y: 40 } } as PipelineNode;
    expect(toRFNode(node).position).toEqual({ x: 120, y: 40 });
  });

  it('does not share one position object between nodes', () => {
    // A shared object would have every node move together the first time one
    // of them was dragged.
    const a = toRFNode(bare('a', 'action'));
    const b = toRFNode(bare('b', 'action'));
    expect(a.position).not.toBe(b.position);
  });

  it('still carries the node type through for the renderer', () => {
    const rf = toRFNode(bare('x', 'image:resize'));
    expect((rf.data as { nodeType?: string }).nodeType).toBe('image:resize');
  });
});
