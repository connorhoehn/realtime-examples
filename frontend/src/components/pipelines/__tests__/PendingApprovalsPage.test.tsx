// frontend/src/components/pipelines/__tests__/PendingApprovalsPage.test.tsx
//
// Component-level coverage for PendingApprovalsPage.
//
// Locks in the operator-shipped fix at commit 7e8c6b6:
//   - Approve / Reject POSTs to /api/pipelines/:runId/approvals (was a
//     WS-only path the gateway didn't bridge through, so approvals
//     silently never persisted).
//   - Optimistic local removal happens immediately on click; navigation
//     happens regardless of whether the fetch has resolved.
//   - The card always renders a context block — labeled review items
//     when runContext has values, or a "Run details" fallback panel
//     (runId / stepId / explanatory note) when there's nothing to
//     review yet.

import { PLATFORM_API_URL } from '../../../utils/platformApi';
import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import type { PendingApproval } from '../hooks/usePendingApprovals';

// ---------------------------------------------------------------------------
// Mocks — must run before the SUT import.
// ---------------------------------------------------------------------------

const resolveApprovalSpy = vi.fn();
vi.mock('../context/PipelineRunsContext', () => ({
  usePipelineRuns: () => ({
    runs: {},
    activeRunIds: [],
    resolveApproval: resolveApprovalSpy,
    triggerRun: vi.fn(),
    triggerDebugRun: vi.fn(),
    cancelRun: vi.fn(),
    resolveBreakpoint: vi.fn(),
    retryFromStep: vi.fn(),
    ingestRun: vi.fn(),
  }),
  PipelineRunsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

interface ApprovalsState {
  approvals: PendingApproval[];
  isLoading: boolean;
  error: string | null;
  retry: () => void;
}
let approvalsState: ApprovalsState;
vi.mock('../hooks/usePendingApprovals', () => ({
  usePendingApprovalsState: () => approvalsState,
}));

const getPipelineRunMock = vi.fn();
vi.mock('../../../api/pipelineRuns', () => ({
  getPipelineRun: (...args: unknown[]) => getPipelineRunMock(...args),
}));

vi.mock('../persistence/pipelineStorage', () => ({
  loadPipeline: () => ({
    id: 'pipe-1',
    name: 'Test Pipeline',
    version: 1,
    status: 'draft',
    nodes: [],
    edges: [],
    createdAt: '2026-04-23T00:00:00.000Z',
    updatedAt: '2026-04-23T00:00:00.000Z',
    createdBy: 'u',
  }),
}));

import PendingApprovalsPage from '../PendingApprovalsPage';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/pipelines/approvals']}>
      <PendingApprovalsPage />
      <LocationProbe />
    </MemoryRouter>,
  );
}

function approval(overrides: Partial<PendingApproval> = {}): PendingApproval {
  return {
    runId: 'run-default',
    pipelineId: 'pipe-1',
    stepId: 'approval-1',
    approvers: [],
    requestedAt: '2026-04-23T01:00:00.000Z',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resolveApprovalSpy.mockClear();
  getPipelineRunMock.mockReset();
  // Default: getPipelineRun returns nothing (no run-side context).
  getPipelineRunMock.mockResolvedValue(undefined);

  approvalsState = {
    approvals: [],
    isLoading: false,
    error: null,
    retry: vi.fn(),
  };

  fetchSpy = vi
    .spyOn(global, 'fetch')
    .mockResolvedValue(new Response(null, { status: 204 }));
});

afterEach(() => {
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Submit path
// ---------------------------------------------------------------------------

describe('PendingApprovalsPage submit path', () => {
  test('approve fires POST to /api/pipelines/:runId/approvals with stepId + decision', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-1'));
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/run-1/approvals`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body as string)).toEqual({
      stepId: 'approval-1',
      decision: 'approve',
    });
  });

  test('reject with comment includes the comment in the POST body', async () => {
    approvalsState.approvals = [approval({ runId: 'run-2' })];
    renderPage();

    fireEvent.change(screen.getByTestId('approval-comment-run-2'), {
      target: { value: 'looks bad' },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('reject-run-2'));
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/run-2/approvals`);
    expect(JSON.parse(init.body as string)).toEqual({
      stepId: 'approval-1',
      decision: 'reject',
      comment: 'looks bad',
    });
  });

  test('approve is fire-and-forget — navigation happens before fetch resolves', async () => {
    approvalsState.approvals = [approval({ runId: 'run-3' })];

    // Fetch never resolves during this test; navigation must still occur.
    let neverResolve!: (resp: Response) => void;
    fetchSpy.mockImplementationOnce(
      () => new Promise<Response>((resolve) => { neverResolve = resolve; }),
    );

    renderPage();
    expect(screen.getByTestId('loc').textContent).toBe('/pipelines/approvals');

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-3'));
    });

    // The MemoryRouter location moved even though the fetch is still pending.
    expect(screen.getByTestId('loc').textContent).toBe(
      '/pipelines/pipe-1/runs/run-3',
    );
    expect(resolveApprovalSpy).toHaveBeenCalledWith(
      'run-3',
      'approval-1',
      'approve',
      undefined,
    );

    // Drain the dangling promise so vitest doesn't warn.
    neverResolve(new Response(null, { status: 204 }));
  });

  test('optimistic removal: card disappears from the DOM immediately', async () => {
    approvalsState.approvals = [
      approval({ runId: 'run-4' }),
      approval({ runId: 'run-5' }),
    ];
    renderPage();

    expect(screen.getByTestId('approval-card-run-4')).toBeTruthy();
    expect(screen.getByTestId('approval-card-run-5')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-4'));
    });

    expect(screen.queryByTestId('approval-card-run-4')).toBeNull();
    expect(screen.getByTestId('approval-card-run-5')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Context section fallback
// ---------------------------------------------------------------------------

describe('PendingApprovalsPage context section', () => {
  test('renders Run details fallback when no reviewItems are available', () => {
    approvalsState.approvals = [
      approval({ runId: 'run-fallback', stepId: 'approval-fallback' }),
    ];
    renderPage();

    // Header label is "Run details", not "Context".
    expect(screen.getByText('Run details')).toBeTruthy();
    expect(screen.queryByText('Context')).toBeNull();

    // Three labeled rows: Run / Step / Status.
    expect(screen.getByText('Run')).toBeTruthy();
    expect(screen.getByText('Step')).toBeTruthy();
    expect(screen.getByText('Status')).toBeTruthy();

    // Values: the runId + stepId verbatim, plus the explanatory note.
    expect(screen.getByText('run-fallback')).toBeTruthy();
    expect(screen.getByText('approval-fallback')).toBeTruthy();
    expect(screen.getByText(/awaiting your approval/i)).toBeTruthy();
  });

  test('renders labeled review items when runContext has values', async () => {
    approvalsState.approvals = [
      approval({ runId: 'run-with-ctx', stepId: 'approval-ctx' }),
    ];
    getPipelineRunMock.mockResolvedValueOnce({
      context: { summary: 'Please review this output' },
      steps: {},
    });

    renderPage();

    // Wait for the async getPipelineRun to settle and the re-render to apply.
    await waitFor(() => {
      expect(screen.getByText('Context')).toBeTruthy();
    });
    expect(screen.queryByText('Run details')).toBeNull();

    // Labeled review item: key=summary, value=the review string.
    expect(screen.getByText('summary')).toBeTruthy();
    expect(screen.getByText('Please review this output')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Submit FAILURE path
//
// A decision on someone else's work is the human gate on an agent's run, and
// it used to be lost quietly: the POST was fire-and-forget with a
// console.error, `fetch` only REJECTS on a network fault so a 4xx/5xx was not
// noticed at all, and the operator was navigated away a line later.
// ---------------------------------------------------------------------------

describe('PendingApprovalsPage submit failures', () => {
  test('a server rejection says the decision was not recorded', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    fetchSpy.mockResolvedValue(new Response('gate closed', { status: 500 }));
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-1'));
    });

    await waitFor(() =>
      expect(screen.getByTestId('approvals-submit-error')).toBeInTheDocument(),
    );
    expect(screen.getByTestId('approvals-submit-error').textContent).toMatch(
      /approval was not recorded/i,
    );
  });

  test('it says the step is still waiting, because it is', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    fetchSpy.mockResolvedValue(new Response(null, { status: 500 }));
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-1'));
    });

    await waitFor(() =>
      expect(screen.getByTestId('approvals-submit-error').textContent).toMatch(
        /still waiting for a decision/i,
      ),
    );
  });

  test('a rejection that fails is described as a rejection, not an approval', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    fetchSpy.mockResolvedValue(new Response(null, { status: 500 }));
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId('reject-run-1'));
    });

    await waitFor(() =>
      expect(screen.getByTestId('approvals-submit-error').textContent).toMatch(
        /rejection was not recorded/i,
      ),
    );
  });

  test('a network fault is reported too, not only an HTTP status', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    fetchSpy.mockRejectedValue(new Error('Failed to fetch'));
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-1'));
    });

    await waitFor(() =>
      expect(screen.getByTestId('approvals-submit-error')).toBeInTheDocument(),
    );
  });

  test('a successful decision says nothing', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-1'));
    });

    expect(screen.queryByTestId('approvals-submit-error')).not.toBeInTheDocument();
  });

  test('the banner can be dismissed', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    fetchSpy.mockResolvedValue(new Response(null, { status: 500 }));
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-1'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('approvals-submit-error')).toBeInTheDocument(),
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('approvals-submit-error-dismiss'));
    });
    expect(screen.queryByTestId('approvals-submit-error')).not.toBeInTheDocument();
  });
});

describe('PendingApprovalsPage restores the card when the decision fails', () => {
  test('the approval is back in the list, because it is still pending', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    fetchSpy.mockResolvedValue(new Response(null, { status: 500 }));
    renderPage();

    // Optimistic removal hides it on click...
    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-1'));
    });

    // ...and the failure has to put it back, or the operator is left believing
    // a decision was taken that the server never accepted.
    await waitFor(() =>
      expect(screen.getByTestId('approve-run-1')).toBeInTheDocument(),
    );
  });

  test('a successful decision leaves it removed', async () => {
    approvalsState.approvals = [approval({ runId: 'run-1' })];
    fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId('approve-run-1'));
    });

    expect(screen.queryByTestId('approve-run-1')).not.toBeInTheDocument();
  });
});
