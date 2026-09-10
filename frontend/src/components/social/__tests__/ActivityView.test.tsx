// The Activity pane: days as sections, rows that lead somewhere, and honest
// empty/loading states.

import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityView } from '../ActivityView';
import type { ActivityInboxDay } from '../activityFeed';

afterEach(cleanup);

const waiting = [
  {
    id: 'approval:r1:approve', kind: 'approval' as const, timestamp: '2026-09-10T12:00:00Z',
    title: 'Waiting for your approval: /doc delete the second paragraph', meta: 'Document agent edit · asked by Bob',
    href: '/pipelines/p/runs/r1', unread: true, approval: { runId: 'r1', stepId: 'approve', pipelineId: 'p' },
  },
];

const days: ActivityInboxDay[] = [
  {
    dayKey: '2026-09-10',
    label: 'Today',
    items: [
      {
        id: 'event:e1', kind: 'activity', timestamp: '2026-09-10T10:00:00Z',
        title: 'Bob Martinez commented in "Launch plan"', href: '/documents/doc-1', unread: false,
      },
    ],
  },
  {
    dayKey: '2026-09-09',
    label: 'Yesterday',
    items: [
      { id: 'event:e2', kind: 'activity', timestamp: '2026-09-09T09:00:00Z', title: 'You followed Bob', unread: false },
    ],
  },
];

describe('ActivityView', () => {
  it('groups rows under one section per day, newest first', () => {
    render(<ActivityView waiting={waiting} days={days} onOpen={vi.fn()} />);
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['Waiting on you', 'Today', 'Yesterday']);
    expect(screen.getByTestId('activity-view-waiting')).toHaveTextContent('/doc delete the second paragraph');
  });

  it('opens a row at its source and offers no Open for a row with none', () => {
    const onOpen = vi.fn();
    render(<ActivityView waiting={waiting} days={days} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: /Open: Waiting for your approval/ }));
    expect(onOpen).toHaveBeenCalledWith('/pipelines/p/runs/r1');
    expect(screen.queryByRole('button', { name: /Open: You followed Bob/ })).toBeNull();
  });

  it('decides an approval from its row, and offers no decision when the host cannot take one', () => {
    const onDecide = vi.fn();
    const { rerender } = render(<ActivityView waiting={waiting} days={[]} onOpen={vi.fn()} onDecide={onDecide} />);
    fireEvent.click(screen.getByTestId('activity-approve-r1'));
    expect(onDecide).toHaveBeenCalledWith({ runId: 'r1', stepId: 'approve', pipelineId: 'p' }, 'approve');
    fireEvent.click(screen.getByTestId('activity-reject-r1'));
    expect(onDecide).toHaveBeenLastCalledWith({ runId: 'r1', stepId: 'approve', pipelineId: 'p' }, 'reject');
    rerender(<ActivityView waiting={waiting} days={[]} onOpen={vi.fn()} />);
    expect(screen.queryByTestId('activity-approve-r1')).toBeNull();
  });

  it('says what will land here when nothing has, and that it is loading while it is', () => {
    const { rerender } = render(<ActivityView days={[]} loading onOpen={vi.fn()} />);
    expect(screen.getByTestId('activity-view-empty')).toHaveTextContent(/Loading activity/);
    rerender(<ActivityView days={[]} onOpen={vi.fn()} />);
    expect(screen.getByTestId('activity-view-empty')).toHaveTextContent(/Approvals waiting on you/);
  });

  it('counts the rows beyond the cap in the last day, and reports a call-log failure', () => {
    render(<ActivityView days={days} older={7} error="Could not load calls (503)" onOpen={vi.fn()} />);
    expect(screen.getByTestId('activity-view-day-2026-09-09')).toHaveTextContent('7 older items not shown');
    expect(screen.getByTestId('activity-view-day-2026-09-10')).not.toHaveTextContent('older items');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load calls (503)');
  });
});
