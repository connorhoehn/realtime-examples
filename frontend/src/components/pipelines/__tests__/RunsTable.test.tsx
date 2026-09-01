import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { PipelineRun } from '../../../types/pipeline';

const forceFailMock = vi.fn();
vi.mock('../../../api/pipelineRetry', () => ({
  forceFail: (...args: unknown[]) => forceFailMock(...args),
}));

import RunsTable from '../RunsTable';

function makeStuckRun(id = 'run-stuck-1'): PipelineRun {
  return {
    id,
    pipelineId: 'pipe-1',
    pipelineVersion: 1,
    status: 'running',
    triggeredBy: { triggerType: 'manual', payload: {} },
    ownerNodeId: 'node-1',
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    currentStepIds: ['step-a'],
    steps: {},
    context: {},
    stuckAt: new Date(Date.now() - 30_000).toISOString(),
  };
}

const noop = () => {};

function renderTable(run: PipelineRun) {
  return render(
    <RunsTable
      filtered={[run]}
      selected={new Set()}
      onSelectionChange={noop}
      comparePair={[]}
      onToggleComparePair={noop}
      costByRunId={{}}
      pipelineId="pipe-1"
      onNavigate={noop}
      onOpenRetryModal={noop}
    />,
  );
}

/** Click Force-fail and confirm in the modal — the path a user now takes. */
function forceFailThroughDialog(run: PipelineRun) {
  fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));
  fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
}

describe('RunsTable force-fail confirm dialog', () => {
  let confirmSpy: ReturnType<typeof vi.spyOn>;
  let alertSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    forceFailMock.mockReset();
    // Spied, not stubbed to a value: the point is that neither is reached.
    confirmSpy = vi.spyOn(window, 'confirm');
    alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
  });

  afterEach(() => {
    confirmSpy.mockRestore();
    alertSpy.mockRestore();
  });

  test('names the run and states the consequence, without a native confirm', () => {
    const run = makeStuckRun();
    renderTable(run);

    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByText(`Force-fail stuck run ${run.id.slice(0, 8)}?`)).toBeInTheDocument();
    expect(screen.getByText(/retry from the step it is stuck on/i)).toBeInTheDocument();
    expect(screen.getByTestId('confirm-dialog-confirm')).toHaveTextContent('Force-fail run');
    // Cancel is the safe default: the confirm must not be the focused element.
    expect(document.activeElement).not.toBe(screen.getByTestId('confirm-dialog-confirm'));
  });

  test('confirming calls forceFail with the run identity and renders no error banner', async () => {
    forceFailMock.mockResolvedValueOnce({ runId: 'run-stuck-1', status: 'interrupted' });
    const run = makeStuckRun();

    renderTable(run);
    forceFailThroughDialog(run);

    await waitFor(() => expect(forceFailMock).toHaveBeenCalledTimes(1));
    expect(forceFailMock).toHaveBeenCalledWith('pipe-1', 'run-stuck-1');
    expect(screen.queryByTestId('force-fail-error')).not.toBeInTheDocument();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  test('cancelling the dialog calls nothing and closes it', () => {
    const run = makeStuckRun();

    renderTable(run);
    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));

    expect(forceFailMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('confirm-dialog-confirm')).not.toBeInTheDocument();
  });

  test('failed force-fail renders the inline banner and does NOT call window.alert', async () => {
    forceFailMock.mockRejectedValueOnce(new Error('upstream 503 — node-2 unreachable'));
    const run = makeStuckRun();

    renderTable(run);
    forceFailThroughDialog(run);

    const banner = await screen.findByTestId('force-fail-error');
    expect(banner).toHaveTextContent('Force-fail failed');
    expect(banner).toHaveTextContent('run-stuc');
    expect(banner).toHaveTextContent('upstream 503 — node-2 unreachable');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  test('starting a new force-fail attempt clears the prior error banner', async () => {
    forceFailMock
      .mockRejectedValueOnce(new Error('first failure'))
      .mockResolvedValueOnce({ runId: 'run-stuck-1', status: 'interrupted' });
    const run = makeStuckRun();

    renderTable(run);
    forceFailThroughDialog(run);
    await screen.findByTestId('force-fail-error');

    forceFailThroughDialog(run);

    await waitFor(() => expect(forceFailMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId('force-fail-error')).not.toBeInTheDocument(),
    );
    expect(alertSpy).not.toHaveBeenCalled();
  });

  test('Dismiss button clears the banner', async () => {
    forceFailMock.mockRejectedValueOnce(new Error('boom'));
    const run = makeStuckRun();

    renderTable(run);
    forceFailThroughDialog(run);
    await screen.findByTestId('force-fail-error');

    fireEvent.click(screen.getByTestId('force-fail-error-dismiss'));
    expect(screen.queryByTestId('force-fail-error')).not.toBeInTheDocument();
  });

  test('cancelling leaves any prior banner intact', async () => {
    forceFailMock.mockRejectedValueOnce(new Error('first failure'));
    const run = makeStuckRun();

    renderTable(run);
    forceFailThroughDialog(run);
    await screen.findByTestId('force-fail-error');

    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));

    expect(forceFailMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('force-fail-error')).toBeInTheDocument();
  });
});
