// frontend/src/components/ingest/__tests__/IngestDashboard.test.tsx
//
// Coverage for the alerts strip + recent-activity compression added in
// hub#2192. Verifies: errored sources surface as a critical banner; the
// 1h-failure-rate banner fires above 10%; the queue-depth banner fires
// above the threshold; recent activity caps at 5 items.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { IngestItem, IngestSource } from '../../../types/ingest';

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
let itemsState: { items: IngestItem[]; loading: boolean; error: string | null };

vi.mock('../../../hooks/useIngestSources', () => ({
  useIngestSources: () => ({
    ...sourcesState,
    refresh: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useIngestItems', () => ({
  useIngestItems: () => ({
    ...itemsState,
    refresh: vi.fn(),
    retryItem: vi.fn(),
    skipItem: vi.fn(),
  }),
}));

import IngestDashboard from '../IngestDashboard';

function makeSource(over: Partial<IngestSource> = {}): IngestSource {
  return {
    sourceId: 's-1',
    name: 'Source One',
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

function makeItem(over: Partial<IngestItem> = {}): IngestItem {
  const now = new Date().toISOString();
  return {
    itemId: `it-${Math.random().toString(36).slice(2, 9)}`,
    sourceId: 's-1',
    sourcePath: '/x.json',
    status: 'done',
    documentTypeId: null,
    documentId: null,
    pipelineRunId: null,
    mappingMethod: null,
    mappingConfidence: null,
    attempts: 0,
    error: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

beforeEach(() => {
  sourcesState = { sources: [], loading: false, error: null };
  itemsState = { items: [], loading: false, error: null };
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <IngestDashboard />
    </MemoryRouter>,
  );
}

describe('IngestDashboard alerts strip', () => {
  test('renders no alerts strip when sources/items are healthy', () => {
    sourcesState.sources = [makeSource({ status: 'active' })];
    itemsState.items = [];
    renderPage();
    expect(screen.queryByTestId('alerts-strip')).toBeNull();
  });

  test('errored source surfaces a critical banner', () => {
    sourcesState.sources = [
      makeSource({ sourceId: 's-broken', name: 'Broken', status: 'error' }),
    ];
    renderPage();
    expect(screen.getByTestId('alerts-strip')).toBeTruthy();
    expect(screen.getByTestId('alert-source-error-s-broken')).toBeTruthy();
  });

  test('1h failure rate above 10% fires a warning', () => {
    // 5 items in the last hour, 2 failed → 40% rate.
    itemsState.items = [
      makeItem({ status: 'done' }),
      makeItem({ status: 'done' }),
      makeItem({ status: 'done' }),
      makeItem({ status: 'failed' }),
      makeItem({ status: 'failed' }),
    ];
    renderPage();
    expect(screen.getByTestId('alert-failure-rate-1h')).toBeTruthy();
  });

  test('queue-depth above 50 fires a warning', () => {
    // 51 items in non-terminal status.
    itemsState.items = Array.from({ length: 51 }, () => makeItem({ status: 'mapping' }));
    renderPage();
    expect(screen.getByTestId('alert-queue-depth')).toBeTruthy();
  });
});

describe('IngestDashboard recent activity', () => {
  test('caps the recent-activity list at 5 items', () => {
    // Make 12 done items at staggered times.
    const now = Date.now();
    itemsState.items = Array.from({ length: 12 }, (_, i) =>
      makeItem({
        itemId: `done-${i}`,
        status: 'done',
        updatedAt: new Date(now - i * 60_000).toISOString(),
      }),
    );
    renderPage();
    // Recent activity rows are rendered with the file path; the test counts
    // visible done-* rendered tokens. Cap is 5.
    const rendered = itemsState.items
      .map((i) => i.itemId)
      .filter((id) => screen.queryAllByText(`/x.json`).length > 0);
    // Direct check: there are at most 5 visible done rows by item id label.
    const visibleByPath = screen.queryAllByText('/x.json');
    expect(visibleByPath.length).toBeLessThanOrEqual(5);
    expect(rendered.length).toBeGreaterThan(0);
  });
});
