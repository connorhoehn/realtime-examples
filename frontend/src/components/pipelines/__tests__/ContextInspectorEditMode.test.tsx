// frontend/src/components/pipelines/__tests__/ContextInspectorEditMode.test.tsx
//
// Tests for the hub#2226 edit-and-continue affordances on ContextInspector.
//   - editable + paused state shows the Edit toggle
//   - clicking Edit, then a per-key field, updates the dirty buffer
//   - "+ Add field" inserts a new key into the buffer
//   - Discard wipes the buffer
//   - When the run is not paused at activeStepId, no Edit toggle is shown
//
// Notifications travel through `onEditBufferChange(stepId, buffer | null)`.

import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import ContextInspector from '../ContextInspector';
import type { PipelineRun } from '../../../types/pipeline';

// Stub the event-stream subscription.
vi.mock('../context/EventStreamContext', () => ({
  useEventStream: vi.fn(),
  EventStreamProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function makePausedRun(stepId = 'nodeA'): PipelineRun {
  return {
    id: 'run-1',
    pipelineId: 'pipe-1',
    pipelineVersion: 1,
    status: 'paused_at_breakpoint',
    triggeredBy: { triggerType: 'manual', userId: 'user-1', payload: { foo: 'bar', count: 3, flag: true } },
    ownerNodeId: 'node-1',
    startedAt: '2026-01-01T00:00:00Z',
    currentStepIds: [stepId],
    steps: {
      [stepId]: {
        nodeId: stepId,
        status: 'running',
        startedAt: '2026-01-01T00:00:00Z',
      },
    },
    context: {},
  } as unknown as PipelineRun;
}

function makeRunningRun(stepId = 'nodeA'): PipelineRun {
  return {
    ...makePausedRun(stepId),
    status: 'running',
  } as PipelineRun;
}

describe('ContextInspector — edit mode (hub#2226)', () => {
  test('Edit toggle does not render when editable=false', () => {
    const run = makePausedRun();
    render(<ContextInspector run={run} activeStepId="nodeA" />);
    expect(screen.queryByTestId('context-inspector-edit-toggle')).not.toBeInTheDocument();
  });

  test('Edit toggle does not render when run is not paused at the active step', () => {
    const run = makeRunningRun();
    render(<ContextInspector run={run} activeStepId="nodeA" editable />);
    expect(screen.queryByTestId('context-inspector-edit-toggle')).not.toBeInTheDocument();
  });

  test('Edit toggle renders when editable && paused at active step', () => {
    const run = makePausedRun();
    render(<ContextInspector run={run} activeStepId="nodeA" editable />);
    expect(screen.getByTestId('context-inspector-edit-toggle')).toBeInTheDocument();
  });

  test('clicking Edit reveals the edit table with one row per top-level key', () => {
    const run = makePausedRun();
    render(<ContextInspector run={run} activeStepId="nodeA" editable />);
    fireEvent.click(screen.getByTestId('context-inspector-edit-toggle'));
    expect(screen.getByTestId('context-edit-table')).toBeInTheDocument();
    expect(screen.getByTestId('context-edit-row-foo')).toBeInTheDocument();
    expect(screen.getByTestId('context-edit-row-count')).toBeInTheDocument();
    expect(screen.getByTestId('context-edit-row-flag')).toBeInTheDocument();
  });

  test('editing a string key publishes the dirty buffer through onEditBufferChange', () => {
    const onChange = vi.fn();
    const run = makePausedRun();
    render(
      <ContextInspector
        run={run}
        activeStepId="nodeA"
        editable
        onEditBufferChange={onChange}
      />,
    );
    fireEvent.click(screen.getByTestId('context-inspector-edit-toggle'));
    const input = screen.getByTestId('context-edit-input-foo') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'baz' } });

    // Most recent call should carry the new value.
    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1];
    expect(lastCall[0]).toBe('nodeA');
    expect(lastCall[1]).toEqual({ foo: 'baz' });
  });

  test('"+ Add field" inserts a new key into the buffer', () => {
    const onChange = vi.fn();
    const run = makePausedRun();
    render(
      <ContextInspector
        run={run}
        activeStepId="nodeA"
        editable
        onEditBufferChange={onChange}
      />,
    );
    fireEvent.click(screen.getByTestId('context-inspector-edit-toggle'));

    const keyInput = screen.getByTestId('context-edit-new-key') as HTMLInputElement;
    const valInput = screen.getByTestId('context-edit-new-value') as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: 'newField' } });
    fireEvent.change(valInput, { target: { value: 'hello' } });
    fireEvent.click(screen.getByTestId('context-edit-add-btn'));

    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1];
    expect(lastCall[0]).toBe('nodeA');
    expect(lastCall[1]).toEqual({ newField: 'hello' });
  });

  test('Discard clears the dirty buffer and emits null', () => {
    const onChange = vi.fn();
    const run = makePausedRun();
    render(
      <ContextInspector
        run={run}
        activeStepId="nodeA"
        editable
        onEditBufferChange={onChange}
      />,
    );
    fireEvent.click(screen.getByTestId('context-inspector-edit-toggle'));
    fireEvent.change(screen.getByTestId('context-edit-input-foo'), {
      target: { value: 'changed' },
    });
    expect(screen.getByTestId('context-inspector-discard')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('context-inspector-discard'));

    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1];
    expect(lastCall[0]).toBe('nodeA');
    expect(lastCall[1]).toBeNull();
  });

  test('"+ Add field" parses JSON for the value when valid', () => {
    const onChange = vi.fn();
    const run = makePausedRun();
    render(
      <ContextInspector
        run={run}
        activeStepId="nodeA"
        editable
        onEditBufferChange={onChange}
      />,
    );
    fireEvent.click(screen.getByTestId('context-inspector-edit-toggle'));

    fireEvent.change(screen.getByTestId('context-edit-new-key'), {
      target: { value: 'meta' },
    });
    fireEvent.change(screen.getByTestId('context-edit-new-value'), {
      target: { value: '{"a":1}' },
    });
    fireEvent.click(screen.getByTestId('context-edit-add-btn'));

    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1];
    expect(lastCall[1]).toEqual({ meta: { a: 1 } });
  });
});
