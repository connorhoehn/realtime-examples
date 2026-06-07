// frontend/src/components/pipelines/__tests__/PipelineEditorPagePatchUI.test.tsx
//
// hub#2226 — UI-level coverage for the breakpoint pause overlay's
// edit-and-continue affordances:
//   - Apply & Continue button renders only when (paused AND dirty buffer non-empty)
//   - Apply & Continue click flow: POST patch, then resolve continue.
//
// The test mounts the full PipelineEditorPage (with canvas-heavy children
// stubbed) and drives it into a paused-at-breakpoint state by dispatching
// `pipeline.run.started` + `pipeline.step.breakpoint` events into the live
// EventStreamContext. Toggling Edit + typing in the input then exposes the
// dirty buffer, which makes the Apply & Continue button render.

import { describe, test, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import type { ReactNode } from 'react';

// ── Provider mocks ───────────────────────────────────────────────────────
vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'test-user',
    displayName: 'Test User',
    userEmail: 'test@example.com',
    idToken: 'test-token',
    onSignOut: () => {},
  }),
  IdentityProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../../../contexts/PresenceContext', () => ({
  usePresenceContext: () => ({
    presenceUsers: [],
    currentClientId: 'test-user',
    setTyping: () => {},
  }),
  PresenceProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({
    connectionState: 'connected',
    sendMessage: () => {},
    onMessage: () => () => {},
    ws: null,
    clientId: 'test-user',
    sessionToken: 'test-session',
  }),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

// Stub canvas-heavy children.
vi.mock('../canvas/PipelineCanvas', () => ({
  default: () => <div data-testid="canvas-stub" />,
}));
vi.mock('@connorhoehn/ui-components/pipelines', async () => {
  const actual = await vi.importActual<typeof import('@connorhoehn/ui-components/pipelines')>(
    '@connorhoehn/ui-components/pipelines',
  );
  return {
    ...actual,
    NodePalette: () => <div data-testid="palette-stub" />,
  };
});
vi.mock('../canvas/ConfigPanel', () => ({
  default: () => <div data-testid="config-stub" />,
}));
vi.mock('../canvas/ExecutionLog', () => ({
  default: () => <div data-testid="log-stub" />,
}));
vi.mock('../canvas/ErrorOverlay', () => ({
  default: () => <div data-testid="error-overlay-stub" />,
}));
vi.mock('../LiveOutputPanel', () => ({
  default: () => <div data-testid="live-output-stub" />,
}));
vi.mock('../PipelineRunsPanel', () => ({
  default: () => <div data-testid="runs-panel-stub" />,
}));

// Mock the patch API client so we can assert calls without a real fetch.
vi.mock('../../../api/pipelineBreakpointPatch', async () => {
  const real = await vi.importActual<
    typeof import('../../../api/pipelineBreakpointPatch')
  >('../../../api/pipelineBreakpointPatch');
  return {
    ...real,
    applyPatch: vi.fn(),
    revertPatch: vi.fn(),
  };
});

// Delegate remote storage to local localStorage.
vi.mock('../persistence/pipelineStorageRemote', async () => {
  const local = await import('../persistence/pipelineStorage');
  return {
    listPipelines: () => Promise.resolve(local.listPipelines()),
    loadPipeline: (id: string) => Promise.resolve(local.loadPipeline(id)),
    createPipeline: (...args: Parameters<typeof local.createPipeline>) =>
      Promise.resolve(local.createPipeline(...args)),
    savePipeline: (def: Parameters<typeof local.savePipeline>[0]) => {
      local.savePipeline(def);
      return Promise.resolve(def);
    },
    deletePipeline: (id: string) => Promise.resolve(local.deletePipeline(id)),
    publishPipeline: (id: string) => Promise.resolve(local.publishPipeline(id)),
  };
});

import PipelineEditorPage from '../PipelineEditorPage';
import { ToastProvider } from '../../shared/ToastProvider';
import { createPipeline } from '../persistence/pipelineStorage';
import { applyPatch } from '../../../api/pipelineBreakpointPatch';
import {
  useEventStreamContext,
  EventStreamProvider,
} from '../context/EventStreamContext';
import { PipelineRunsProvider } from '../context/PipelineRunsContext';

// Helper component that exposes the dispatcher to the test via a ref.
let dispatcherRef: ReturnType<typeof useEventStreamContext>['dispatch'] | null = null;
function CaptureDispatcher() {
  const { dispatch } = useEventStreamContext();
  dispatcherRef = dispatch;
  return null;
}

