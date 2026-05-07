// frontend/src/components/ingest/__tests__/MappingReviewPage.test.tsx
//
// Coverage for the LLM-mapper needs-review queue (hub#2183).
// Verifies: empty state, list rendering with confidence pills, Accept,
// Re-map, and Discard action wiring.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { IngestItem } from '../../../types/ingest';

// ---------------------------------------------------------------------------
// Mocks — must run before SUT import.
// ---------------------------------------------------------------------------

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

vi.mock('../../../hooks/useDocumentTypes', () => ({
  useDocumentTypes: () => ({
    types: [
      { id: 'type-invoice', name: 'Invoice' },
      { id: 'type-contract', name: 'Contract' },
    ],
    createType: vi.fn(),
    updateType: vi.fn(),
    deleteType: vi.fn(),
    getType: vi.fn(),
    lastSync: null,
  }),
}));

let queueState: {
  items: IngestItem[];
  threshold: number;
  loading: boolean;
  error: string | null;
};
const remapSpy = vi.fn(async () => {});
const skipSpy = vi.fn(async () => {});

vi.mock('../../../hooks/useMappingReviewQueue', () => ({
  useMappingReviewQueue: () => ({
    items: queueState.items,
    threshold: queueState.threshold,
    loading: queueState.loading,
    error: queueState.error,
    refresh: vi.fn(async () => {}),
    remap: remapSpy,
    skip: skipSpy,
  }),
}));

import MappingReviewPage from '../MappingReviewPage';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeItem(overrides: Partial<IngestItem> = {}): IngestItem {
  return {
    itemId: 'item-1',
    sourceId: 'src-jira',
    sourcePath: '/issues/INC-42.json',
    status: 'mapping',
    documentTypeId: 'type-invoice',
    documentId: null,
    pipelineRunId: null,
    mappingMethod: 'llm-match',
    mappingConfidence: 0.42,
    attempts: 0,
    error: null,
    createdAt: '2026-04-23T00:00:00.000Z',
    updatedAt: '2026-04-23T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  queueState = {
    items: [],
    threshold: 0.7,
    loading: false,
    error: null,
  };
  remapSpy.mockClear();
  skipSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/ingest/mapping/review']}>
      <MappingReviewPage />
    </MemoryRouter>,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MappingReviewPage', () => {
  test('shows empty state when no items need review', () => {
    renderPage();
    expect(screen.getByTestId('mapping-review-empty')).toBeTruthy();
  });

  test('renders rows with confidence pills + suggested type name', () => {
    queueState.items = [makeItem({ mappingConfidence: 0.42 })];
    renderPage();
    expect(screen.getByTestId('review-row-item-1')).toBeTruthy();
    expect(screen.getByText('conf 42%')).toBeTruthy();
    // Suggested type id resolves to its name from useDocumentTypes mock — the
    // <strong> highlight is the row-level rendering (the dropdown has
    // <option> nodes with the same text, hence the explicit tag check).
    expect(screen.getByRole('strong' as never).textContent).toBe('Invoice');
  });

  test('Accept calls remap with the suggested typeId', async () => {
    queueState.items = [makeItem({ documentTypeId: 'type-invoice' })];
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId('review-accept-item-1'));
    });
    await waitFor(() => expect(remapSpy).toHaveBeenCalledTimes(1));
    expect(remapSpy).toHaveBeenCalledWith('item-1', 'type-invoice');
  });

  test('Re-map flow: pick a different type then click Re-map', async () => {
    queueState.items = [makeItem({ documentTypeId: 'type-invoice' })];
    renderPage();
    await act(async () => {
      fireEvent.change(screen.getByTestId('review-remap-picker-item-1'), {
        target: { value: 'type-contract' },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('review-remap-item-1'));
    });
    expect(remapSpy).toHaveBeenCalledWith('item-1', 'type-contract');
  });

  test('Discard calls skip', async () => {
    queueState.items = [makeItem()];
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId('review-discard-item-1'));
    });
    expect(skipSpy).toHaveBeenCalledWith('item-1');
  });
});
