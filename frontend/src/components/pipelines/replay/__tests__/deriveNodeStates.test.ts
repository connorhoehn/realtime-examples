// frontend/src/components/pipelines/replay/__tests__/deriveNodeStates.test.ts
//
// Tests for deriveNodeStatesAtCursor (pure function): step lifecycle state
// transitions, cursor bounds, edge state derivation, and fork/join multi-run.

import { describe, it, expect } from 'vitest';
import { deriveNodeStatesAtCursor } from '../useReplayNodeStates';
import type { PipelineWireEvent } from '../../../../types/pipeline';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function evt(eventType: string, stepId: string): PipelineWireEvent {
  return {
    eventType: eventType as PipelineWireEvent['eventType'],
    payload: { stepId } as unknown as PipelineWireEvent['payload'],
    seq: 0,
    sourceNodeId: 'n1',
    emittedAt: new Date().toISOString(),
    runId: 'r1',
  };
}

const EDGE = (id: string, source: string, target: string) => ({ id, source, target });

// ---------------------------------------------------------------------------
// Empty / no events
// ---------------------------------------------------------------------------

describe('deriveNodeStatesAtCursor — empty events', () => {
  it('returns empty node and edge states for empty events', () => {
    const result = deriveNodeStatesAtCursor([], 0);
    expect(result.nodeStates).toEqual({});
    expect(result.edgeStates).toEqual({});
    expect(result.activeStepId).toBeNull();
  });

  it('returns empty state when cursor is 0', () => {
    const events = [evt('pipeline.step.started', 'step-1')];
    const result = deriveNodeStatesAtCursor(events, 0);
    expect(result.nodeStates).toEqual({});
    expect(result.activeStepId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Step lifecycle
// ---------------------------------------------------------------------------

describe('deriveNodeStatesAtCursor — step lifecycle', () => {
  it('marks node as running after step.started', () => {
    const events = [evt('pipeline.step.started', 'step-1')];
    const result = deriveNodeStatesAtCursor(events, 1);
    expect(result.nodeStates['step-1']).toBe('running');
    expect(result.activeStepId).toBe('step-1');
  });

  it('marks node as completed after step.completed', () => {
    const events = [
      evt('pipeline.step.started', 'step-1'),
      evt('pipeline.step.completed', 'step-1'),
    ];
    const result = deriveNodeStatesAtCursor(events, 2);
    expect(result.nodeStates['step-1']).toBe('completed');
    expect(result.activeStepId).toBeNull();
  });

  it('marks node as failed after step.failed', () => {
    const events = [
      evt('pipeline.step.started', 'step-1'),
      evt('pipeline.step.failed', 'step-1'),
    ];
    const result = deriveNodeStatesAtCursor(events, 2);
    expect(result.nodeStates['step-1']).toBe('failed');
    expect(result.activeStepId).toBeNull();
  });

  it('marks node as skipped after step.skipped', () => {
    const events = [
      evt('pipeline.step.started', 'step-1'),
      evt('pipeline.step.skipped', 'step-1'),
    ];
    const result = deriveNodeStatesAtCursor(events, 2);
    expect(result.nodeStates['step-1']).toBe('skipped');
    expect(result.activeStepId).toBeNull();
  });

  it('maps step.cancelled to skipped state', () => {
    const events = [
      evt('pipeline.step.started', 'step-1'),
      evt('pipeline.step.cancelled', 'step-1'),
    ];
    const result = deriveNodeStatesAtCursor(events, 2);
    expect(result.nodeStates['step-1']).toBe('skipped');
  });
});

// ---------------------------------------------------------------------------
// Cursor bounds
// ---------------------------------------------------------------------------

describe('deriveNodeStatesAtCursor — cursor bounds', () => {
  it('applies only events up to (not including) cursor', () => {
    const events = [
      evt('pipeline.step.started', 'step-1'),
      evt('pipeline.step.completed', 'step-1'),
    ];
    // cursor=1 sees only step.started
    const result = deriveNodeStatesAtCursor(events, 1);
    expect(result.nodeStates['step-1']).toBe('running');
  });

  it('clamps cursor beyond events.length', () => {
    const events = [
      evt('pipeline.step.started', 'step-1'),
      evt('pipeline.step.completed', 'step-1'),
    ];
    // cursor=99 is clamped to events.length
    const result = deriveNodeStatesAtCursor(events, 99);
    expect(result.nodeStates['step-1']).toBe('completed');
  });
});

// ---------------------------------------------------------------------------
// Multi-step (sequential)
// ---------------------------------------------------------------------------

describe('deriveNodeStatesAtCursor — sequential steps', () => {
  it('tracks multiple steps independently', () => {
    const events = [
      evt('pipeline.step.started', 'step-A'),
      evt('pipeline.step.completed', 'step-A'),
      evt('pipeline.step.started', 'step-B'),
    ];
    const result = deriveNodeStatesAtCursor(events, 3);
    expect(result.nodeStates['step-A']).toBe('completed');
    expect(result.nodeStates['step-B']).toBe('running');
    expect(result.activeStepId).toBe('step-B');
  });
});

// ---------------------------------------------------------------------------
// Fork/join — multiple running
// ---------------------------------------------------------------------------

describe('deriveNodeStatesAtCursor — fork parallel steps', () => {
  it('activeStepId is the last started node when multiple are running', () => {
    const events = [
      evt('pipeline.step.started', 'branch-A'),
      evt('pipeline.step.started', 'branch-B'),
    ];
    const result = deriveNodeStatesAtCursor(events, 2);
    expect(result.nodeStates['branch-A']).toBe('running');
    expect(result.nodeStates['branch-B']).toBe('running');
    // Last running node wins
    expect(result.activeStepId).toBe('branch-B');
  });
});

// ---------------------------------------------------------------------------
// Edge states
// ---------------------------------------------------------------------------

describe('deriveNodeStatesAtCursor — edge states', () => {
  const edges = [
    EDGE('e-AB', 'step-A', 'step-B'),
    EDGE('e-BC', 'step-B', 'step-C'),
  ];

  it('edge is "active" when target is running', () => {
    const events = [
      evt('pipeline.step.started', 'step-A'),
      evt('pipeline.step.completed', 'step-A'),
      evt('pipeline.step.started', 'step-B'),
    ];
    const result = deriveNodeStatesAtCursor(events, 3, edges);
    expect(result.edgeStates['e-AB']).toBe('active');
  });

  it('edge is "traversed-success" when target is completed', () => {
    const events = [
      evt('pipeline.step.started', 'step-A'),
      evt('pipeline.step.completed', 'step-A'),
      evt('pipeline.step.started', 'step-B'),
      evt('pipeline.step.completed', 'step-B'),
    ];
    const result = deriveNodeStatesAtCursor(events, 4, edges);
    expect(result.edgeStates['e-AB']).toBe('traversed-success');
  });

  it('edge is "traversed-success" when target is skipped', () => {
    const events = [
      evt('pipeline.step.started', 'step-A'),
      evt('pipeline.step.completed', 'step-A'),
      evt('pipeline.step.started', 'step-B'),
      evt('pipeline.step.skipped', 'step-B'),
    ];
    const result = deriveNodeStatesAtCursor(events, 4, edges);
    expect(result.edgeStates['e-AB']).toBe('traversed-success');
  });

  it('edge is "traversed-failure" when target is failed', () => {
    const events = [
      evt('pipeline.step.started', 'step-A'),
      evt('pipeline.step.completed', 'step-A'),
      evt('pipeline.step.started', 'step-B'),
      evt('pipeline.step.failed', 'step-B'),
    ];
    const result = deriveNodeStatesAtCursor(events, 4, edges);
    expect(result.edgeStates['e-AB']).toBe('traversed-failure');
  });

  it('edge is "default" when no node states are set', () => {
    const result = deriveNodeStatesAtCursor([], 0, edges);
    expect(result.edgeStates['e-AB']).toBe('default');
  });

  it('returns empty edgeStates when no edges provided', () => {
    const events = [evt('pipeline.step.started', 'step-A')];
    const result = deriveNodeStatesAtCursor(events, 1);
    expect(result.edgeStates).toEqual({});
  });
});