async function renderEditorAt(pipelineId: string) {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <MemoryRouter initialEntries={[`/pipelines/${pipelineId}`]}>
        <ToastProvider>
          <EventStreamProvider>
            <PipelineRunsProvider>
              <CaptureDispatcher />
              <Routes>
                <Route path="/pipelines/:pipelineId" element={<PipelineEditorPage />} />
              </Routes>
            </PipelineRunsProvider>
          </EventStreamProvider>
        </ToastProvider>
      </MemoryRouter>,
    );
  });
  return result;
}

async function driveToPausedAtBreakpoint(runId: string, pipelineId: string, stepId: string) {
  await act(async () => {
    dispatcherRef!('pipeline.run.started', {
      runId,
      pipelineId,
      triggeredBy: { triggerType: 'manual', userId: 'test-user', payload: { greeting: 'hello' } },
      at: '2026-01-01T00:00:00Z',
    });
  });
  await act(async () => {
    dispatcherRef!('pipeline.step.started', {
      runId,
      stepId,
      nodeType: 'transform',
      at: '2026-01-01T00:00:01Z',
    });
  });
  await act(async () => {
    dispatcherRef!('pipeline.step.breakpoint', {
      runId,
      stepId,
      at: '2026-01-01T00:00:02Z',
    });
  });
}

describe('PipelineEditorPage — Apply & Continue (hub#2226)', () => {
  beforeEach(() => {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith('ws_pipelines_v1') || k.startsWith('ws_pipeline_runs_v1')) {
        localStorage.removeItem(k);
      }
    }
    vi.mocked(applyPatch).mockReset();
    cleanup();
    dispatcherRef = null;
  });

  afterEach(() => {
    cleanup();
  });

  test('Apply & Continue is hidden when no dirty buffer exists', async () => {
    const def = createPipeline({ name: 'Patch UI', createdBy: 'test-user' });
    await renderEditorAt(def.id);
    await driveToPausedAtBreakpoint('run-1', def.id, 'nodeA');

    // Overlay is visible.
    expect(screen.getByTestId('breakpoint-pause-overlay')).toBeInTheDocument();
    // No dirty buffer yet → no Apply & Continue.
    expect(screen.queryByTestId('breakpoint-apply-continue-btn')).not.toBeInTheDocument();
    // Continue is still there.
    expect(screen.getByTestId('breakpoint-continue-btn')).toBeInTheDocument();
  });

  test('Apply & Continue appears once the user edits a key', async () => {
    const def = createPipeline({ name: 'Patch UI', createdBy: 'test-user' });
    await renderEditorAt(def.id);
    await driveToPausedAtBreakpoint('run-1', def.id, 'nodeA');

    // Toggle edit mode.
    fireEvent.click(screen.getByTestId('context-inspector-edit-toggle'));
    // Edit the trigger payload field 'greeting' (seeded by run.started).
    const input = screen.getByTestId('context-edit-input-greeting') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'hi' } });

    expect(await screen.findByTestId('breakpoint-apply-continue-btn')).toBeInTheDocument();
  });

  test('clicking Apply & Continue POSTs the patch then resolves continue', async () => {
    vi.mocked(applyPatch).mockResolvedValueOnce({
      patchId: 'p-1',
      before: { greeting: 'hello' },
      after: { greeting: 'hi' },
      validation: { ok: true },
    });

    // Track the continue resolve call.
    const fetchSpy = vi.fn(async (url: string | URL | Request) => {
      const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.toString();
      if (u.includes('/breakpoint/') && u.endsWith('/resolve')) {
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 200 });
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      const def = createPipeline({ name: 'Patch UI', createdBy: 'test-user' });
      await renderEditorAt(def.id);
      await driveToPausedAtBreakpoint('run-1', def.id, 'nodeA');

      fireEvent.click(screen.getByTestId('context-inspector-edit-toggle'));
      fireEvent.change(screen.getByTestId('context-edit-input-greeting'), {
        target: { value: 'hi' },
      });

      const applyBtn = await screen.findByTestId('breakpoint-apply-continue-btn');
      await act(async () => {
        fireEvent.click(applyBtn);
      });

      // applyPatch was called with the merge buffer.
      expect(vi.mocked(applyPatch)).toHaveBeenCalledTimes(1);
      const args = vi.mocked(applyPatch).mock.calls[0];
      expect(args[0]).toBe(def.id); // pipelineId
      expect(args[1]).toBe('run-1'); // runId
      expect(args[2]).toBe('nodeA'); // stepId
      expect(args[3]).toEqual({ mode: 'merge', values: { greeting: 'hi' } });

      // Resolve was POSTed.
      await waitFor(() => {
        const calls = fetchSpy.mock.calls.map((c) =>
          typeof c[0] === 'string' ? c[0] : c[0] instanceof URL ? c[0].href : String(c[0]),
        );
        expect(calls.some((u) => u.includes('/breakpoint/nodeA/resolve'))).toBe(true);
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
