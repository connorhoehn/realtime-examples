// frontend/src/components/ingest/__tests__/SyncMonitorPage.test.tsx
//
// Coverage for the filter bar + pause toggle added in hub#2191. Verifies
// that the event-type bucket and source-filter dropdowns narrow the
// rendered log, that "Pause" freezes the displayed event list, and that
// the empty-state copy adapts to "no matches" vs "no events yet."

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

interface FakeEvent {
  type: string;
  timestamp: string;
  sourceId?: string;
  ingestId?: string;
  filePath?: string;
  index?: number;
  total?: number;
  status?: string;
  error?: string;
}

let events: FakeEvent[] = [];
const activeSyncs = new Map<string, unknown>();
const clearEventsSpy = vi.fn();

vi.mock('../../../hooks/useIngestProgress', () => ({
  useIngestProgress: () => ({
    events,
    activeSyncs,
    clearEvents: clearEventsSpy,
  }),
}));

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

import SyncMonitorPage from '../SyncMonitorPage';

beforeEach(() => {
  events = [];
  activeSyncs.clear();
  clearEventsSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <SyncMonitorPage />
    </MemoryRouter>,
  );
}

describe('SyncMonitorPage filter bar', () => {
  test('event-type filter narrows the log to matching events', () => {
    events = [
      { type: 'sync.started',     timestamp: '2026-04-23T01:00:00Z', sourceId: 'src-a' },
      { type: 'item.failed',      timestamp: '2026-04-23T01:00:01Z', sourceId: 'src-a', error: 'boom' },
      { type: 'item.materialized', timestamp: '2026-04-23T01:00:02Z', sourceId: 'src-a' },
      { type: 'source.status',    timestamp: '2026-04-23T01:00:03Z', sourceId: 'src-a' },
    ];
    renderPage();

    // Default 'all' shows everything.
    let log = screen.getByTestId('event-log');
    expect(log.children.length).toBe(4);

    // Filter to errors.
    fireEvent.change(screen.getByTestId('event-type-filter'), { target: { value: 'errors' } });
    log = screen.getByTestId('event-log');
    expect(log.children.length).toBe(1);
    expect(log.textContent).toContain('item.failed');

    // Filter to source.* events.
    fireEvent.change(screen.getByTestId('event-type-filter'), { target: { value: 'source' } });
    log = screen.getByTestId('event-log');
    expect(log.children.length).toBe(1);
    expect(log.textContent).toContain('source.status');
  });

  test('source filter narrows the log to a specific sourceId', () => {
    events = [
      { type: 'sync.started', timestamp: '2026-04-23T01:00:00Z', sourceId: 'src-a' },
      { type: 'sync.started', timestamp: '2026-04-23T01:00:01Z', sourceId: 'src-b' },
    ];
    renderPage();

    let log = screen.getByTestId('event-log');
    expect(log.children.length).toBe(2);

    fireEvent.change(screen.getByTestId('event-source-filter'), { target: { value: 'src-a' } });
    log = screen.getByTestId('event-log');
    expect(log.children.length).toBe(1);
  });

  test('pause toggle freezes the displayed list against later live events', () => {
    events = [{ type: 'sync.started', timestamp: '2026-04-23T01:00:00Z', sourceId: 'src-a' }];
    const { rerender } = renderPage();
    expect(screen.getByTestId('event-log').children.length).toBe(1);

    // Pause.
    act(() => {
      fireEvent.click(screen.getByTestId('event-pause-toggle'));
    });

    // Add a new live event AFTER pause; the display should not pick it up.
    events = [
      ...events,
      { type: 'item.failed', timestamp: '2026-04-23T01:00:01Z', sourceId: 'src-a', error: 'boom' },
    ];
    rerender(
      <MemoryRouter>
        <SyncMonitorPage />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('event-log').children.length).toBe(1);
    expect(screen.getByText('Resume')).toBeTruthy();

    // Resume → display syncs to the live list.
    act(() => {
      fireEvent.click(screen.getByTestId('event-pause-toggle'));
    });
    expect(screen.getByTestId('event-log').children.length).toBe(2);
  });

  test('empty-state copy switches between "no events" and "no matches"', () => {
    events = [];
    renderPage();
    expect(screen.getByText('No events yet')).toBeTruthy();
  });

  test('"no matches" empty state when filter excludes everything', () => {
    events = [
      { type: 'sync.started', timestamp: '2026-04-23T01:00:00Z', sourceId: 'src-a' },
    ];
    renderPage();
    fireEvent.change(screen.getByTestId('event-type-filter'), { target: { value: 'errors' } });
    expect(screen.getByText('No events match the current filter')).toBeTruthy();
  });
});
