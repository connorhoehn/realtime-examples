// frontend/src/components/ingest/__tests__/SourcesPage.test.tsx
//
// Coverage for the Sources list bug fixes (hub#2197): clickable Name
// cell navigation + filesSynced column rendering from lastSyncStats.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router';
import type { IngestSource } from '../../../types/ingest';

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'op',
    displayName: 'Op',
    userEmail: 'op@example.com',
    idToken: 'tok',
    onSignOut: () => {},
  }),
  IdentityProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

let sourcesState: { sources: IngestSource[]; loading: boolean; error: string | null };
vi.mock('../../../hooks/useIngestSources', () => ({
  useIngestSources: () => ({
    ...sourcesState,
    refresh: vi.fn(async () => {}),
    deleteSource: vi.fn(async () => true),
    syncNow: vi.fn(async () => true),
  }),
}));

import SourcesPage from '../SourcesPage';

beforeEach(() => {
  sourcesState = { sources: [], loading: false, error: null };
});

afterEach(() => {
  vi.restoreAllMocks();
});

function makeSource(over: Partial<IngestSource> = {}): IngestSource {
  return {
    sourceId: 'src-1',
    name: 'My Source',
    type: 'local',
    config: {},
    syncSchedule: null,
    mappingRules: [],
    defaultPipelineId: null,
    status: 'active',
    lastSyncAt: null,
    lastSyncStats: null,
    createdAt: '2026-04-23T00:00:00.000Z',
    updatedAt: '2026-04-23T00:00:00.000Z',
    ...over,
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/ingest/sources']}>
      <Routes>
        <Route path="/ingest/sources" element={<><SourcesPage /><LocationProbe /></>} />
        <Route path="/ingest/sources/:id" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('SourcesPage row navigation', () => {
  test('Name cell click navigates to the source detail page', () => {
    sourcesState.sources = [makeSource({ sourceId: 'src-jira', name: 'Jira Tickets' })];
    renderPage();
    const link = screen.getByTestId('source-name-link-src-jira');
    expect(link.textContent).toBe('Jira Tickets');
    fireEvent.click(link);
    expect(screen.getByTestId('loc').textContent).toBe('/ingest/sources/src-jira');
  });
});

describe('SourcesPage filesSynced column', () => {
  test('renders em-dash when lastSyncStats is null', () => {
    sourcesState.sources = [makeSource({ lastSyncStats: null })];
    renderPage();
    expect(screen.getByTestId('source-files-synced-src-1').textContent).toBe('—');
  });

  test('renders filesFound count from lastSyncStats', () => {
    sourcesState.sources = [
      makeSource({
        lastSyncStats: {
          filesFound: 127,
          filesNew: 0,
          filesUpdated: 0,
          filesSkipped: 127,
          errors: 0,
          durationMs: 1842,
        },
      }),
    ];
    renderPage();
    expect(screen.getByTestId('source-files-synced-src-1').textContent).toBe('127');
  });

  test('renders breakdown when filesNew > 0', () => {
    sourcesState.sources = [
      makeSource({
        lastSyncStats: {
          filesFound: 127,
          filesNew: 8,
          filesUpdated: 3,
          filesSkipped: 116,
          errors: 0,
          durationMs: 1842,
        },
      }),
    ];
    renderPage();
    const cell = screen.getByTestId('source-files-synced-src-1');
    expect(cell.textContent).toContain('127');
    expect(cell.textContent).toContain('8 new');
  });
});
