// A node with no `data` must be reported, not crashed on.
//
// An agent posting steps and wiring has no reason to send an empty config
// object, and the API takes such a definition without complaint — PUT 200,
// publish 200. The editor then has to render it.

import { describe, it, expect } from 'vitest';
import { validatePipeline } from '../validatePipeline';
import type { PipelineDefinition } from '../../../../types/pipeline';

function defWithBareNode(): PipelineDefinition {
  return {
    id: 'p', name: 'p', version: 1,
    nodes: [
      { id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', triggerType: 'manual' } },
      // No `data` at all — exactly what arrives from the API.
      { id: 'l', type: 'llm', position: { x: 300, y: 0 } },
    ],
    edges: [{ id: 'e1', source: 't', sourceHandle: 'out', target: 'l', targetHandle: 'in' }],
  } as unknown as PipelineDefinition;
}

describe('a node with no data payload', () => {
  it('does not throw — validation runs on every render of the editor', () => {
    expect(() => validatePipeline(defWithBareNode())).not.toThrow();
  });

  it('is reported against the node, so the person knows which step is wrong', () => {
    const result = validatePipeline(defWithBareNode());
    const issue = [...result.errors, ...result.warnings].find((i) => i.nodeId === 'l');
    expect(issue).toBeDefined();
  });
});
