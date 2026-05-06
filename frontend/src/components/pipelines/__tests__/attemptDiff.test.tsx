// Tests for the "Attempts" tab in ContextInspector (hub#1290).
// Covers: tab visibility gating, pair navigation, column rendering.

import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import ContextInspector from '../ContextInspector';
import type { PipelineRun } from '../../../types/pipeline';

// ContextInspector subscribes to the event stream; stub it out.
vi.mock('../context/EventStreamContext', () => ({
  useEventStream: vi.fn(),
  EventStreamProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function makeRun(attempts: Partial<Parameters<typeof makeAttempt>[0]>[]): PipelineRun {
  const stepAttempts = attempts.map((a, i) => makeAttempt({ attemptNumber: i + 1, ...a }));
  return {
    id: 'run-1',
    pipelineId: 'pipe-1',
    status: 'failed',
    startedAt: '2026-01-01T00:00:00Z',
    triggeredBy: { triggerType: 'manual', userId: 'user-1', payload: {} },
    steps: {
      nodeA: {
        nodeId: 'nodeA',
        status: stepAttempts[stepAttempts.length - 1].error ? 'failed' : 'completed',
        attempts: stepAttempts,
        input: { x: 1 },
        output: stepAttempts[stepAttempts.length - 1].output,
        error: stepAttempts[stepAttempts.length - 1].error,
      },
    },
  } as unknown as PipelineRun;
}

function makeAttempt({
  attemptNumber = 1,
  error,
  output,
  durationMs,
}: {
  attemptNumber?: number;
  error?: string;
  output?: unknown;
  durationMs?: number;
} = {}) {
  return {
    attemptNumber,
    startedAt: '2026-01-01T00:00:00Z',
    completedAt: '2026-01-01T00:00:01Z',
    durationMs: durationMs ?? 100,
    error,
    output,
    idempotencyKey: `run-1:nodeA:${attemptNumber}`,
  };
}

describe('ContextInspector — Attempts tab (hub#1290)', () => {
  test('Attempts tab is hidden when step has only 1 attempt', () => {
    const run = makeRun([{ output: 'ok' }]);
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    expect(screen.queryByTestId('attempts-tab')).not.toBeInTheDocument();
  });

  test('Attempts tab appears when step has >= 2 attempts', () => {
    const run = makeRun([{ error: 'timeout' }, { output: 'ok' }]);
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    expect(screen.getByTestId('attempts-tab')).toBeInTheDocument();
    expect(screen.getByTestId('attempts-tab').textContent).toMatch(/Attempts \(2\)/);
  });

  test('clicking Attempts tab shows pair selector and two columns', () => {
    const run = makeRun([{ error: 'timeout' }, { output: 'ok' }]);
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    fireEvent.click(screen.getByTestId('attempts-tab'));
    expect(screen.getByTestId('attempts-label').textContent).toBe('Attempt 1 vs 2 of 2');
    // Both columns rendered
    expect(screen.getByText('Attempt 1')).toBeInTheDocument();
    expect(screen.getByText('Attempt 2')).toBeInTheDocument();
  });

  test('failed attempt shows FAIL status; successful shows OK', () => {
    const run = makeRun([{ error: 'timeout' }, { output: 'done' }]);
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    fireEvent.click(screen.getByTestId('attempts-tab'));
    const fails = screen.getAllByText('FAIL');
    const oks = screen.getAllByText('OK');
    expect(fails.length).toBeGreaterThanOrEqual(1);
    expect(oks.length).toBeGreaterThanOrEqual(1);
  });

  test('error text rendered in failed attempt column', () => {
    const run = makeRun([{ error: 'connection refused' }, { output: 'ok' }]);
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    fireEvent.click(screen.getByTestId('attempts-tab'));
    expect(screen.getByText('connection refused')).toBeInTheDocument();
  });

  test('prev button disabled on first pair, enabled on subsequent', () => {
    const run = makeRun([{ error: 'e1' }, { error: 'e2' }, { output: 'ok' }]);
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    fireEvent.click(screen.getByTestId('attempts-tab'));
    expect(screen.getByTestId('attempts-prev')).toBeDisabled();
    fireEvent.click(screen.getByTestId('attempts-next'));
    expect(screen.getByTestId('attempts-prev')).not.toBeDisabled();
  });

  test('next button disabled on last pair', () => {
    const run = makeRun([{ error: 'e1' }, { output: 'ok' }]);
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    fireEvent.click(screen.getByTestId('attempts-tab'));
    expect(screen.getByTestId('attempts-next')).toBeDisabled();
  });

  test('next navigates to next pair', () => {
    const run = makeRun([{ error: 'e1' }, { error: 'e2' }, { output: 'ok' }]);
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    fireEvent.click(screen.getByTestId('attempts-tab'));
    expect(screen.getByTestId('attempts-label').textContent).toBe('Attempt 1 vs 2 of 3');
    fireEvent.click(screen.getByTestId('attempts-next'));
    expect(screen.getByTestId('attempts-label').textContent).toBe('Attempt 2 vs 3 of 3');
    // Prev is now enabled
    expect(screen.getByTestId('attempts-prev')).not.toBeDisabled();
  });

  test('compareIdx resets to 0 when active step changes', () => {
    const run = makeRun([{ error: 'e1' }, { error: 'e2' }, { output: 'ok' }]);
    const { rerender } = render(<ContextInspector run={run} activeStepId="nodeA" />);
    fireEvent.click(screen.getByTestId('attempts-tab'));
    fireEvent.click(screen.getByTestId('attempts-next'));
    expect(screen.getByTestId('attempts-label').textContent).toBe('Attempt 2 vs 3 of 3');
    // Simulate switching to a different step (no attempts — tab hidden)
    rerender(<ContextInspector run={run} activeStepId="nodeA" />);
    // Re-select original step; compareIdx should reset to 0
    rerender(<ContextInspector run={run} activeStepId={null} />);
    rerender(<ContextInspector run={run} activeStepId="nodeA" />);
    expect(screen.getByTestId('attempts-label').textContent).toBe('Attempt 1 vs 2 of 3');
  });
});
