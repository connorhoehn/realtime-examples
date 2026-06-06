// frontend/src/components/pipelines/hooks/__tests__/useScatterChildren.test.tsx
//
// Vitest coverage for the scatter virtual-children projection. Pins down:
//   - virtual node minting per (arm × template node)
//   - virtual edge minting (scatter → first template + template-to-template)
//   - position math (radial-ish: arms in horizontal lanes below scatter)
//   - stable memoization across token-rate updates to existing steps
//   - graceful no-op when no scatter exists / no run touches it / run is empty
//   - nested-scatter outer arms render virtuals; inner scatter is left to
//     its own pass (no double-projection)

import React from 'react';
import { describe, test, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Node } from '@xyflow/react';

import { useScatterChildren } from '../useScatterChildren';
import { PipelineRunsContext } from '../../context/PipelineRunsContext';
import type {
  PipelineDefinition,
  PipelineNode,
  PipelineRun,
  PipelineRunsValue,
} from '../../../../types/pipeline';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

function mkNode(
  id: string,
  type: PipelineNode['type'],
  data: Record<string, unknown>,
  position = { x: 0, y: 0 },
): PipelineNode {
  return { id, type, position, data: { type, ...data } as never };
}

function mkDef(
  nodes: PipelineNode[],
  edges: Array<{ id: string; source: string; target: string; sourceHandle?: string; targetHandle?: string }>,
): PipelineDefinition {
  const now = new Date().toISOString();
  return {
    id: 'def-test',
    name: 'test',
    version: 1,
    status: 'draft',
    nodes,
    edges: edges.map((e) => ({
      sourceHandle: 'out',
      targetHandle: 'in',
      ...e,
    })),
    createdBy: 'test',
    createdAt: now,
    updatedAt: now,
  };
}

function mkRun(
  runId: string,
  steps: Record<string, Partial<PipelineRun['steps'][string]>>,
  startedAt = '2026-06-06T12:00:00.000Z',
): PipelineRun {
  return {
    runId,
    pipelineId: 'def-test',
    status: 'running',
    triggeredBy: { triggerType: 'manual', payload: {} },
    ownerNodeId: 'node_test',
    startedAt,
    currentStepIds: [],
    steps: Object.fromEntries(
      Object.entries(steps).map(([k, v]) => [
        k,
        {
          nodeId: k.includes(':') ? k.slice(0, k.indexOf(':')) : k,
          status: 'completed',
          ...v,
        },
      ]),
    ),
    context: {},
    pipelineDefinitionSnapshot: {} as never,
  } as PipelineRun;
}

function provider(runs: Record<string, PipelineRun>) {
  const value: PipelineRunsValue = {
    runs,
    activeRunIds: [],
    triggerRun: async () => '',
    triggerDebugRun: async () => '',
    cancelRun: () => {},
    resolveApproval: () => {},
    resolveBreakpoint: () => {},
    applyContextPatch: async () => null as never,
    revertContextPatch: async () => null as never,
    retryFromStep: async () => '',
    forceFailRun: async () => {},
  } as unknown as PipelineRunsValue;
  return ({ children }: { children: React.ReactNode }) => (
    <PipelineRunsContext.Provider value={value}>
      {children}
    </PipelineRunsContext.Provider>
  );
}

