// PipelinesPage on the catalog hook: groups and counts come from the entries,
// the pill reads the rollup (and only the definition status when there is
// none), the row actions reach the right routes, and the toolbar's state
// lives in the URL.

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import type { PipelineCatalogEntry, PresenceEntry } from '@connorhoehn/realtime-modules/client';

// ─── Mocks (before the imports that use them) ────────────────────────────────

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'test-user', idToken: 'tok', email: 'test@local.dev', displayName: 'Test' }),
  IdentityProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({ connectionState: 'connected', sendMessage: () => {}, onMessage: () => () => {} }),
  useWebSocketContextOptional: () => null,
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const navigateSpy = vi.fn();
vi.mock('../../../utils/devIdentityLink', () => ({
  useNavigateWithIdentity: () => navigateSpy,
}));

const triggerRunSpy = vi.fn(async () => 'run-new');
vi.mock('../hooks/useTriggerRun', () => ({
  useTriggerRun: () => ({ triggerRun: triggerRunSpy, isTriggering: false, lastError: null, isReplay: false }),
}));

// The catalog hook is what the page reads; the fixture stands in for the
// platform. `catalogState` is swapped per test.
const refreshSpy = vi.fn();
const catalogState: { entries: PipelineCatalogEntry[]; loading: boolean; error?: string } = {
  entries: [],
  loading: false,
};
// Presence: no gateway by default (the page mounts no presence source); a test
// sets a gateway and a hub roster to show who has a row open in the editor.
const presenceState: { gateway: { clientId: string } | null; roster: PresenceEntry[] } = { gateway: null, roster: [] };

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@connorhoehn/realtime-modules/client')>();
  return {
    ...actual,
    useGatewayOptional: () => presenceState.gateway,
    useGateway: () => presenceState.gateway,
    usePresence: () => ({ roster: presenceState.roster, setStatus: () => undefined, updateMetadata: () => undefined }),
    usePipelineCatalog: () => ({
      entries: catalogState.entries,
      summaries: catalogState.entries.map(actual.summarize),
      groups: () => [],
      loading: catalogState.loading,
      error: catalogState.error,
      refresh: refreshSpy,
    }),
  };
});

import { ToastProvider } from '@connorhoehn/ui-components/shared';
import PipelinesPage, { parseStatusParam, parseHealthParam, parseGroupParam, hasFailures } from '../PipelinesPage';
import { CATALOG_ENTRIES, NOW } from './fixtures/pipelineCatalog';

// ─── Harness ────────────────────────────────────────────────────────────────

function LocationProbe() {
  const loc = useLocation();
  return <output data-testid="location">{loc.pathname + loc.search}</output>;
}

