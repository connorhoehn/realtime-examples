// `isScatterSource` runs inside a useMemo during the editor's render, so a
// throw here landed in the error boundary and the editor rendered as nothing —
// no canvas, no message, just the app shell — for one node missing one field.

import { describe, it, expect } from 'vitest';
import { isScatterSource } from '../useScatterChildren';
import type { PipelineNode } from '../../../../types/pipeline';

const at = { x: 0, y: 0 };

describe('isScatterSource', () => {
  it('does not throw on a node with no data payload', () => {
    const bare = { id: 'l', type: 'llm', position: at } as unknown as PipelineNode;
    expect(() => isScatterSource(bare)).not.toThrow();
    expect(isScatterSource(bare)).toBe(false);
  });

  it('still recognises a scatter node', () => {
    const node = { id: 's', type: 'scatter', position: at, data: { type: 'scatter' } } as unknown as PipelineNode;
    expect(isScatterSource(node)).toBe(true);
  });

  it('still says no for an ordinary step', () => {
    const node = { id: 'a', type: 'action', position: at, data: { type: 'action' } } as unknown as PipelineNode;
    expect(isScatterSource(node)).toBe(false);
  });
});
