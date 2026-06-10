// frontend/src/components/pipelines/__tests__/editorTagToggle.test.tsx
//
// Confirms the editor's TAGS row is hidden by default and that the overflow
// menu's "Show tags" / "Hide tags" toggle persists across remounts via
// localStorage key `ws_pipelines_v1_show_tags`.
//
// Heavy canvas children (NodePalette / PipelineCanvas / ConfigPanel /
// ExecutionLog) are stubbed so the test exercises the top-bar + tag-row
// rendering path without spinning up a full React Flow surface.

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import type { ReactNode } from 'react';

// ── Context mocks (must precede SUT import) ────────────────────────────────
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

// Stub the canvas-heavy children — they require ReactFlow/window dimensions
// that jsdom doesn't provide. The editor's top-bar + tag row do not rely on
// any of these, so simple no-op replacements are sufficient.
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

// Delegate remote storage to local localStorage so the editor loads pipelines
// seeded via createPipeline() without spinning up a real API server.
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

// SUT and test helpers — imported AFTER mocks so the mocks apply.
import PipelineEditorPage from '../PipelineEditorPage';
import { ToastProvider } from '../../shared/ToastProvider';
import { createPipeline } from '../persistence/pipelineStorage';
// Since the C3 per-domain-provider refactor (18c47e20), PipelineEditorPage
// expects the gateway EventStream + PipelineRuns providers above it (the app
// mounts them via <PipelinesDomainProvider>; see
// src/providers/PipelinesDomainProvider.tsx). Mirror that stack here.
import { EventStreamProvider } from '../context/EventStreamContext';
import { PipelineRunsProvider } from '../context/PipelineRunsContext';

const STORAGE_KEY = 'ws_pipelines_v1_show_tags';

async function renderEditorAt(pipelineId: string) {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <MemoryRouter initialEntries={[`/pipelines/${pipelineId}`]}>
        <ToastProvider>
          <EventStreamProvider>
            <PipelineRunsProvider>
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

describe('PipelineEditorPage — TAGS row toggle', () => {
  beforeEach(() => {
    // Clear all pipeline-related localStorage keys (incl. the show-tags pref).
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith('ws_pipelines_v1') || k.startsWith('ws_pipeline_runs_v1')) {
        localStorage.removeItem(k);
      }
    }
    cleanup();
  });

  test('hides TAGS row by default and exposes a "Show tags" toggle', async () => {
    const def = createPipeline({ name: 'Tag Pipeline', createdBy: 'test-user' });
    await renderEditorAt(def.id);

    // Default: hidden — neither the row nor the TAGS label should be present.
    expect(screen.queryByTestId('tags-row')).toBeNull();

    // Open the overflow menu and verify the toggle reads "Show tags".
    fireEvent.click(screen.getByTestId('overflow-menu-btn'));
    const toggle = screen.getByTestId('toggle-tags-row');
    expect(toggle).toHaveTextContent(/show tags/i);
  });

  test('clicking the toggle reveals the row and persists the choice', async () => {
    const def = createPipeline({ name: 'Tag Pipeline', createdBy: 'test-user' });
    const { unmount } = await renderEditorAt(def.id);

    fireEvent.click(screen.getByTestId('overflow-menu-btn'));
    fireEvent.click(screen.getByTestId('toggle-tags-row'));

    // Row now visible; localStorage records the preference.
    expect(screen.getByTestId('tags-row')).toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('true');

    // Reload by remounting — preference should survive.
    unmount();
    await renderEditorAt(def.id);
    expect(screen.getByTestId('tags-row')).toBeInTheDocument();
  });

  test('toggling off persists hidden state across remounts', async () => {
    const def = createPipeline({ name: 'Tag Pipeline', createdBy: 'test-user' });
    localStorage.setItem(STORAGE_KEY, 'true');

    const { unmount } = await renderEditorAt(def.id);
    expect(screen.getByTestId('tags-row')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('overflow-menu-btn'));
    fireEvent.click(screen.getByTestId('toggle-tags-row'));
    expect(screen.queryByTestId('tags-row')).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('false');

    unmount();
    await renderEditorAt(def.id);
    expect(screen.queryByTestId('tags-row')).toBeNull();
  });
});
