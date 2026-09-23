// frontend/src/components/pipelines/__tests__/PipelineRunReplayPageRefused.test.tsx
//
// A REFUSED run (a step said no: constraint-not-met, forbidden,
// revision-conflict, invalid-request) is terminal on the run page: no
// "Retry from failure", no "Resume from here", the refusal verbatim and why
// it is not retryable. A run that broke some other way keeps both.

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

const REFUSAL = 'deck-revise constraint-not-met: The edit did not do what was asked: Title has 2 words; it must have exactly 0. Measured: Title: 2 → 2 words. Nothing was saved.';

describe('PipelineRunReplayPage — a refused run is terminal', () => {
  test('no retry or resume, the refusal verbatim, and the reason (platform category Refused)', async () => {
    mockedRun = { ...makeFailedRun(), error: { nodeId: 'node-B', message: REFUSAL, errorCategory: 'Refused', retryability: 'terminal' } };
    renderPage();

    const banner = await screen.findByTestId('refused-banner');
    expect(banner.textContent).toContain('Refused (constraint-not-met):');
    expect(banner.textContent).toContain(REFUSAL);
    expect(screen.getByTestId('refused-reason').textContent).toMatch(/start a new run/);
    expect(screen.getByTestId('refused-not-retryable')).toBeTruthy();
    expect(screen.queryByTestId('retry-from-failed-step-button')).toBeNull();
    expect(screen.queryByTestId('resume-from-here-button')).toBeNull();
    expect(screen.queryByText(/Resume from here/)).toBeNull();
    expect(screen.queryByText(/Retry from here/)).toBeNull();
  });

  test('a row classified before the category existed reads the refusal from the message', async () => {
    mockedRun = { ...makeFailedRun(), error: { nodeId: 'node-B', message: 'deck-revise forbidden: Only the owner and editors can edit this deck.', errorCategory: 'UnknownError' } };
    renderPage();

    const banner = await screen.findByTestId('refused-banner');
    expect(banner.textContent).toContain('Refused (forbidden):');
    expect(screen.queryByTestId('retry-from-failed-step-button')).toBeNull();
    expect(screen.queryByTestId('resume-from-here-button')).toBeNull();
  });

  test('an outage stays retryable: both affordances, no refusal banner', async () => {
    mockedRun = { ...makeFailedRun(), error: { nodeId: 'node-B', message: 'deck-revise failed: The model is unavailable (503)', errorCategory: 'LLMError', retryability: 'retryable' } };
    renderPage();

    expect(await screen.findByTestId('resume-from-here-button')).toBeTruthy();
    expect(screen.getByTestId('retry-from-failed-step-button')).toBeTruthy();
    expect(screen.queryByTestId('refused-banner')).toBeNull();
    expect(screen.queryByTestId('refused-not-retryable')).toBeNull();
  });
});
