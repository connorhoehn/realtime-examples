// frontend/src/components/ingest/__tests__/IngestItemDrawer.test.tsx
//
// Coverage for IngestItemDrawer's status-timeline live-update + retry/skip
// row actions (hub#2186 acceptance criteria 4 + 5).

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { IngestItem, IngestItemStatus } from '../../../types/ingest';

// ---------------------------------------------------------------------------
// Mocks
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

let progressEvents: Array<Record<string, unknown>> = [];
vi.mock('../../../hooks/useIngestProgress', () => ({
  useIngestProgress: () => ({
    events: progressEvents,
    activeSyncs: new Map(),
    clearEvents: vi.fn(),
  }),
}));

import IngestItemDrawer from '../IngestItemDrawer';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const baseItem: IngestItem = {
  itemId: 'item-1',
  sourceId: 'src-1',
  sourcePath: '/tmp/x.json',
  status: 'mapping',
  documentTypeId: null,
  documentId: null,
  pipelineRunId: null,
  mappingMethod: null,
  mappingConfidence: null,
  attempts: 0,
  error: null,
  createdAt: '2026-04-23T00:00:00.000Z',
  updatedAt: '2026-04-23T00:00:00.000Z',
};

beforeEach(() => {
  progressEvents = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

function makeItem(status: IngestItemStatus): IngestItem {
  return { ...baseItem, status };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('IngestItemDrawer — retry/skip row actions', () => {
  test('Retry button calls onRetry with itemId then closes the drawer', async () => {
    const onRetry = vi.fn(async () => {});
    const onSkip = vi.fn();
    const onClose = vi.fn();
    render(
      <IngestItemDrawer
        item={makeItem('failed')}
        onClose={onClose}
        onRetry={onRetry}
        onSkip={onSkip}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('item-retry-btn'));
    });
    expect(onRetry).toHaveBeenCalledWith('item-1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('Skip button calls onSkip with itemId then closes the drawer', async () => {
    const onRetry = vi.fn();
    const onSkip = vi.fn(async () => {});
    const onClose = vi.fn();
    render(
      <IngestItemDrawer
        item={makeItem('mapping')}
        onClose={onClose}
        onRetry={onRetry}
        onSkip={onSkip}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('item-discard-btn'));
    });
    expect(onSkip).toHaveBeenCalledWith('item-1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('IngestItemDrawer — status timeline live update via useIngestProgress', () => {
  test('renders per-step timestamps from matching item.status events', () => {
    progressEvents = [
      {
        type: 'item.status',
        ingestId: 'item-1',
        status: 'mapping',
        timestamp: '2026-04-23T01:00:00.000Z',
      },
      {
        type: 'item.status',
        ingestId: 'item-1',
        status: 'materializing',
        timestamp: '2026-04-23T01:01:00.000Z',
      },
      {
        // Different item — should be filtered out.
        type: 'item.status',
        ingestId: 'item-OTHER',
        status: 'done',
        timestamp: '2026-04-23T01:99:00.000Z',
      },
    ];
    render(
      <IngestItemDrawer
        item={makeItem('materializing')}
        onClose={vi.fn()}
        onRetry={vi.fn(async () => {})}
        onSkip={vi.fn(async () => {})}
      />,
    );

    // Mapping step has its own event timestamp now.
    expect(screen.getByTestId('timeline-meta-mapping')).toBeTruthy();
    // Current step (materializing) has a meta either from event or "in progress".
    expect(screen.getByTestId('timeline-meta-materializing')).toBeTruthy();
    // No event for queued / triggering / done — those rows have no meta.
    expect(screen.queryByTestId('timeline-meta-queued')).toBeNull();
    expect(screen.queryByTestId('timeline-meta-triggering')).toBeNull();
    expect(screen.queryByTestId('timeline-meta-done')).toBeNull();
  });

  test('item.failed event populates the failed-row timestamp', () => {
    progressEvents = [
      {
        type: 'item.failed',
        ingestId: 'item-1',
        error: 'boom',
        retriable: true,
        timestamp: '2026-04-23T02:00:00.000Z',
      },
    ];
    render(
      <IngestItemDrawer
        item={makeItem('failed')}
        onClose={vi.fn()}
        onRetry={vi.fn(async () => {})}
        onSkip={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByTestId('timeline-meta-failed')).toBeTruthy();
  });

  test('item.materialized event sets done step timestamp', () => {
    progressEvents = [
      {
        type: 'item.materialized',
        ingestId: 'item-1',
        documentId: 'doc-1',
        timestamp: '2026-04-23T03:00:00.000Z',
      },
    ];
    render(
      <IngestItemDrawer
        item={makeItem('done')}
        onClose={vi.fn()}
        onRetry={vi.fn(async () => {})}
        onSkip={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByTestId('timeline-meta-done')).toBeTruthy();
  });
});
