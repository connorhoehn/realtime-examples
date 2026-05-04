/**
 * Tests for handle validation utilities.
 */

import { describe, test, expect } from 'vitest';
import { validateEdgeHandles, validateAllEdges } from '../validate-handles';
import type { Edge, Node } from 'reactflow';

describe('validateEdgeHandles', () => {
  test('accepts valid edge between trigger and llm', () => {
    const nodes: Node[] = [
      { id: 'trigger-1', type: 'trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'llm-1', type: 'llm', position: { x: 100, y: 0 }, data: {} },
    ];
    const edge: Edge = {
      id: 'e1',
      source: 'trigger-1',
      target: 'llm-1',
      sourceHandle: 'out',
      targetHandle: 'in',
    };

    const error = validateEdgeHandles(edge, nodes);
    expect(error).toBeNull();
  });

  test('rejects invalid source handle on approval node', () => {
    const nodes: Node[] = [
      { id: 'approval-1', type: 'approval', position: { x: 0, y: 0 }, data: {} },
      { id: 'action-1', type: 'action', position: { x: 100, y: 0 }, data: {} },
    ];
    const edge: Edge = {
      id: 'e1',
      source: 'approval-1',
      target: 'action-1',
      sourceHandle: 'out', // ❌ should be 'approved' or 'rejected'
      targetHandle: 'in',
    };

    const error = validateEdgeHandles(edge, nodes);
    expect(error).toContain("source handle 'out' not found on approval node");
    expect(error).toContain('valid: approved, rejected');
  });

  test('accepts valid approved handle on approval node', () => {
    const nodes: Node[] = [
      { id: 'approval-1', type: 'approval', position: { x: 0, y: 0 }, data: {} },
      { id: 'action-1', type: 'action', position: { x: 100, y: 0 }, data: {} },
    ];
    const edge: Edge = {
      id: 'e1',
      source: 'approval-1',
      target: 'action-1',
      sourceHandle: 'approved',
      targetHandle: 'in',
    };

    const error = validateEdgeHandles(edge, nodes);
    expect(error).toBeNull();
  });

  test('validates dynamic fork branch handles', () => {
    const nodes: Node[] = [
      { id: 'fork-1', type: 'fork', position: { x: 0, y: 0 }, data: { branchCount: 3 } },
      { id: 'llm-1', type: 'llm', position: { x: 100, y: 0 }, data: {} },
    ];

    // Valid branch-0
    const edge1: Edge = {
      id: 'e1',
      source: 'fork-1',
      target: 'llm-1',
      sourceHandle: 'branch-0',
      targetHandle: 'in',
    };
    expect(validateEdgeHandles(edge1, nodes)).toBeNull();

    // Valid branch-2 (branchCount=3 means 0,1,2)
    const edge2: Edge = {
      id: 'e2',
      source: 'fork-1',
      target: 'llm-1',
      sourceHandle: 'branch-2',
      targetHandle: 'in',
    };
    expect(validateEdgeHandles(edge2, nodes)).toBeNull();

    // Invalid branch-3 (out of range)
    const edge3: Edge = {
      id: 'e3',
      source: 'fork-1',
      target: 'llm-1',
      sourceHandle: 'branch-3',
      targetHandle: 'in',
    };
    const error = validateEdgeHandles(edge3, nodes);
    expect(error).toContain("source handle 'branch-3' not found on fork node");
    expect(error).toContain('valid: branch-0 to branch-2');
  });

  test('validates dynamic join target handles', () => {
    const nodes: Node[] = [
      { id: 'llm-1', type: 'llm', position: { x: 0, y: 0 }, data: {} },
      { id: 'join-1', type: 'join', position: { x: 100, y: 0 }, data: { inputCount: 2 } },
    ];

    // Valid in-0
    const edge1: Edge = {
      id: 'e1',
      source: 'llm-1',
      target: 'join-1',
      sourceHandle: 'out',
      targetHandle: 'in-0',
    };
    expect(validateEdgeHandles(edge1, nodes)).toBeNull();

    // Invalid in-2 (inputCount=2 means 0,1)
    const edge2: Edge = {
      id: 'e2',
      source: 'llm-1',
      target: 'join-1',
      sourceHandle: 'out',
      targetHandle: 'in-2',
    };
    const error = validateEdgeHandles(edge2, nodes);
    expect(error).toContain("target handle 'in-2' not found on join node");
    expect(error).toContain('valid: in-0 to in-1');
  });

  test('rejects edge when source node not found', () => {
    const nodes: Node[] = [
      { id: 'llm-1', type: 'llm', position: { x: 0, y: 0 }, data: {} },
    ];
    const edge: Edge = {
      id: 'e1',
      source: 'missing-node',
      target: 'llm-1',
    };

    const error = validateEdgeHandles(edge, nodes);
    expect(error).toContain('source node missing-node not found');
  });
});

describe('validateAllEdges', () => {
  test('returns empty array when all edges valid', () => {
    const nodes: Node[] = [
      { id: 'trigger-1', type: 'trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'llm-1', type: 'llm', position: { x: 100, y: 0 }, data: {} },
      { id: 'action-1', type: 'action', position: { x: 200, y: 0 }, data: {} },
    ];
    const edges: Edge[] = [
      { id: 'e1', source: 'trigger-1', target: 'llm-1', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e2', source: 'llm-1', target: 'action-1', sourceHandle: 'out', targetHandle: 'in' },
    ];

    const errors = validateAllEdges(edges, nodes);
    expect(errors).toEqual([]);
  });

  test('returns all errors when multiple edges invalid', () => {
    const nodes: Node[] = [
      { id: 'approval-1', type: 'approval', position: { x: 0, y: 0 }, data: {} },
      { id: 'condition-1', type: 'condition', position: { x: 100, y: 0 }, data: {} },
      { id: 'action-1', type: 'action', position: { x: 200, y: 0 }, data: {} },
    ];
    const edges: Edge[] = [
      { id: 'e1', source: 'approval-1', target: 'action-1', sourceHandle: 'out', targetHandle: 'in' }, // ❌ 'out'
      { id: 'e2', source: 'condition-1', target: 'action-1', sourceHandle: 'out', targetHandle: 'in' }, // ❌ 'out'
    ];

    const errors = validateAllEdges(edges, nodes);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('approval');
    expect(errors[1]).toContain('condition');
  });
});
