// frontend/src/components/pipelines/__tests__/PipelineRunReplayPageExecutorLogTab.test.tsx
//
// Regression test: switching to the "Executor Log" tab on the run replay
// page used to crash with `useEventStreamContext must be used within an
// EventStreamProvider`. `ExecutorLog` (from `@connorhoehn/ui-components/
// pipelines`) reads ui-components' OWN EventStreamContext internally — a
// separate context object from this app's local EventStreamContext that
// `PipelinesDomainProvider` wraps the app in — so it needs its own provider
// mounted around it. See `PipelineRunReplayPage.tsx` for the fix.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { PipelineRun } from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Mocks — must run BEFORE the SUT import. Mirrors
// PipelineRunReplayPageResume.test.tsx's mock set.
// ---------------------------------------------------------------------------

vi.mock('../../../api/pipelineResume', () => ({
  resumeFromStep: vi.fn(),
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

vi.mock('../cost/useRunCost', () => ({
  useRunCost: () => null,
}));

import PipelineRunReplayPage from '../PipelineRunReplayPage';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeCompletedRun(): PipelineRun {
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
      'node-B': { nodeId: 'node-B', status: 'completed', startedAt: '2026-05-06T00:00:00.500Z', completedAt: '2026-05-06T00:00:01.000Z' },
    },
    context: {},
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
  mockedRun = makeCompletedRun();
  getPipelineRunMock.mockResolvedValue(null);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('PipelineRunReplayPage — Executor Log tab', () => {
  test('switching to the Executor Log tab renders without crashing', async () => {
    renderPage();

    const logTab = await screen.findByTestId('run-replay-tab-log');
    fireEvent.click(logTab);

    expect(logTab.getAttribute('aria-selected')).toBe('true');
    // ExecutorLog (from ui-components) rendered its panel instead of
    // throwing "useEventStreamContext must be used within an
    // EventStreamProvider" — proof the tab's own EventStreamProvider wrap
    // is doing its job.
    expect(await screen.findByTestId('executor-log')).toBeTruthy();
  });
});
