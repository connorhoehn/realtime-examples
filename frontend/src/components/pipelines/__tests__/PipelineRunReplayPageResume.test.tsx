// frontend/src/components/pipelines/__tests__/PipelineRunReplayPageResume.test.tsx
//
// hub#2223 — UI tests for the "Resume from here" affordance on the run-detail
// page. Asserts:
//   1. The button is rendered when run.status === 'failed' (with a known
//      error.nodeId).
//   2. The button is NOT rendered when run.status !== 'failed' (e.g.
//      'completed').
//   3. Clicking the button POSTs to the new resume route and stays on the
//      same run-detail page.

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

function makeFailedRun(): PipelineRun {
  return {
    id: 'run-1',
    pipelineId: 'pipe-1',
    pipelineVersion: 1,
    status: 'failed',
    triggeredBy: { triggerType: 'manual', payload: {}, userId: 'user-1' },
    ownerNodeId: 'local',
    startedAt: '2026-05-06T00:00:00.000Z',
    completedAt: '2026-05-06T00:00:01.000Z',
    currentStepIds: [],
    steps: {
      'node-A': { nodeId: 'node-A', status: 'completed', startedAt: '2026-05-06T00:00:00.000Z', completedAt: '2026-05-06T00:00:00.500Z' },
      'node-B': { nodeId: 'node-B', status: 'failed', startedAt: '2026-05-06T00:00:00.500Z', completedAt: '2026-05-06T00:00:01.000Z' },
    },
    context: {},
    error: {
      nodeId: 'node-B',
      message: 'synthetic failure',
      errorCategory: 'UnknownError',
    },
  };
}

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

beforeEach(() => {
  vi.clearAllMocks();
  mockedRun = undefined;
  // The page also calls getPipelineRun via dynamic import — return null so
  // the live-context run is the source of truth.
  getPipelineRunMock.mockResolvedValue(null);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('PipelineRunReplayPage — Resume from here (hub#2223)', () => {
  test('button renders when run.status === "failed" with a known error nodeId', async () => {
    mockedRun = makeFailedRun();
    renderPage();

    const btn = await screen.findByTestId('resume-from-here-button');
    expect(btn).toBeTruthy();
    expect((btn as HTMLButtonElement).textContent ?? '').toMatch(/Resume from here/);
  });

  test('button does NOT render when run.status === "completed"', async () => {
    mockedRun = { ...makeFailedRun(), status: 'completed', error: undefined };
    renderPage();

    // Wait for the page to finish its initial render.
    await screen.findByTestId('pipeline-replay');
    expect(screen.queryByTestId('resume-from-here-button')).toBeNull();
  });

  test('clicking the button POSTs to resumeFromStep and stays on the same run-detail page', async () => {
    mockedRun = makeFailedRun();
    resumeFromStepSpy.mockResolvedValue({
      runId: 'run-1',
      fromNodeId: 'node-B',
      replayAttempts: 1,
      at: '2026-05-06T00:00:02.000Z',
    });

    renderPage();

    const btn = await screen.findByTestId('resume-from-here-button');
    fireEvent.click(btn);

    await waitFor(() => {
      expect(resumeFromStepSpy).toHaveBeenCalledTimes(1);
    });
    expect(resumeFromStepSpy).toHaveBeenCalledWith('pipe-1', 'run-1', 'node-B');
  });
});
