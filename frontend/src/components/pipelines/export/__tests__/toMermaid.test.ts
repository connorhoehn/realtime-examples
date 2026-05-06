// frontend/src/components/pipelines/export/__tests__/toMermaid.test.ts
//
// Tests for toMermaid: output header, node shapes per type, edge label rules,
// label escaping, deterministic IDs, and empty / no-edge graphs.

import { describe, it, expect } from 'vitest';
import { toMermaid } from '../toMermaid';
import type {
  PipelineDefinition,
  PipelineNode,
  PipelineEdge,
  NodeData,
} from '../../../../types/pipeline';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function def(nodes: PipelineNode[], edges: PipelineEdge[]): PipelineDefinition {
  return {
    id: 'pd-1',
    name: 'Test',
    version: 1,
    status: 'draft',
    nodes,
    edges,
    triggerBindings: [],
    createdBy: 'user-1',
    createdAt: '',
    updatedAt: '',
  };
}

function node(id: string, data: NodeData): PipelineNode {
  return { id, type: data.type, position: { x: 0, y: 0 }, data };
}

function edge(id: string, source: string, target: string, sourceHandle = 'out'): PipelineEdge {
  return { id, source, target, sourceHandle, targetHandle: 'in' };
}

const TRIGGER_DATA: NodeData = { type: 'trigger', triggerType: 'manual' };
const LLM_DATA: NodeData = {
  type: 'llm',
  provider: 'anthropic',
  model: 'claude-sonnet-4-6',
  systemPrompt: 'sys',
  userPromptTemplate: 'user',
  streaming: true,
};
const TRANSFORM_DATA: NodeData = { type: 'transform', transformType: 'jsonpath', expression: '$.x' };
const CONDITION_DATA: NodeData = { type: 'condition', expression: '$.ok === true', label: 'Is OK?' };
const ACTION_DATA: NodeData = { type: 'action', actionType: 'notify', config: {} };
const FORK_DATA: NodeData = { type: 'fork', branchCount: 2 };
const JOIN_DATA: NodeData = { type: 'join', mode: 'all', mergeStrategy: 'deep-merge' };
const APPROVAL_DATA: NodeData = {
  type: 'approval',
  approvers: [{ type: 'user', value: 'alice' }, { type: 'user', value: 'bob' }],
  requiredCount: 1,
};

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

describe('toMermaid — header', () => {
  it('always starts with "flowchart TD"', () => {
    const result = toMermaid(def([], []));
    expect(result.startsWith('flowchart TD')).toBe(true);
  });

  it('returns only the header for an empty graph', () => {
    const result = toMermaid(def([], []));
    expect(result).toBe('flowchart TD');
  });
});

// ---------------------------------------------------------------------------
// Node shapes
// ---------------------------------------------------------------------------

describe('toMermaid — node shapes', () => {
  it('trigger uses rect shape [...]', () => {
    const result = toMermaid(def([node('n1', TRIGGER_DATA)], []));
    expect(result).toMatch(/t1\[".+"\]/);
  });

  it('llm uses round-rect shape (...)', () => {
    const result = toMermaid(def([node('n1', LLM_DATA)], []));
    expect(result).toMatch(/llm1\(".+"\)/);
  });

  it('transform uses rect shape [...]', () => {
    const result = toMermaid(def([node('n1', TRANSFORM_DATA)], []));
    expect(result).toMatch(/x1\[".+"\]/);
  });

  it('condition uses diamond shape {...}', () => {
    const result = toMermaid(def([node('n1', CONDITION_DATA)], []));
    expect(result).toMatch(/c1\{".+"\}/);
  });

  it('action uses rect shape [...]', () => {
    const result = toMermaid(def([node('n1', ACTION_DATA)], []));
    expect(result).toMatch(/a1\[".+"\]/);
  });

  it('fork uses hexagon shape {{...}}', () => {
    const result = toMermaid(def([node('n1', FORK_DATA)], []));
    expect(result).toMatch(/f1\{\{".+"\}\}/);
  });

  it('join uses rect shape [...]', () => {
    const result = toMermaid(def([node('n1', JOIN_DATA)], []));
    expect(result).toMatch(/j1\[".+"\]/);
  });

  it('approval uses trapezoid shape [/.../\\]', () => {
    const result = toMermaid(def([node('n1', APPROVAL_DATA)], []));
    // [/"..."\] — forward slash and backslash
    expect(result).toMatch(/ap1\[\/".+"\\]/);
  });
});

// ---------------------------------------------------------------------------
// Node labels
// ---------------------------------------------------------------------------

describe('toMermaid — node labels', () => {
  it('includes model hint for llm nodes', () => {
    const result = toMermaid(def([node('n1', LLM_DATA)], []));
    expect(result).toContain('claude-sonnet-4-6');
  });

  it('includes condition label when present', () => {
    const result = toMermaid(def([node('n1', CONDITION_DATA)], []));
    expect(result).toContain('Is OK?');
  });

  it('includes approver count hint for approval nodes', () => {
    const result = toMermaid(def([node('n1', APPROVAL_DATA)], []));
    expect(result).toContain('2 approvers');
  });

  it('uses singular "approver" for single approver', () => {
    const data: NodeData = { type: 'approval', approvers: [{ type: 'user', value: 'alice' }], requiredCount: 1 };
    const result = toMermaid(def([node('n1', data)], []));
    expect(result).toContain('1 approver');
    expect(result).not.toContain('1 approvers');
  });

  it('includes branchCount hint for fork nodes', () => {
    const result = toMermaid(def([node('n1', FORK_DATA)], []));
    expect(result).toContain('2 branches');
  });

  it('includes join mode hint', () => {
    const result = toMermaid(def([node('n1', JOIN_DATA)], []));
    expect(result).toContain('all');
  });

  it('includes triggerType hint for trigger nodes', () => {
    const result = toMermaid(def([node('n1', TRIGGER_DATA)], []));
    expect(result).toContain('manual');
  });
});

