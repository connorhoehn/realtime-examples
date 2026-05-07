// frontend/src/components/ingest/__tests__/DeadLetterQueuePage.test.tsx
//
// Coverage for the DLQ inspect/replay/drop page (hub#2189). Verifies:
// empty state, row rendering with error text + attempts, Replay calls
// hook.replay, Drop calls hook.drop.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { DLQEntryRow } from '../../../hooks/useIngestDLQ';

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

let dlqState: { entries: DLQEntryRow[]; loading: boolean; error: string | null };
const replaySpy = vi.fn(async () => {});
const dropSpy = vi.fn(async () => {});

vi.mock('../../../hooks/useIngestDLQ', () => ({
  useIngestDLQ: () => ({
    entries: dlqState.entries,
    loading: dlqState.loading,
    error: dlqState.error,
    refresh: vi.fn(async () => {}),
    replay: replaySpy,
    drop: dropSpy,
  }),
}));

import DeadLetterQueuePage from '../DeadLetterQueuePage';

beforeEach(() => {
  dlqState = { entries: [], loading: false, error: null };
  replaySpy.mockClear();
  dropSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <DeadLetterQueuePage />
    </MemoryRouter>,
  );
}

describe('DeadLetterQueuePage', () => {
  test('shows empty state when DLQ is clear', () => {
    renderPage();
    expect(screen.getByTestId('ingest-dlq-empty')).toBeTruthy();
  });

  test('renders rows with error text + attempts', () => {
    dlqState.entries = [
      {
        id: 'env-1',
        envelope: { id: 'env-1', body: { itemId: 'i-1', sourceId: 's-jira' } },
        lastError: 'connect ECONNREFUSED 127.0.0.1:9090',
        failedAtMs: Date.now() - 30 * 60_000,
        totalAttempts: 3,
      },
    ];
    renderPage();
    expect(screen.getByTestId('dlq-row-env-1')).toBeTruthy();
    expect(screen.getByText(/connect ECONNREFUSED/)).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
  });

  test('Replay calls hook.replay with the entry id', async () => {
    dlqState.entries = [
      {
        id: 'env-replay',
        envelope: { id: 'env-replay', body: {} },
        lastError: 'oops',
        failedAtMs: Date.now(),
        totalAttempts: 1,
      },
    ];
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId('dlq-replay-env-replay'));
    });
    expect(replaySpy).toHaveBeenCalledWith('env-replay');
  });

  test('Drop calls hook.drop with the entry id', async () => {
    dlqState.entries = [
      {
        id: 'env-drop',
        envelope: { id: 'env-drop', body: {} },
        lastError: 'oops',
        failedAtMs: Date.now(),
        totalAttempts: 5,
      },
    ];
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId('dlq-drop-env-drop'));
    });
    expect(dropSpy).toHaveBeenCalledWith('env-drop');
  });

  test('error banner displays when hook surfaces an error', () => {
    dlqState.error = 'Ingest DLQ is not initialized yet. Start a sync to populate it.';
    renderPage();
    expect(screen.getByTestId('ingest-dlq-error')).toBeTruthy();
    expect(screen.getByText(/not initialized/)).toBeTruthy();
  });
});
