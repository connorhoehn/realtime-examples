// frontend/src/components/pipelines/__tests__/DLQInspector.test.tsx
//
// The inspector renders the MAPPED DLQ shape: a failed-run entry shows its
// event type, pipeline and failing step; the detail row exposes the error,
// the failed-run link and the trigger payload; Redrive POSTs the envelope
// ids and, once the original run records `redrivenBy`, names the new run.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { DLQEntry } from '../../../api/pipelineDLQ';

const listMock = vi.fn();
const redriveMock = vi.fn();
const purgeMock = vi.fn();
const redrivenByMock = vi.fn();
const awaitRedrivenByMock = vi.fn();

vi.mock('../../../api/pipelineDLQ', async () => {
  const actual = await vi.importActual<typeof import('../../../api/pipelineDLQ')>('../../../api/pipelineDLQ');
  return {
    ...actual,
    listDLQEntries: (...args: unknown[]) => listMock(...args),
    redriveDLQEntries: (...args: unknown[]) => redriveMock(...args),
    purgeDLQEntries: (...args: unknown[]) => purgeMock(...args),
    getRunRedrivenBy: (...args: unknown[]) => redrivenByMock(...args),
    awaitRedrivenBy: (...args: unknown[]) => awaitRedrivenByMock(...args),
  };
});

import DLQInspector from '../DLQInspector';
import { ToastProvider } from '@connorhoehn/ui-components/shared';

const FAILED_RUN_ID = '4b1c2d3e-0000-4000-8000-000000000001';
const DLQ_ID = `run-failed:${FAILED_RUN_ID}`;

const ENTRY: DLQEntry = {
  id: DLQ_ID,
  eventType: 'pipeline:run:retrigger',
  payload: {
    pipelineId: 'call-transcription',
    failedRunId: FAILED_RUN_ID,
    triggerPayload: { recordingId: 'retry-demo-1' },
    error: { nodeId: 'transcribe', message: 'no composed file to transcribe yet' },
  },
  lastError: 'PipelineRunFailed: [transcribe] no composed file to transcribe yet',
  failedAt: new Date(Date.now() - 90_000).toISOString(),
  attempts: 3,
  errorKind: 'PipelineRunFailed',
};

function renderInspector() {
  return render(
    <MemoryRouter initialEntries={['/pipelines/dlq']}>
      <ToastProvider>
        <DLQInspector />
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('DLQInspector', () => {
  beforeEach(() => {
    listMock.mockResolvedValue({ items: [ENTRY] });
    redriveMock.mockResolvedValue({ redriven: 1, failed: [] });
    purgeMock.mockResolvedValue({ purged: 1 });
    redrivenByMock.mockResolvedValue([]);
    awaitRedrivenByMock.mockResolvedValue('new-run-77');
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders the event type, pipeline, failing step and a real age for a failed-run entry', async () => {
    renderInspector();
    const row = await screen.findByTestId(`dlq-row-${DLQ_ID}`);
    expect(row).toHaveTextContent('pipeline:run:retrigger');
    expect(screen.getByTestId('dlq-pipeline-id')).toHaveTextContent('call-transcription');
    expect(screen.getByTestId('dlq-failing-step')).toHaveTextContent('transcribe');
    expect(row).toHaveTextContent('1m ago');
    expect(row).not.toHaveTextContent('NaN');
    expect(screen.getByTestId('dlq-depth-badge')).toHaveTextContent('1');
  });

  it('expands a detail row with the error, the failed-run link and the trigger payload', async () => {
    renderInspector();
    await screen.findByTestId(`dlq-row-${DLQ_ID}`);
    expect(screen.queryByTestId(`dlq-detail-${DLQ_ID}`)).toBeNull();

    fireEvent.click(screen.getByTestId('dlq-toggle-detail'));

    const detail = await screen.findByTestId(`dlq-detail-${DLQ_ID}`);
    expect(screen.getByTestId('dlq-detail-error')).toHaveTextContent('no composed file to transcribe yet');
    expect(screen.getByTestId('dlq-detail-run-link')).toHaveAttribute(
      'href',
      `/pipelines/call-transcription/runs/${FAILED_RUN_ID}`,
    );
    expect(detail).toHaveTextContent('retry-demo-1');
    expect(detail).toHaveTextContent('recordingId');

    fireEvent.click(screen.getByTestId('dlq-toggle-detail'));
    await waitFor(() => expect(screen.queryByTestId(`dlq-detail-${DLQ_ID}`)).toBeNull());
  });

  it('Redrive POSTs the envelope id, toasts the count, then names the redriven run', async () => {
    renderInspector();
    const row = await screen.findByTestId(`dlq-row-${DLQ_ID}`);

    await act(async () => {
      fireEvent.click(row.querySelector('button[title="Redrive this entry"]') as HTMLButtonElement);
    });

    await waitFor(() => expect(redriveMock).toHaveBeenCalledTimes(1));
    expect(redriveMock).toHaveBeenCalledWith([DLQ_ID], { resetAttempts: true });
    expect(redrivenByMock).toHaveBeenCalledWith('call-transcription', FAILED_RUN_ID);
    expect(await screen.findByText(/Redrove 1 entry/)).toBeInTheDocument();

    expect(awaitRedrivenByMock).toHaveBeenCalledWith('call-transcription', FAILED_RUN_ID, 0);
    expect(await screen.findByText(/Redriven — run new-run-77/)).toBeInTheDocument();
  });

  it('surfaces ids the server could not redrive', async () => {
    redriveMock.mockResolvedValue({ redriven: 0, failed: [{ id: DLQ_ID, reason: 'sink rejected' }] });
    renderInspector();
    await screen.findByTestId(`dlq-row-${DLQ_ID}`);
    fireEvent.click(screen.getByTestId('dlq-redrive-all'));
    expect(await screen.findByText(/1 could not be redriven: run-failed:.*sink rejected/)).toBeInTheDocument();
    expect(awaitRedrivenByMock).not.toHaveBeenCalled();
  });

  it('the purge confirm shows the payload preview and purges the envelope id', async () => {
    renderInspector();
    const row = await screen.findByTestId(`dlq-row-${DLQ_ID}`);
    fireEvent.click(row.querySelector('button[title="Purge this entry"]') as HTMLButtonElement);

    const preview = await screen.findByTestId('dlq-purge-preview');
    expect(preview).toHaveTextContent('call-transcription');
    expect(preview).toHaveTextContent('retry-demo-1');

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(purgeMock).toHaveBeenCalledWith([DLQ_ID]));
    expect(await screen.findByText(/Purged 1 entry/)).toBeInTheDocument();
  });
});