function rfNodes(nodes: Array<{ id: string; x: number; y: number }>): Node[] {
  return nodes.map(({ id, x, y }) => ({
    id,
    type: 'whatever',
    position: { x, y },
    data: {},
  })) as Node[];
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useScatterChildren', () => {
  test('returns empty when no scatter node exists', () => {
    const def = mkDef(
      [mkNode('trigger', 'trigger', { triggerType: 'manual' })],
      [],
    );
    const { result } = renderHook(() => useScatterChildren(def, []), {
      wrapper: provider({}),
    });
    expect(result.current.nodes).toHaveLength(0);
    expect(result.current.edges).toHaveLength(0);
    expect(result.current.virtualNodeIds.size).toBe(0);
  });

  test('returns empty when scatter exists but no run touches its template subgraph', () => {
    const def = mkDef(
      [
        mkNode('scatter', 'scatter' as never, { itemsPath: '$.x' }),
        mkNode('crop', 'image:crop' as never, {}),
      ],
      [{ id: 'e1', source: 'scatter', target: 'crop' }],
    );
    const { result } = renderHook(() => useScatterChildren(def, []), {
      wrapper: provider({}),
    });
    expect(result.current.nodes).toHaveLength(0);
  });

  test('mints one virtual crop per arm when run has crop:1 / crop:2 / crop:3 steps', () => {
    const def = mkDef(
      [
        mkNode('scatter', 'scatter' as never, { itemsPath: '$.x' }, { x: 100, y: 100 }),
        mkNode('crop', 'image:crop' as never, {}),
      ],
      [{ id: 'e1', source: 'scatter', target: 'crop' }],
    );
    const run = mkRun('run-1', {
      scatter: { status: 'completed' },
      'crop:1': { status: 'completed' },
      'crop:2': { status: 'completed' },
      'crop:3': { status: 'running' },
    });
    const { result } = renderHook(() => useScatterChildren(def, rfNodes([{ id: 'scatter', x: 100, y: 100 }])), {
      wrapper: provider({ 'run-1': run }),
    });

    // 3 virtual nodes — one per arm.
    expect(result.current.nodes).toHaveLength(3);
    const ids = result.current.nodes.map((n) => n.id).sort();
    expect(ids).toEqual(['crop:1', 'crop:2', 'crop:3']);

    // Virtual edges: scatter → each virtual.
    expect(result.current.edges).toHaveLength(3);
    const edgeIds = result.current.edges.map((e) => e.id).sort();
    expect(edgeIds).toEqual(['virt:e1:1', 'virt:e1:2', 'virt:e1:3']);

    // virtualNodeIds + virtualEdgeIds expose the ids for the canvas guard.
    expect(result.current.virtualNodeIds.has('crop:1')).toBe(true);
    expect(result.current.virtualEdgeIds.has('virt:e1:1')).toBe(true);
  });

  test('clones the template node type/data so RF renders the right component per arm', () => {
    const def = mkDef(
      [
        mkNode('scatter', 'scatter' as never, { itemsPath: '$.x' }),
        mkNode('crop', 'image:crop' as never, {
          sourceImagePath: '$.scatter.parentImageId',
          materialize: true,
        }),
      ],
      [{ id: 'e1', source: 'scatter', target: 'crop' }],
    );
    const run = mkRun('run-1', { 'crop:1': { status: 'completed' } });
    const { result } = renderHook(() => useScatterChildren(def, []), {
      wrapper: provider({ 'run-1': run }),
    });
    const virt = result.current.nodes[0];
    expect(virt.type).toBe('image:crop');
    expect((virt.data as Record<string, unknown>).sourceImagePath).toBe('$.scatter.parentImageId');
    expect((virt.data as Record<string, unknown>)._virtual).toBe(true);
    // Virtual nodes are non-draggable / non-deletable.
    expect(virt.draggable).toBe(false);
    expect(virt.deletable).toBe(false);
  });

  test('positions arms in horizontal lanes below the scatter source', () => {
    const def = mkDef(
      [
        mkNode('scatter', 'scatter' as never, { itemsPath: '$.x' }, { x: 500, y: 300 }),
        mkNode('crop', 'image:crop' as never, {}),
      ],
      [{ id: 'e1', source: 'scatter', target: 'crop' }],
    );
    const run = mkRun('run-1', {
      'crop:1': { status: 'completed' },
      'crop:2': { status: 'completed' },
      'crop:3': { status: 'completed' },
    });
    const { result } = renderHook(
      () =>
        useScatterChildren(
          def,
          rfNodes([{ id: 'scatter', x: 500, y: 300 }]),
        ),
      { wrapper: provider({ 'run-1': run }) },
    );
    const positions = Object.fromEntries(
      result.current.nodes.map((n) => [n.id, n.position]),
    );
    // All arms share the same x offset (depth 0 from scatter) and are
    // vertically distributed around scatter.y.
    expect(positions['crop:1'].x).toBe(positions['crop:2'].x);
    expect(positions['crop:1'].x).toBeGreaterThan(500);
    expect(positions['crop:1'].y).toBeLessThan(positions['crop:2'].y);
    expect(positions['crop:2'].y).toBeLessThan(positions['crop:3'].y);
    // Lanes are roughly centered on the scatter y.
    expect(Math.abs(positions['crop:2'].y - 300)).toBeLessThan(10);
  });

  test('walks the template subgraph for multi-step chains (crop → adjust → save)', () => {
    const def = mkDef(
      [
        mkNode('scatter', 'scatter' as never, { itemsPath: '$.x' }, { x: 0, y: 0 }),
        mkNode('crop', 'image:crop' as never, {}),
        mkNode('adjust', 'image:adjust-bw' as never, {}),
        mkNode('save', 'image:save' as never, {}),
      ],
      [
        { id: 'e1', source: 'scatter', target: 'crop' },
        { id: 'e2', source: 'crop', target: 'adjust' },
        { id: 'e3', source: 'adjust', target: 'save' },
      ],
    );
    const run = mkRun('run-1', {
      'crop:1': { status: 'completed' },
      'adjust:1': { status: 'completed' },
      'save:1': { status: 'completed' },
      'crop:2': { status: 'completed' },
      'adjust:2': { status: 'running' },
    });
    const { result } = renderHook(() => useScatterChildren(def, []), {
      wrapper: provider({ 'run-1': run }),
    });
    // 2 arms × 3 template nodes = 6 virtual nodes.
    expect(result.current.nodes).toHaveLength(6);
    const ids = result.current.nodes.map((n) => n.id).sort();
    expect(ids).toEqual([
      'adjust:1',
      'adjust:2',
      'crop:1',
      'crop:2',
      'save:1',
      'save:2',
    ]);

    // Virtual edges: scatter→crop×2 + crop→adjust×2 + adjust→save×2 = 6.
    expect(result.current.edges).toHaveLength(6);
    // crop and adjust positions per-arm differ in x (template depth).
    const arm1Crop = result.current.nodes.find((n) => n.id === 'crop:1');
    const arm1Adjust = result.current.nodes.find((n) => n.id === 'adjust:1');
    const arm1Save = result.current.nodes.find((n) => n.id === 'save:1');
    expect(arm1Crop!.position.x).toBeLessThan(arm1Adjust!.position.x);
    expect(arm1Adjust!.position.x).toBeLessThan(arm1Save!.position.x);
  });

  test('does not re-derive virtuals when an existing arm step gets a token update (stable memo)', () => {
    const def = mkDef(
      [
        mkNode('scatter', 'scatter' as never, { itemsPath: '$.x' }),
        mkNode('crop', 'image:crop' as never, {}),
      ],
      [{ id: 'e1', source: 'scatter', target: 'crop' }],
    );

    let runState = mkRun('run-1', { 'crop:1': { status: 'running' } });
    const { result, rerender } = renderHook(
      ({ runs }: { runs: Record<string, PipelineRun> }) =>
        useScatterChildren(def, []),
      {
        wrapper: ({ children }) => provider({ 'run-1': runState })({ children }),
        initialProps: { runs: { 'run-1': runState } as Record<string, PipelineRun> },
      },
    );
    const firstNodesRef = result.current.nodes;

    // Mutate an EXISTING step's output (simulate token streaming) without
    // adding a new arm. The fingerprint must NOT change so the projection
    // returns the same array reference.
    runState = {
      ...runState,
      steps: {
        ...runState.steps,
        'crop:1': { ...runState.steps['crop:1'], output: { partial: 'token-1' } } as never,
      },
    };
    rerender({ runs: { 'run-1': runState } });
    expect(result.current.nodes).toBe(firstNodesRef);
  });

  test('stops walking at nested scatter (does not double-project inner arms)', () => {
    const def = mkDef(
      [
        mkNode('outer', 'scatter' as never, { itemsPath: '$.a' }),
        mkNode('inner', 'scatter' as never, { itemsPath: '$.b' }),
        mkNode('leaf', 'image:crop' as never, {}),
      ],
      [
        { id: 'e1', source: 'outer', target: 'inner' },
        { id: 'e2', source: 'inner', target: 'leaf' },
      ],
    );
    // Inner has its own arm records (inner:1, inner:2) and produces leaf
    // arms with dotted suffixes (leaf:1.1, leaf:1.2, leaf:2.1, leaf:2.2).
    // The OUTER hook pass should only project arms it OWNS — i.e., inner
    // itself (inner:1, inner:2). It must NOT project the leaf, because
    // that's the inner scatter's job.
    const run = mkRun('run-1', {
      outer: { status: 'completed' },
      'inner:1': { status: 'completed' },
      'inner:2': { status: 'completed' },
      'leaf:1.1': { status: 'completed' },
      'leaf:1.2': { status: 'completed' },
    });
    const { result } = renderHook(() => useScatterChildren(def, []), {
      wrapper: provider({ 'run-1': run }),
    });
    // Outer projects: inner virtuals (inner:1, inner:2).
    // Inner projects: leaf virtuals (leaf:1, leaf:2) — its own arm pass.
    const ids = result.current.nodes.map((n) => n.id).sort();
    expect(ids).toContain('inner:1');
    expect(ids).toContain('inner:2');
    // The OUTER pass does NOT mint leaf virtuals — those belong to inner.
    expect(ids).not.toContain('leaf:1.1');
    expect(ids).not.toContain('leaf:1.2');
  });
});
