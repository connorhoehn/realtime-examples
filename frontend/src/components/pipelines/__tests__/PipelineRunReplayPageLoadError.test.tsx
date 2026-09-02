// frontend/src/components/pipelines/__tests__/PipelineRunReplayPageLoadError.test.tsx
//
// "The run isn't there" and "I can't reach the server" are different facts,
// and the page used to tell the operator the first one in both cases.
//
// getPipelineRun resolves null ONLY for a real 404 and rejects for
// transport/5xx/401. When it rejected, the rejection was unhandled and the
// page fell through to its missing-run fallback — "Run not available; it may
// have been trimmed from history" — which says the run was garbage-collected
// when in fact the API is simply down. The operator's next move differs
// completely between those two, and the wrong one offered no way to retry
// short of reloading the page.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { PipelineRun } from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Mocks — must run BEFORE the SUT import.
// ---------------------------------------------------------------------------

const resumeFromStepSpy = vi.fn();
vi.mock('../../../api/pipelineResume', () => ({
  resumeFromStep: (...args: unknown[]) => resumeFromStepSpy(...args),
}));

vi.mock('../../../api/pipelineRetry', () => ({
  retryFromNode: vi.fn(),
}));

const getPipelineRunMock = vi.fn();
vi.mock('../../../api/pipelineRuns', () => ({
  getPipelineRun: (...args: unknown[]) => getPipelineRunMock(...args),
}));

let mockedRun: PipelineRun | undefined;
vi.mock('../context/PipelineRunsContext', () => ({
  usePipelineRuns: () => ({
    runs: mockedRun ? { [mockedRun.id]: mockedRun } : {},
    activeRunIds: [],
    triggerRun: vi.fn(),
    triggerDebugRun: vi.fn(),
    cancelRun: vi.fn(),
    resolveApproval: vi.fn(),
    resolveBreakpoint: vi.fn(),
    retryFromStep: vi.fn(),
    ingestRun: vi.fn(),
  }),
  PipelineRunsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../context/PipelineEditorContext', () => ({
  usePipelineEditor: () => ({
    definition: {
      id: 'pipe-1',
      name: 'Test Pipeline',
      version: 1,
      status: 'draft',
      nodes: [
        { id: 'node-A', data: { type: 'transform' }, position: { x: 0, y: 0 } },
        { id: 'node-B', data: { type: 'transform' }, position: { x: 0, y: 0 } },
      ],
      edges: [],
      createdAt: '2026-05-06T00:00:00.000Z',
      updatedAt: '2026-05-06T00:00:00.000Z',
      createdBy: 'u',
    },
  }),
  PipelineEditorProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../context/WebSocketEventAdapter', () => ({
  usePipelineRunChannelSubscription: () => undefined,
}));

vi.mock('../persistence/pipelineStorage', () => ({
  duplicatePipeline: vi.fn().mockReturnValue(null),
}));

// Cost hook returns null (no cost lookup in tests).
vi.mock('../cost/useRunCost', () => ({
  useRunCost: () => null,
}));

import PipelineRunReplayPage from '../PipelineRunReplayPage';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/pipelines/pipe-1/runs/run-1']}>
      <Routes>
        <Route path="/pipelines/:pipelineId/runs/:runId" element={<PipelineRunReplayPage />} />
        <Route path="*" element={<div data-testid="other-route" />} />
      </Routes>
    </MemoryRouter>,
  );
}

function makeRun(): PipelineRun {
  return {
    id: 'run-1',
    pipelineId: 'pipe-1',
    pipelineVersion: 1,
    status: 'completed',
    triggeredBy: { triggerType: 'manual', payload: {}, userId: 'user-1' },
    ownerNodeId: 'local',
    startedAt: '2026-05-06T00:00:00.000Z',
    completedAt: '2026-05-06T00:00:01.000Z',
    currentStepIds: [],
    steps: {
      'node-A': { nodeId: 'node-A', status: 'completed', startedAt: '2026-05-06T00:00:00.000Z', completedAt: '2026-05-06T00:00:00.500Z' },
    },
    context: {},
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedRun = undefined;
});

describe('PipelineRunReplayPage — run load failure', () => {
  test('an unreachable API reads as unreachable, not as a deleted run', async () => {
    getPipelineRunMock.mockRejectedValue(new Error('Failed to fetch'));
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('pipeline-replay-error')).toBeInTheDocument();
    });
    expect(screen.getByTestId('replay-load-error-detail')).toHaveTextContent('Failed to fetch');
    expect(screen.queryByTestId('pipeline-replay-missing')).not.toBeInTheDocument();
    expect(screen.queryByText(/trimmed from history/)).not.toBeInTheDocument();
  });

  test('a genuine 404 still reads as a missing run', async () => {
    getPipelineRunMock.mockResolvedValue(null);
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('pipeline-replay-missing')).toBeInTheDocument();
    });
    expect(screen.getByText(/trimmed from history/)).toBeInTheDocument();
    expect(screen.queryByTestId('pipeline-replay-error')).not.toBeInTheDocument();
  });

  test('Retry re-issues the fetch, and a recovered API clears the error', async () => {
    getPipelineRunMock.mockRejectedValueOnce(new Error('503 Service Unavailable'));
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('pipeline-replay-error')).toBeInTheDocument();
    });
    expect(getPipelineRunMock).toHaveBeenCalledTimes(1);

    // Second attempt succeeds: the run renders instead of the error state.
    getPipelineRunMock.mockResolvedValue(makeRun());
    fireEvent.click(screen.getByTestId('replay-retry'));

    await waitFor(() => {
      expect(screen.getByTestId('pipeline-replay')).toBeInTheDocument();
    });
    // Not an exact count: once a run lands in a terminal status the page does
    // one reconciliation fetch of its own, so the total is 3 here. What this
    // asserts is that Retry issued a fetch at all — the first attempt plus at
    // least one more.
    expect(getPipelineRunMock.mock.calls.length).toBeGreaterThan(1);
    expect(screen.queryByTestId('pipeline-replay-error')).not.toBeInTheDocument();
  });
});
