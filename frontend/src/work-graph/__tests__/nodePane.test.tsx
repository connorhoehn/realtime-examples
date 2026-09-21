import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ChatSidePanelRef } from '@connorhoehn/ui-components/social';

const h = vi.hoisted(() => ({
  graph: {
    scope: { personId: 'dev-connor', day: '2026-09-21', timezone: 'America/New_York' },
    subscriptionGeneration: 'generation',
    nodes: {
      deck: {
        id: 'deck',
        kind: 'document' as const,
        title: 'Sprint review',
        status: 'running' as const,
        disclosure: 'details' as const,
        updatedAt: '2026-09-21T13:27:00.000Z',
        capabilities: ['view-document' as const],
      },
    },
    edges: {},
    sources: {},
    status: 'ready' as const,
    activity: undefined as unknown,
  },
  options: null as null | Record<string, unknown>,
}));

vi.mock('@connorhoehn/realtime-modules/client', () => ({
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {} }),
  useWorkGraph: (options: Record<string, unknown>) => {
    h.options = options;
    return { graph: h.graph, status: 'ready' as const, error: null, retry: vi.fn() };
  },
}));
vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-frank', idToken: 'tok' }),
  useOptionalIdentity: () => ({ userId: 'dev-frank', idToken: 'tok' }),
}));

import { ActiveWorkGraphPanel } from '../WorkGraphPanel';
import { WorkGraphWorkspaceProvider } from '../workspace';

const panel = (selection?: { kind: 'node'; id: string }): ChatSidePanelRef => ({
  kind: 'work-graph',
  id: 'dev-connor',
  params: {
    day: '2026-09-21',
    timezone: 'America/New_York',
    ...(selection ? { selectionKind: selection.kind, selectionId: selection.id } : {}),
  },
});

function renderPanel(ref: ChatSidePanelRef) {
  return render(
    <MemoryRouter>
      <WorkGraphWorkspaceProvider>
        <ActiveWorkGraphPanel panel={ref} api={{ close: vi.fn(), setTitle: vi.fn() }} />
      </WorkGraphWorkspaceProvider>
    </MemoryRouter>,
  );
}

describe('the detail pane as the fourth column', () => {
  it('opens the pane for the node a link selected', async () => {
    renderPanel(panel({ kind: 'node', id: 'deck' }));
    const pane = await screen.findByTestId('work-node-pane');
    expect(pane).toHaveTextContent('Sprint review');
    // The host owns this column, so the renderer must not place one as well.
    expect(h.options?.schemaVersion).toBe(2);
  });

  it('names the person whose activity this is, and says it once', async () => {
    renderPanel(panel());
    // Three independent signals: presence, sharing, and nothing borrowed from
    // one for the other.
    expect(await screen.findByText('Connor’s activity')).toBeInTheDocument();
    expect(screen.getByText('Away · Sharing with you')).toBeInTheDocument();
    expect(screen.getAllByText('Connor’s activity')).toHaveLength(1);
  });

  it('keeps a deep link’s selection through the moment before the graph lands', async () => {
    const loaded = h.graph;
    h.graph = { ...loaded, nodes: {}, status: 'loading' as const };
    try {
      const view = renderPanel(panel({ kind: 'node', id: 'deck' }));
      // The renderer drops a selection whose node it cannot find; while the
      // snapshot is in flight that is every selection, and believing it threw
      // the link's own node away before the pane could open.
      expect(screen.queryByTestId('work-node-pane')).not.toBeInTheDocument();
      h.graph = loaded;
      view.rerender(
        <MemoryRouter>
          <WorkGraphWorkspaceProvider>
            <ActiveWorkGraphPanel panel={panel({ kind: 'node', id: 'deck' })} api={{ close: vi.fn(), setTitle: vi.fn() }} />
          </WorkGraphWorkspaceProvider>
        </MemoryRouter>,
      );
      expect(await screen.findByTestId('work-node-pane')).toHaveTextContent('Sprint review');
    } finally {
      h.graph = loaded;
    }
  });

  it('renders no pane when nothing is selected', async () => {
    renderPanel(panel());
    await waitFor(() => expect(screen.getByTestId('active-work-graph-panel')).toBeInTheDocument());
    expect(screen.queryByTestId('work-node-pane')).not.toBeInTheDocument();
  });

  it('asks for the whole local day in live mode while following now', () => {
    renderPanel(panel());
    expect(h.options?.window).toEqual({
      start: '2026-09-21T04:00:00.000Z',
      end: '2026-09-22T04:00:00.000Z',
      mode: 'live',
    });
  });
});