function renderPage(initialUrl = '/pipelines') {
  return render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <ToastProvider>
        <Routes>
          <Route
            path="/pipelines"
            element={
              <>
                <PipelinesPage pipelinesComposerSlot={null} />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
}

const location = () => screen.getByTestId('location').textContent ?? '';
const groupCount = (groupId: string) => screen.getByTestId(`pipelines-list-groups-group-count-${groupId}`).textContent;
// The meta ("· 29m ago") sits in its own span with a CSS gap, so textContent
// has no space before the dot; normalise to the way the row reads.
const pill = (id: string) =>
  screen.getByTestId(`pipelines-list-pill-${id}`).textContent?.replace(/\s*·\s*/g, ' · ').replace(/\s+/g, ' ').trim();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  catalogState.entries = CATALOG_ENTRIES;
  catalogState.loading = false;
  catalogState.error = undefined;
  presenceState.gateway = null;
  presenceState.roster = [];
  navigateSpy.mockClear();
  triggerRunSpy.mockClear();
  refreshSpy.mockClear();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── Params ─────────────────────────────────────────────────────────────────

describe('URL param parsers', () => {
  test('status: missing → null (defaults), empty → all, csv → the known keys', () => {
    expect(parseStatusParam(null)).toBeNull();
    expect(parseStatusParam('')).toEqual(new Set());
    expect(parseStatusParam('draft,bogus,archived')).toEqual(new Set(['draft', 'archived']));
  });

  test('health: missing/garbage → null, known keys kept', () => {
    expect(parseHealthParam(null)).toBeNull();
    expect(parseHealthParam('nope')).toBeNull();
    expect(parseHealthParam('failed,ok')).toEqual(new Set(['failed', 'ok']));
  });

  test('group: unknown values fall back to work type', () => {
    expect(parseGroupParam(null)).toBe('worktype');
    expect(parseGroupParam('status')).toBe('status');
    expect(parseGroupParam('colour')).toBe('worktype');
  });

  test('hasFailures reads the rollup, not the definition', () => {
    expect(hasFailures({ rollup: null })).toBe(false);
    expect(hasFailures(CATALOG_ENTRIES.find((e) => e.id === 'presentation-edit')!)).toBe(true);
    expect(hasFailures(CATALOG_ENTRIES.find((e) => e.id === 'agent-loop')!)).toBe(true);
    expect(hasFailures(CATALOG_ENTRIES.find((e) => e.id === 'document-agent-edit')!)).toBe(false);
  });
});

// ─── Groups and pills ───────────────────────────────────────────────────────

describe('groups from catalog data', () => {
  test('three work-type groups, 5 / 2 / 5, in the mockup order, and the total in the header', () => {
    renderPage();
    const headers = screen.getAllByRole('button', { expanded: true }).map((b) => b.textContent ?? '');
    expect(headers[0]).toMatch(/Documents & presentations/);
    expect(headers[1]).toMatch(/Agents & experiments/);
    expect(headers[2]).toMatch(/Conversations & media/);
    expect(groupCount('documents')).toBe('5');
    expect(groupCount('agents')).toBe('2');
    expect(groupCount('conversations')).toBe('5');
    expect(screen.getByTestId('pipelines-list-count').textContent).toBe('12');
  });

  test('the count chip is the rows listed, not the API total: a status-less definition is neither shown nor counted', () => {
    // The Active Now seed's row comes back from `?include=rollup` with no
    // `status`; the default filter (drafts + published) hides it. The chip
    // used to be `catalog.entries.length`, so it read one more than the rows.
    const { status: _dropped, ...statusless } = CATALOG_ENTRIES[0];
    catalogState.entries = [...CATALOG_ENTRIES, { ...statusless, id: 'active-now-presentation-agent', name: 'Active Now agent' } as PipelineCatalogEntry];
    renderPage();
    expect(screen.queryByTestId('pipelines-list-row-active-now-presentation-agent')).not.toBeInTheDocument();
    const listed = screen.getAllByTestId(/^pipelines-list-groups-group-count-/).reduce((n, el) => n + Number(el.textContent), 0);
    expect(listed).toBe(12);
    expect(screen.getByTestId('pipelines-list-count').textContent).toBe('12');
  });

  test('the pill reads the rollup: "1 of 5 failed · 29m ago", "Failed · 10h ago"', () => {
    renderPage();
    expect(pill('presentation-edit')).toBe('1 of 5 failed · 29m ago');
    expect(pill('agent-loop')).toBe('Failed · 10h ago');
    expect(pill('document-agent-edit')).toBe('Published');
  });

  test('no rollup (the platform has not produced one) → the definition status, no time', () => {
    renderPage();
    expect(pill('document-transform')).toBe('Published');
    expect(pill('zz-scratch')).toBe('Draft');
  });

  test('a rollup arriving later flips the pill without a reload', () => {
    const { rerender } = renderPage();
    expect(pill('recording-finalize')).toBe('Published');
    catalogState.entries = CATALOG_ENTRIES.map((e) =>
      e.id === 'recording-finalize'
        ? {
            ...e,
            rollup: {
              pipelineId: e.id,
              lastRunId: 'r-1',
              lastRunAt: new Date(NOW - 3 * 60_000).toISOString(),
              lastRunStatus: 'running',
              recent: [{ runId: 'r-1', status: 'running', startedAt: new Date(NOW - 3 * 60_000).toISOString() }],
              failedOfRecent: 0,
              runningCount: 1,
              updatedAt: new Date(NOW).toISOString(),
            },
          }
        : e,
    );
    rerender(
      <MemoryRouter initialEntries={['/pipelines']}>
        <ToastProvider>
          <Routes>
            <Route path="/pipelines" element={<PipelinesPage pipelinesComposerSlot={null} />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(pill('recording-finalize')).toBe('Running · 3m ago');
  });

  test('the load error is a banner with a Retry that calls refresh', () => {
    catalogState.entries = [];
    catalogState.error = 'Could not read the pipelines';
    renderPage();
    const banner = screen.getByTestId('pipelines-list-error');
    expect(banner.textContent).toMatch(/Could not read the pipelines/);
    fireEvent.click(within(banner).getByRole('button', { name: /retry/i }));
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });
});

// ─── Actions ────────────────────────────────────────────────────────────────

describe('row actions', () => {
  test('Open goes to the editor', () => {
    renderPage();
    fireEvent.click(screen.getByTestId('pipelines-list-open-document-agent-edit'));
    expect(navigateSpy).toHaveBeenCalledWith('/pipelines/document-agent-edit');
  });

  test('▶ Run triggers the existing run path and opens the run page', async () => {
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId('pipelines-list-run-document-agent-edit'));
    });
    expect(triggerRunSpy).toHaveBeenCalledWith('document-agent-edit', {});
    expect(navigateSpy).toHaveBeenCalledWith('/pipelines/document-agent-edit/runs/run-new');
  });

  test('a draft has no ▶ Run', () => {
    renderPage();
    expect(screen.queryByTestId('pipelines-list-run-zz-scratch')).toBeNull();
  });

  test('View run on a failed row opens that run', () => {
    renderPage();
    fireEvent.click(screen.getByTestId('pipelines-list-view-run-agent-loop'));
    expect(navigateSpy).toHaveBeenCalledWith('/pipelines/agent-loop/runs/agent-loop-run-1');
    // A clean row has no View run.
    expect(screen.queryByTestId('pipelines-list-view-run-document-agent-edit')).toBeNull();
  });

  test('the row menu offers lifecycle actions only for a row the user owns', () => {
    renderPage();
    const systemRow = screen.getByTestId('pipelines-list-groups-row-document-agent-edit');
    fireEvent.click(within(systemRow).getByRole('button', { name: /more|actions|menu/i }));
    const menuItems = () => screen.getAllByRole('menuitem').map((m) => m.textContent ?? '');
    expect(menuItems().join(' | ')).toMatch(/Open/);
    expect(menuItems().join(' | ')).toMatch(/Duplicate/);
    expect(menuItems().join(' | ')).not.toMatch(/Delete/);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    const ownRow = screen.getByTestId('pipelines-list-groups-row-zz-scratch');
    fireEvent.click(within(ownRow).getByRole('button', { name: /more|actions|menu/i }));
    const own = menuItems().join(' | ');
    expect(own).toMatch(/Rename/);
    expect(own).toMatch(/Publish/);
    expect(own).toMatch(/Archive/);
    expect(own).toMatch(/Delete/);
  });

  test('Start from blank opens the name modal; Templates opens the templates modal', () => {
    renderPage();
    fireEvent.click(screen.getByTestId('pipelines-list-start-blank'));
    expect(screen.getByTestId('new-pipeline-name')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('new-pipeline-cancel'));
    fireEvent.click(screen.getByTestId('pipelines-list-templates'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

// ─── URL state ──────────────────────────────────────────────────────────────

describe('URL state', () => {
  test('?group=status groups by status and the select writes the param back', () => {
    renderPage('/pipelines?group=status');
    expect(groupCount('published')).toBe('11');
    expect(groupCount('draft')).toBe('1');
    fireEvent.change(screen.getByTestId('pipelines-list-group-by'), { target: { value: 'kind' } });
    expect(location()).toBe('/pipelines?group=kind');
    expect(groupCount('document')).toBe('3');
    // Work type is the default and is not written.
    fireEvent.change(screen.getByTestId('pipelines-list-group-by'), { target: { value: 'worktype' } });
    expect(location()).toBe('/pipelines');
  });

  test('?q narrows the rows and the search box writes it', () => {
    renderPage('/pipelines?q=agent');
    expect(screen.getByTestId('pipelines-list-groups-row-agent-loop')).toBeInTheDocument();
    expect(screen.getByTestId('pipelines-list-groups-row-document-agent-edit')).toBeInTheDocument();
    expect(screen.queryByTestId('pipelines-list-groups-row-call-transcription')).toBeNull();
    fireEvent.change(screen.getByTestId('pipelines-list-search'), { target: { value: 'call' } });
    expect(location()).toBe('/pipelines?q=call');
  });

  test('?status=draft keeps only drafts; ?health=failed keeps only rows with failures', () => {
    renderPage('/pipelines?status=draft');
    expect(screen.getByTestId('pipelines-list-groups-row-zz-scratch')).toBeInTheDocument();
    expect(screen.queryByTestId('pipelines-list-groups-row-agent-loop')).toBeNull();
  });

  test('?health=failed keeps the two rows whose rollup has a failure', () => {
    renderPage('/pipelines?health=failed');
    expect(screen.getByTestId('pipelines-list-groups-row-agent-loop')).toBeInTheDocument();
    expect(screen.getByTestId('pipelines-list-groups-row-presentation-edit')).toBeInTheDocument();
    expect(screen.queryByTestId('pipelines-list-groups-row-document-agent-edit')).toBeNull();
    expect(groupCount('documents')).toBe('1');
  });

  test('?current highlights the row', () => {
    renderPage('/pipelines?current=agent-loop');
    expect(screen.getByTestId('pipelines-list-groups-row-agent-loop')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('pipelines-list-groups-row-zz-scratch')).not.toHaveAttribute('aria-current');
  });

  test('the Filter popover toggles a status chip into ?status= and clears back to the default', () => {
    renderPage();
    fireEvent.click(screen.getByTestId('pipelines-list-filter-trigger'));
    fireEvent.click(screen.getByTestId('pipelines-filter-status-archived'));
    expect(location()).toBe('/pipelines?status=');
    fireEvent.click(screen.getByTestId('pipelines-filter-status-archived'));
    expect(location()).toBe('/pipelines');
  });
});

// ─── Presence (who has a row open in the editor) ────────────────────────────

describe('presence', () => {
  const frankOn = (pipelineId: string): PresenceEntry => ({
    clientId: 'f-1', status: 'online', nodeId: 'n2', channels: ['pipelines'],
    timestamp: '2026-09-23T00:00:00Z', lastSeen: '2026-09-23T00:00:00Z', lastHeartbeat: 0,
    metadata: { userId: 'u-frank', displayName: 'Frank Davis', pipelineEditing: { pipelineId } },
  });

  test('without a gateway no row shows presence', () => {
    presenceState.roster = [frankOn(CATALOG_ENTRIES[0].id)];
    renderPage();
    expect(screen.queryByTestId(`pipelines-list-presence-${CATALOG_ENTRIES[0].id}`)).toBeNull();
  });

  test('with a gateway, the row Frank has open in the editor carries his avatar and no other row does', () => {
    presenceState.gateway = { clientId: 'me-1' };
    presenceState.roster = [frankOn(CATALOG_ENTRIES[0].id)];
    renderPage();
    const stack = screen.getByTestId(`pipelines-list-presence-${CATALOG_ENTRIES[0].id}`);
    expect(within(stack).getAllByTitle(/Frank Davis/).length).toBeGreaterThan(0);
    expect(screen.queryByTestId(`pipelines-list-presence-${CATALOG_ENTRIES[1].id}`)).toBeNull();
  });
});