// ---------------------------------------------------------------------------
// Label escaping
// ---------------------------------------------------------------------------

describe('toMermaid — label escaping', () => {
  it('escapes double quotes in labels', () => {
    const data: NodeData = { type: 'condition', expression: 'x === "foo"', label: 'x === "foo"' };
    const result = toMermaid(def([node('n1', data)], []));
    expect(result).toContain('&quot;');
    expect(result).not.toMatch(/c1\{""[^}]/); // raw " should not appear inside label
  });

  it('escapes # in labels', () => {
    const data: NodeData = { type: 'condition', expression: '$.key', label: 'Check #1' };
    const result = toMermaid(def([node('n1', data)], []));
    expect(result).toContain('&#35;');
  });

  it('converts newlines to <br/> in labels', () => {
    const data: NodeData = { type: 'condition', expression: '$.x', label: 'line1\nline2' };
    const result = toMermaid(def([node('n1', data)], []));
    expect(result).toContain('<br/>');
  });
});

// ---------------------------------------------------------------------------
// Edges
// ---------------------------------------------------------------------------

describe('toMermaid — edges', () => {
  it('emits plain arrow for "out" handle', () => {
    const nodes = [node('n1', TRIGGER_DATA), node('n2', LLM_DATA)];
    const edges = [edge('e1', 'n1', 'n2', 'out')];
    const result = toMermaid(def(nodes, edges));
    expect(result).toContain('t1 --> llm1');
  });

  it('emits labeled arrow for "true" handle', () => {
    const nodes = [node('n1', CONDITION_DATA), node('n2', ACTION_DATA)];
    const edges = [edge('e1', 'n1', 'n2', 'true')];
    const result = toMermaid(def(nodes, edges));
    expect(result).toContain('c1 --"true"--> a1');
  });

  it('emits labeled arrow for "false" handle', () => {
    const nodes = [node('n1', CONDITION_DATA), node('n2', TRANSFORM_DATA)];
    const edges = [edge('e1', 'n1', 'n2', 'false')];
    const result = toMermaid(def(nodes, edges));
    expect(result).toContain('c1 --"false"--> x1');
  });

  it('emits labeled arrow for "branch-0"', () => {
    const nodes = [node('n1', FORK_DATA), node('n2', LLM_DATA)];
    const edges = [edge('e1', 'n1', 'n2', 'branch-0')];
    const result = toMermaid(def(nodes, edges));
    expect(result).toContain('f1 --"branch-0"--> llm1');
  });

  it('emits labeled arrow for "approved" and "rejected" handles', () => {
    const nodes = [node('n1', APPROVAL_DATA), node('n2', ACTION_DATA), node('n3', ACTION_DATA)];
    const edges = [
      edge('e1', 'n1', 'n2', 'approved'),
      edge('e2', 'n1', 'n3', 'rejected'),
    ];
    const result = toMermaid(def(nodes, edges));
    expect(result).toContain('ap1 --"approved"--> a1');
    expect(result).toContain('ap1 --"rejected"--> a2');
  });

  it('emits labeled arrow for "error" handle', () => {
    const nodes = [node('n1', LLM_DATA), node('n2', ACTION_DATA)];
    const edges = [edge('e1', 'n1', 'n2', 'error')];
    const result = toMermaid(def(nodes, edges));
    expect(result).toContain('llm1 --"error"--> a1');
  });

  it('skips edges where source is not in nodes', () => {
    const nodes = [node('n2', LLM_DATA)];
    const edges = [edge('e1', 'ghost', 'n2', 'out')];
    const result = toMermaid(def(nodes, edges));
    expect(result).not.toContain('-->');
  });

  it('skips edges where target is not in nodes', () => {
    const nodes = [node('n1', TRIGGER_DATA)];
    const edges = [edge('e1', 'n1', 'ghost', 'out')];
    const result = toMermaid(def(nodes, edges));
    expect(result).not.toContain('-->');
  });
});

// ---------------------------------------------------------------------------
// Deterministic IDs and ordering
// ---------------------------------------------------------------------------

describe('toMermaid — deterministic IDs', () => {
  it('assigns sequential IDs in node declaration order', () => {
    const nodes = [
      node('a', LLM_DATA),
      node('b', LLM_DATA),
      node('c', LLM_DATA),
    ];
    const result = toMermaid(def(nodes, []));
    expect(result).toContain('llm1');
    expect(result).toContain('llm2');
    expect(result).toContain('llm3');
  });

  it('IDs are type-prefixed: trigger→t, transform→x, condition→c', () => {
    const nodes = [
      node('t', TRIGGER_DATA),
      node('x', TRANSFORM_DATA),
      node('c', CONDITION_DATA),
    ];
    const result = toMermaid(def(nodes, []));
    expect(result).toContain('t1');
    expect(result).toContain('x1');
    expect(result).toContain('c1');
  });

  it('produces identical output on repeated calls', () => {
    const nodes = [node('n1', TRIGGER_DATA), node('n2', LLM_DATA)];
    const edges = [edge('e1', 'n1', 'n2')];
    const d = def(nodes, edges);
    expect(toMermaid(d)).toBe(toMermaid(d));
  });
});
