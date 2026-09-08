// frontend/src/components/pipelines/__tests__/attemptHistoryUI.test.tsx
//
// Hub#1287 — attempt history surfaces in the UI.
//
// This file used to also cover `StepTimeline`'s `×N` retry badge. That
// component was deleted (it was never mounted), and the badge was the LESSER
// of the two retry surfaces: ui-components' `StepAttempts` — rendered by
// StepThread inside the Steps tab, which IS on screen — shows the whole
// history the count was hiding. What survives here is the run-list rollup,
// which is a different thing and still live.

import { describe, it, expect } from 'vitest';
import type { PipelineRun, StepAttempt, StepExecution } from '../../../types/pipeline';
import { countTotalRetries } from '../PipelineRunsPage';

function attempt(n: number, error?: string): StepAttempt {
  return {
    attemptNumber: n,
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    error,
    idempotencyKey: `r:n:${n}`,
  };
}

function step(nodeId: string, attempts: StepAttempt[]): StepExecution {
  return {
    nodeId,
    status: 'completed',
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    attempts,
  };
}

function buildRun(steps: Record<string, StepExecution>): PipelineRun {
  return {
    id: 'r1',
    pipelineId: 'p1',
    pipelineVersion: 1,
    status: 'completed',
    triggeredBy: { triggerType: 'manual', payload: {} },
    ownerNodeId: 'node-1',
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    currentStepIds: [],
    steps,
    context: {},
  };
}

describe('countTotalRetries', () => {
  it('returns 0 when every step has a single attempt', () => {
    const run = buildRun({
      a: step('a', [attempt(1)]),
      b: step('b', [attempt(1)]),
    });
    expect(countTotalRetries(run)).toBe(0);
  });

  it('returns 0 for legacy runs without attempts[]', () => {
    const run = buildRun({
      a: { ...step('a', []), attempts: undefined } as StepExecution,
    });
    expect(countTotalRetries(run)).toBe(0);
  });

  it('sums (attempts.length - 1) across all steps', () => {
    const run = buildRun({
      a: step('a', [attempt(1, 'boom'), attempt(2, 'boom'), attempt(3)]),
      b: step('b', [attempt(1)]),
      c: step('c', [attempt(1, 'boom'), attempt(2)]),
    });
    // a: 2 retries, b: 0, c: 1 → 3
    expect(countTotalRetries(run)).toBe(3);
  });
});
