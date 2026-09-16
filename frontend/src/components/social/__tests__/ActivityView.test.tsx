// The Activity pane: one feed with no day headings, rows that lead somewhere
// and never wrap past two lines, and honest empty/loading states.

import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityView, feedStamp } from '../ActivityView';
import type { ActivityInboxDay } from '../activityFeed';

afterEach(cleanup);

// Fixed clock: every stamp assertion below is relative to this instant, and a
// feed's whole job is to say what time it is.
const now = new Date('2026-09-10T18:00:00Z');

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

/** The two text lines of a row, in order. */
const linesOf = (row: HTMLElement) => Array.from(row.querySelectorAll('[data-line]'));

/** Two runs of the same pipeline that went differently. */
const runs: ActivityInboxDay[] = [
  {
    dayKey: '2026-09-10',
    label: 'Today',
    items: [
      {
        id: 'run:bad', kind: 'run', outcome: 'failed', timestamp: '2026-09-10T11:00:00Z',
        title: 'Your Document agent edit run failed', meta: 'TypeError: cannot read properties of undefined',
        href: '/social/chat?panel=run:p:bad', unread: false,
      },
      {
        id: 'run:good', kind: 'run', outcome: 'succeeded', timestamp: '2026-09-10T10:30:00Z',
        title: 'Your Recording finalize run finished in 5s',
        href: '/social/chat?panel=run:p:good', unread: false,
      },
      {
        id: 'run:going', kind: 'run', outcome: 'running', timestamp: '2026-09-10T10:20:00Z',
        title: 'You started a Recording finalize run',
        href: '/social/chat?panel=run:p:going', unread: false,
      },
    ],
  },
];

