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

describe('RunsTable force-fail error banner', () => {
  let confirmSpy: ReturnType<typeof vi.spyOn>;
  let alertSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    forceFailMock.mockReset();
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
  });

  afterEach(() => {
    confirmSpy.mockRestore();
    alertSpy.mockRestore();
  });

  test('successful force-fail does NOT render the error banner', async () => {
    forceFailMock.mockResolvedValueOnce({ runId: 'run-stuck-1', status: 'interrupted' });
    const run = makeStuckRun();

    renderTable(run);

    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));

    await waitFor(() => expect(forceFailMock).toHaveBeenCalledTimes(1));
    expect(forceFailMock).toHaveBeenCalledWith('pipe-1', 'run-stuck-1');
    expect(screen.queryByTestId('force-fail-error')).not.toBeInTheDocument();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  test('failed force-fail renders the inline banner with the error message and does NOT call window.alert', async () => {
    forceFailMock.mockRejectedValueOnce(new Error('upstream 503 — node-2 unreachable'));
    const run = makeStuckRun();

    renderTable(run);

    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));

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

    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));
    await screen.findByTestId('force-fail-error');

    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));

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

    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));
    await screen.findByTestId('force-fail-error');

    fireEvent.click(screen.getByTestId('force-fail-error-dismiss'));
    expect(screen.queryByTestId('force-fail-error')).not.toBeInTheDocument();
  });

  test('cancelling the confirm dialog does not trigger force-fail and leaves any prior banner intact', async () => {
    forceFailMock.mockRejectedValueOnce(new Error('first failure'));
    const run = makeStuckRun();

    renderTable(run);

    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));
    await screen.findByTestId('force-fail-error');

    confirmSpy.mockReturnValueOnce(false);
    fireEvent.click(screen.getByTestId(`force-fail-${run.id}`));

    expect(forceFailMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('force-fail-error')).toBeInTheDocument();
  });
});
