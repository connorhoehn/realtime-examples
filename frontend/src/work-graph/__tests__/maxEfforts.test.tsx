import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ChatSidePanelRef } from '@connorhoehn/ui-components/social';

const EFFORTS = ['deck', 'notes', 'run', 'call'] as const;

const h = vi.hoisted(() => {
  const ids = ['deck', 'notes', 'run', 'call'];
  return {
    graph: {
      scope: { personId: 'dev-connor', day: '2026-09-21', timezone: 'America/New_York' },
      subscriptionGeneration: 'generation',
      nodes: Object.fromEntries(ids.map((id, index) => [id, {
        id,
        kind: 'document' as const,
        title: `Work ${id}`,
        status: 'running' as const,
        disclosure: 'details' as const,
        // Newest last, so a cap that keeps the newest keeps the tail.
        updatedAt: `2026-09-21T1${index}:00:00.000Z`,
        capabilities: [],
      }])),
      edges: {},
      sources: {},
      status: 'ready' as const,
      activity: {
        schemaVersion: 2 as const,
        window: { start: '2026-09-21T04:00:00.000Z', end: '2026-09-22T04:00:00.000Z', mode: 'live' as const },
        efforts: ids.map((id) => ({ id: `effort-${id}`, anchorNodeId: id, title: `Work ${id}`, nodeIds: [id], edgeIds: [] })),
        details: [],
        operations: [],
        eventBuckets: [],
      } as unknown,
    },
  };
});

vi.mock('@connorhoehn/realtime-modules/client', () => ({
  // The deck pane's shared revision cache (NFR #207); nothing to read here.
  usePresentationRevisions: () => ({ title: '', revisions: [], total: 0, olderCount: 0, loadingOlder: false, loadOlder: () => {}, state: 'loading', error: null, reload: () => {} }),
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {} }),
  useWorkGraph: () => ({ graph: h.graph, status: 'ready' as const, error: null, retry: vi.fn() }),
}));
vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-frank', idToken: 'tok' }),
  useOptionalIdentity: () => ({ userId: 'dev-frank', idToken: 'tok' }),
}));

import { ActiveWorkGraphPanel } from '../WorkGraphPanel';
import { WorkGraphWorkspaceProvider } from '../workspace';
import { chooseOption } from '../../test-utils/listboxSelect';

const DAY = '2026-09-21';
const TIMEZONE = 'America/New_York';

function panel(max?: string): ChatSidePanelRef {
  return {
    kind: 'work-graph',
    id: 'dev-connor',
    params: { day: DAY, timezone: TIMEZONE, ...(max !== undefined ? { max } : {}) },
  };
}

/** The panel writes its state into the page's own URL; this reads it back. */
function Search({ onChange }: { onChange: (search: string) => void }) {
  onChange(useLocation().search);
  return null;
}

function renderPanel(max?: string) {
  const seen = { search: '' };
  const entry = `/social/chat/dm/dev-connor?panel=work-graph%3Adev-connor&panel.day=${DAY}`
    + `&panel.timezone=${encodeURIComponent(TIMEZONE)}${max !== undefined ? `&panel.max=${max}` : ''}`;
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Search onChange={(search) => { seen.search = search; }} />
      <WorkGraphWorkspaceProvider>
        <ActiveWorkGraphPanel panel={panel(max)} api={{ close: vi.fn(), setTitle: vi.fn() }} />
      </WorkGraphWorkspaceProvider>
    </MemoryRouter>,
  );
  return {
    control: () => screen.getByTestId('work-activity-header-max-efforts') as HTMLSelectElement,
    max: () => new URLSearchParams(seen.search).get('panel.max'),
  };
}

describe('how many parallel activities the panel draws', () => {
  it('draws the newest two of them, and says so, when the link asks for nothing', async () => {
    const view = renderPanel();
    expect(await screen.findByTestId('work-activity-canvas')).toBeInTheDocument();
    expect(view.control().value).toBe('2');
    expect(screen.getByText(`Showing 2 of ${EFFORTS.length} parallel activities`, { exact: false })).toBeInTheDocument();
    expect(view.max()).toBeNull();
  });

  it('takes the cap a link carries, and zero as all of them', async () => {
    const three = renderPanel('3');
    expect(await screen.findByTestId('work-activity-canvas')).toBeInTheDocument();
    expect(three.control().value).toBe('3');
    expect(screen.getByText(`Showing 3 of ${EFFORTS.length} parallel activities`, { exact: false })).toBeInTheDocument();
  });

  it('reads `panel.max=0` as every activity, with no cap clause in the footer', async () => {
    const all = renderPanel('0');
    expect(await screen.findByTestId('work-activity-canvas')).toBeInTheDocument();
    expect(all.control().value).toBe('all');
    expect(screen.getByText(`${EFFORTS.length} parallel activities`, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('Showing', { exact: false })).toBeNull();
  });

  it('writes the reader’s choice into the panel URL, and clears it back to the default', async () => {
    const view = renderPanel();
    expect(await screen.findByTestId('work-activity-canvas')).toBeInTheDocument();
    chooseOption(view.control(), 'all');
    expect(view.max()).toBe('0');
    chooseOption(screen.getByTestId('work-activity-header-max-efforts'), '3');
    expect(view.max()).toBe('3');
    cleanup();
    // Back to the renderer's own default, which a link must not have to say.
    // This harness passes the panel ref as a fixed prop, so the control keeps
    // showing the value the panel was opened with; the library listbox Select
    // (2.445+) ignores choosing the option it already shows, as the platform
    // <select> never did. Open at 3 so choosing 2 is a real change.
    const atThree = renderPanel('3');
    expect(await screen.findByTestId('work-activity-canvas')).toBeInTheDocument();
    chooseOption(atThree.control(), '2');
    expect(atThree.max()).toBeNull();
  });
});