describe('ActivityView', () => {
  it('reads as one feed: no day headings, decisions first, then newest first', () => {
    render(<ActivityView waiting={waiting} days={days} now={now} onOpen={vi.fn()} />);

    // "Today"/"Yesterday" were section headings. The feed has one heading: its own.
    expect(screen.queryByRole('heading', { name: /Today|Yesterday/ })).toBeNull();
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Activity']);

    const rows = within(screen.getByTestId('activity-view-feed')).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      'activity-row-approval:r1:approve',
      'activity-row-event:e1',
      'activity-row-event:e2',
    ]);
    expect(rows[0]).toHaveAttribute('data-waiting', 'true');
  });

  it('gives each row its own stamp instead of a day section', () => {
    render(<ActivityView waiting={waiting} days={days} now={now} onOpen={vi.fn()} />);
    const stamp = (testId: string) =>
      screen.getByTestId(testId).querySelector('time')?.textContent;
    // Today → a clock time; the day before → the word.
    expect(stamp('activity-row-event:e1')).toMatch(/^\d{1,2}:\d{2}$/);
    expect(stamp('activity-row-event:e2')).toBe('Yesterday');
    // Inside the week it is a weekday; beyond it, a date. Never "3 days ago".
    expect(feedStamp('2026-09-07T09:00:00Z', now)).toMatch(/^[A-Z][a-z]{2}$/);
    expect(feedStamp('2026-08-01T09:00:00Z', now)).toMatch(/\d/);
    expect(feedStamp('not-a-date', now)).toBe('');
  });

  it('keeps every row to two lines, however long its content is', () => {
    const long = 'x'.repeat(400);
    render(
      <ActivityView
        waiting={[{ ...waiting[0], title: `Waiting for your approval: ${long}`, meta: long }]}
        days={[{
          dayKey: '2026-09-10',
          label: 'Today',
          items: [{ id: 'event:long', kind: 'activity', timestamp: '2026-09-10T10:00:00Z', title: long, href: '/documents/d', unread: false }],
        }]}
        now={now}
        onDecide={vi.fn()}
        onOpen={vi.fn()}
      />,
    );

    for (const row of within(screen.getByTestId('activity-view-feed')).getAllByRole('listitem')) {
      const lines = linesOf(row);
      // Two lines, no more: a third `data-line` — or content that escaped the
      // clamped lines into the row itself — is the failure this guards.
      expect(lines).toHaveLength(2);
      for (const line of lines) {
        // `truncate` is white-space:nowrap + ellipsis. jsdom computes no
        // layout, so the declaration IS the observable contract: drop it and a
        // 400-character title wraps to a third, fourth, fifth line.
        expect(line.className).toContain('truncate');
        // Truncation hides text; it must not lose it.
        expect(line).toHaveAttribute('title', line.textContent);
      }
      // Everything the row says lives in those two lines, the stamp and the
      // controls — and the controls are siblings of the text, which is why a
      // decision costs the row width rather than a third line. Stray text
      // anywhere else in the row is a line nobody clamped.
      const spoken = [
        ...lines.map((l) => l.textContent ?? ''),
        row.querySelector('time')?.textContent ?? '',
        ...Array.from(row.querySelectorAll('button')).map((b) => b.textContent ?? ''),
      ];
      const leftOver = spoken.reduce((text, part) => text.replace(part, ''), row.textContent ?? '');
      expect(leftOver).toBe('');
    }
  });

  it('marks a run that failed, leaves one that worked quiet, and says which is which out loud', () => {
    render(<ActivityView days={runs} now={now} onOpen={vi.fn()} />);

    // The failure is named, not merely coloured — this is what a reader who
    // cannot tell red from green (and every screen reader) goes on.
    expect(within(screen.getByTestId('activity-row-run:bad')).getByRole('img')).toHaveAccessibleName('Failed');
    expect(within(screen.getByTestId('activity-row-run:good')).getByRole('img')).toHaveAccessibleName('Finished');
    // A run still going says so, even though its title only says it started.
    expect(within(screen.getByTestId('activity-row-run:going')).getByRole('img')).toHaveAccessibleName('Still running');

    // …and the glyph differs too, so the three are not one shape in three
    // colours. (Tone lives on the disc as the library's own token classes.)
    const disc = (id: string) => screen.getByTestId(`activity-row-${id}`).querySelector('[role="img"]')!;
    const shapes = ['run:bad', 'run:good', 'run:going'].map((id) => disc(id).innerHTML);
    expect(new Set(shapes).size).toBe(3);
    expect(disc('run:bad').className).toContain('danger');
    expect(disc('run:good').className).not.toContain('danger');

    // The outcome is on the row itself, so a failure can be selected without
    // reading a colour off a screenshot.
    expect(screen.getByTestId('activity-row-run:bad')).toHaveAttribute('data-outcome', 'failed');
    expect(screen.getByTestId('activity-row-run:good')).toHaveAttribute('data-outcome', 'succeeded');
  });

  it('keeps the failure indicator inside two lines, error text and all', () => {
    render(
      <ActivityView
        days={[{
          ...runs[0],
          items: [{ ...runs[0].items[0], meta: 'TypeError: '.repeat(60) }],
        }]}
        now={now}
        onOpen={vi.fn()}
      />,
    );
    const row = screen.getByTestId('activity-row-run:bad');
    expect(linesOf(row)).toHaveLength(2);
    // The disc sits beside the lines, not on one of them: an indicator that
    // took a line of its own would be the third line.
    expect(row.querySelector('[role="img"]')?.textContent).toBe('');
    for (const line of linesOf(row)) expect(line.className).toContain('truncate');
  });

  // The disc's whole job is to say "Failed" out loud. Inside the row's link it
  // would be silent: a link's accessible name REPLACES its contents, so
  // "Open: Your Document agent edit run failed" would be all a screen reader
  // ever heard. FeedRow renders `leading` as a sibling; this is the assertion
  // that catches it if that ever changes.
  it('keeps the outcome disc outside the row link, where its label survives', () => {
    render(<ActivityView days={runs} now={now} onOpen={vi.fn()} />);
    const row = screen.getByTestId('activity-row-run:bad');
    expect(within(row).getByRole('button', { name: /^Open: / })).not.toContainElement(
      row.querySelector('[role="img"]'),
    );
  });

  it('opens a row at its source and offers no link for a row with none', () => {
    const onOpen = vi.fn();
    render(<ActivityView waiting={waiting} days={days} now={now} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: /Open: Waiting for your approval/ }));
    expect(onOpen).toHaveBeenCalledWith('/pipelines/p/runs/r1');
    expect(screen.queryByRole('button', { name: /Open: You followed Bob/ })).toBeNull();
  });

  it('decides an approval from its row, and offers no decision when the host cannot take one', () => {
    const onDecide = vi.fn();
    const { rerender } = render(<ActivityView waiting={waiting} days={[]} now={now} onOpen={vi.fn()} onDecide={onDecide} />);
    fireEvent.click(screen.getByTestId('activity-approve-r1'));
    expect(onDecide).toHaveBeenCalledWith({ runId: 'r1', stepId: 'approve', pipelineId: 'p' }, 'approve');
    fireEvent.click(screen.getByTestId('activity-reject-r1'));
    expect(onDecide).toHaveBeenLastCalledWith({ runId: 'r1', stepId: 'approve', pipelineId: 'p' }, 'reject');
    // No decision to take, but the row is still there and still leads to the run.
    rerender(<ActivityView waiting={waiting} days={[]} now={now} onOpen={vi.fn()} />);
    expect(screen.queryByTestId('activity-approve-r1')).toBeNull();
    expect(screen.getByTestId('activity-row-approval:r1:approve')).toHaveAttribute('data-waiting', 'true');
  });

  it('says what will land here when nothing has, and that it is loading while it is', () => {
    const { rerender } = render(<ActivityView days={[]} loading onOpen={vi.fn()} />);
    expect(screen.getByTestId('activity-view-empty')).toHaveTextContent(/Loading activity/);
    rerender(<ActivityView days={[]} onOpen={vi.fn()} />);
    expect(screen.getByTestId('activity-view-empty')).toHaveTextContent(/Approvals waiting on you/);
  });

  it('counts the rows beyond the cap under the feed, and reports a call-log failure', () => {
    render(<ActivityView days={days} older={7} now={now} error="Could not load calls (503)" onOpen={vi.fn()} />);
    expect(screen.getByTestId('activity-view-older')).toHaveTextContent('7 older items not shown');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load calls (503)');
  });
});
