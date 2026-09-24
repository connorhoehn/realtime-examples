import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
    activity: {
      schemaVersion: 2 as const,
      window: { start: '2026-09-21T04:00:00.000Z', end: '2026-09-22T04:00:00.000Z', mode: 'live' as const },
      efforts: [{ id: 'effort-deck', anchorNodeId: 'deck', title: 'Sprint review', nodeIds: ['deck'], edgeIds: [] }],
      details: [{
        nodeId: 'deck',
        artifact: {
          mediaKind: 'presentation',
          revisions: [{ id: 'v2', label: 'v2', createdAt: '2026-09-21T14:00:00.000Z' }],
        },
      }],
      operations: [],
      eventBuckets: [],
    } as unknown,
  },
  options: null as null | Record<string, unknown>,
}));

vi.mock('@connorhoehn/realtime-modules/client', () => ({
  // The deck pane's shared revision cache (NFR #207); nothing to read here.
  usePresentationRevisions: () => ({ title: '', revisions: [], total: 0, olderCount: 0, loadingOlder: false, loadOlder: () => {}, state: 'loading', error: null, reload: () => {} }),
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {} }),
  // No gateway here: the pane's who-else-is-here (NFR #153) mounts nothing.
  useGatewayOptional: () => null,
  usePresence: () => ({ roster: [] }),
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

  it('on your own panel, the sharing controls start folded and step aside while a pane is open', async () => {
    const own = (selection?: { kind: 'node'; id: string }): ChatSidePanelRef => ({ ...panel(selection), id: 'dev-frank' });
    const view = renderPanel(own());
    const region = await screen.findByTestId('work-graph-owner-controls-region');
    expect(region).not.toHaveClass('hidden');
    expect(screen.getByText('Sharing and requests')).toBeInTheDocument();
    view.unmount();
    renderPanel(own({ kind: 'node', id: 'deck' }));
    await screen.findByTestId('work-node-pane');
    expect(screen.getByTestId('work-graph-owner-controls-region')).toHaveClass('hidden');
  });

  it('renders no pane when nothing is selected', async () => {
    renderPanel(panel());
    await waitFor(() => expect(screen.getByTestId('active-work-graph-panel')).toBeInTheDocument());
    expect(screen.queryByTestId('work-node-pane')).not.toBeInTheDocument();
  });

  /**
   * A refused open used to be an unhandled rejection: the exchange answered
   * 404, nothing moved, and nothing was said. The toast provider is not always
   * above this panel, so the message has to land in the panel itself.
   */
  it('says why an open was refused, in the panel, without a toast provider', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'WORK_GRAPH_UNAVAILABLE', message: 'This work item is unavailable.' }), { status: 404 }),
    );
    try {
      renderPanel(panel({ kind: 'node', id: 'deck' }));
      await screen.findByTestId('work-node-pane');
      await userEvent.click(await screen.findByRole('button', { name: /open presentation/i }));
      expect(await screen.findByTestId('work-graph-open-error')).toBeInTheDocument();
    } finally {
      fetchMock.mockRestore();
    }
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
