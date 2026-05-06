// frontend/src/components/pipelines/__tests__/attemptHistoryUI.test.tsx
//
// Hub#1287 — attempt history surfaces in the UI.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import type { PipelineRun, StepAttempt, StepExecution } from '../../../types/pipeline';
import { countTotalRetries } from '../PipelineRunsPage';
import StepTimeline from '../StepTimeline';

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

describe('StepTimeline retry badge (hub#1287)', () => {
  it('does not render the retry badge for a single-attempt step', () => {
    const run = buildRun({ a: step('a', [attempt(1)]) });
    const { queryByTestId } = render(<StepTimeline run={run} />);
    expect(queryByTestId('step-retry-badge-a')).toBeNull();
  });

  it('renders ×N badge with attempt count for a multi-attempt step', () => {
    const run = buildRun({
      a: step('a', [attempt(1, 'boom'), attempt(2, 'boom'), attempt(3)]),
    });
    const { getByTestId } = render(<StepTimeline run={run} />);
    const badge = getByTestId('step-retry-badge-a');
    expect(badge.textContent).toBe('×3');
    expect(badge.getAttribute('title')).toContain('3 attempts');
    expect(badge.getAttribute('title')).toContain('2 failed');
  });
});
