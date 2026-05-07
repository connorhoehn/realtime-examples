// frontend/src/components/ingest/__tests__/IngestAuditPage.test.tsx
//
// Coverage for the audit-log viewer (hub#2214). Verifies empty state,
// row rendering with the expandable detail JSON, time-range filter
// passes a since= param to the hook, error banner.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type {
  IngestAuditEntry,
  IngestAuditFilters,
} from '../../../hooks/useIngestAudit';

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

let entries: IngestAuditEntry[];
let lastFilters: IngestAuditFilters | null;
let stateError: string | null;

vi.mock('../../../hooks/useIngestAudit', () => ({
  useIngestAudit: (filters: IngestAuditFilters) => {
    lastFilters = filters;
    return {
      entries,
      loading: false,
      error: stateError,
      refresh: vi.fn(async () => {}),
    };
  },
}));

import IngestAuditPage from '../IngestAuditPage';

beforeEach(() => {
  entries = [];
  lastFilters = null;
  stateError = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <IngestAuditPage />
    </MemoryRouter>,
  );
}

function makeEntry(over: Partial<IngestAuditEntry> = {}): IngestAuditEntry {
  return {
    auditId: 'a-1',
    createdAt: '2026-04-23T01:00:00.000Z',
    actor: 'op@example.com',
    eventType: 'source.updated',
    targetType: 'source',
    targetId: 'src-jira-tickets',
    summary: 'updated mapping rules',
    detail: { before: { rules: 0 }, after: { rules: 2 } },
    ...over,
  };
}

describe('IngestAuditPage', () => {
  test('shows empty state when no entries', () => {
    renderPage();
    expect(screen.getByTestId('audit-empty')).toBeTruthy();
  });

  test('default time-range filter sends a since= param to the hook', () => {
    renderPage();
    expect(lastFilters).not.toBeNull();
    expect(lastFilters!.since).toBeDefined();
    // Default range is 24h, so `since` should be roughly 24h ago.
    const since = new Date(lastFilters!.since!).getTime();
    const expected = Date.now() - 24 * 60 * 60 * 1000;
    expect(Math.abs(since - expected)).toBeLessThan(60_000);
  });

  test('changing time-range to All time clears since', () => {
    renderPage();
    fireEvent.change(screen.getByTestId('audit-time-range'), { target: { value: 'all' } });
    expect(lastFilters!.since).toBeUndefined();
  });

  test('renders rows with timestamp + actor + event + target + summary', () => {
    entries = [makeEntry()];
    renderPage();
    expect(screen.getByTestId('audit-row-a-1')).toBeTruthy();
    expect(screen.getByText('op@example.com')).toBeTruthy();
    expect(screen.getByText('updated mapping rules')).toBeTruthy();
    // 'source.updated' appears in both an <option> and the row cell —
    // assert via the row testId scope instead.
    const row = screen.getByTestId('audit-row-a-1');
    expect(row.textContent).toContain('source.updated');
  });

  test('detail toggle expands + collapses the JSON row', async () => {
    entries = [makeEntry()];
    renderPage();
    expect(screen.queryByTestId('audit-detail-a-1')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId('audit-detail-toggle-a-1'));
    });
    const detail = screen.getByTestId('audit-detail-a-1');
    expect(detail.textContent).toContain('rules');
    await act(async () => {
      fireEvent.click(screen.getByTestId('audit-detail-toggle-a-1'));
    });
    expect(screen.queryByTestId('audit-detail-a-1')).toBeNull();
  });

  test('event-type filter passes through to the hook', () => {
    renderPage();
    fireEvent.change(screen.getByTestId('audit-event-type'), { target: { value: 'source.paused' } });
    expect(lastFilters!.eventType).toBe('source.paused');
  });

  test('error banner displays when hook surfaces an error', () => {
    stateError = 'HTTP 500';
    renderPage();
    expect(screen.getByTestId('audit-error')).toBeTruthy();
  });
});
