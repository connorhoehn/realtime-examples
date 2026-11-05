// Smoke test: every Phase 1 route mounts without throwing when provided
// minimal providers. Catches wiring regressions (broken imports, missing
// providers, context-throw errors) end-to-end.

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import type { ReactNode } from 'react';

// ---------------------------------------------------------------------------
// Context mocks — avoid the real WebSocket / identity / presence providers
// so tests stay isolated. Order matters: mock before importing components.
// ---------------------------------------------------------------------------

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
  // The pipelines page reads the socket optionally (`null` = no live frames).
  useWebSocketContextOptional: () => null,
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

// The pipelines page reads the platform through `usePipelineCatalog`; an
// empty catalog is the empty state.
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@connorhoehn/realtime-modules/client')>();
  return {
    ...actual,
    usePipelineCatalog: () => ({ entries: [], summaries: [], groups: () => [], loading: false, refresh: () => {} }),
  };
});

// ---------------------------------------------------------------------------
// Dynamic imports so module-top mocks are applied.
// ---------------------------------------------------------------------------

import { EventStreamProvider } from '../context/EventStreamContext';
import { PipelineRunsProvider } from '../context/PipelineRunsContext';
import { ToastProvider } from '@connorhoehn/ui-components/shared';
import PipelinesPage from '../PipelinesPage';
import PendingApprovalsPage from '../PendingApprovalsPage';
import PipelineRunsPage from '../PipelineRunsPage';

function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <EventStreamProvider>
        <PipelineRunsProvider>{children}</PipelineRunsProvider>
      </EventStreamProvider>
    </ToastProvider>
  );
}

describe('Route smoke tests', () => {
  beforeEach(() => {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith('ws_pipelines_v1') || k.startsWith('ws_pipeline_runs_v1')) {
        localStorage.removeItem(k);
      }
    }
  });

  test('PipelinesPage (empty) renders the empty-state CTA', () => {
    render(
      <MemoryRouter>
        <Providers>
          <PipelinesPage />
        </Providers>
      </MemoryRouter>,
    );
    expect(screen.getByText(/No pipelines yet/i)).toBeInTheDocument();
  });

  test('PendingApprovalsPage renders an empty state with no approvals', () => {
    render(
      <MemoryRouter>
        <Providers>
          <PendingApprovalsPage />
        </Providers>
      </MemoryRouter>,
    );
    // Page mounts without throwing; multiple "approval" strings are fine
    // (title + empty-state body).
    expect(screen.getAllByText(/approval/i).length).toBeGreaterThan(0);
  });

  // The page resolves the definition from platform-api, so "not found" is an
  // async verdict — and it is a DIFFERENT verdict from "the server did not
  // answer". This test used to assert the not-found copy without mocking
  // fetch, so in jsdom the request simply failed and the page correctly
  // rendered its load-error state instead. It passed only when some earlier
  // test in the same run had left a global fetch mock installed, which made it
  // order-dependent and, on its own, an assertion about nothing.
  test('PipelineRunsPage tells a 404 apart from an unreachable server', async () => {
    const realFetch = globalThis.fetch;

    // 404: the server answered, and the answer is that there is no such
    // pipeline.
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('{"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } }),
    ) as unknown as typeof fetch;
    const notFound = render(
      <MemoryRouter initialEntries={['/pipelines/missing/runs']}>
        <Providers>
          <Routes>
            <Route path="/pipelines/:pipelineId/runs" element={<PipelineRunsPage />} />
          </Routes>
        </Providers>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Pipeline not found/i)).toBeInTheDocument();
    notFound.unmount();

    // Unreachable: nobody answered, so the page must NOT claim the pipeline
    // does not exist — it has no idea whether it does.
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed')) as unknown as typeof fetch;
    render(
      <MemoryRouter initialEntries={['/pipelines/missing/runs']}>
        <Providers>
          <Routes>
            <Route path="/pipelines/:pipelineId/runs" element={<PipelineRunsPage />} />
          </Routes>
        </Providers>
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('pipeline-runs-error')).toBeInTheDocument();
    expect(screen.queryByText(/Pipeline not found/i)).toBeNull();

    globalThis.fetch = realFetch;
  });

});
