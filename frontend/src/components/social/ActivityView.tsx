// ActivityView — the pane behind the rail's "Activity" row.
//
// ONE feed, newest first. What is waiting on this person, then what happened
// around them: agent runs blocked on their approval (with the decision on the
// row), calls they missed, their documents and pipelines from the activity
// bus. It sits where a conversation would, because that is what the shelf
// promises — a destination, not a filter — and every row leads somewhere: the
// run, the document, the Calls page, the conversation.
//
// ## Why no day sections
//
// This used to be "Today" / "Yesterday" / … as `InboxSection` lanes. A feed is
// read top to bottom looking for the one thing you missed, and a heading every
// four rows is furniture between you and it — worse on this pane than on an
// inbox, because the pane is narrow and half of it is the conversation split.
// Each row carries its OWN stamp on line one instead (`feedStamp`), which is
// the only time signal a feed needs and the shape Teams' activity list uses.
//
// The builder (`buildActivityFeed`) still groups, because other callers of
// `ActivityInboxDay` may want that; this view flattens what it is handed
// rather than forcing a change on the host. `day.label` and `day.dayKey` are
// deliberately unused here.
//
// ## Why every row is exactly two lines
//
// Uniform row height is what makes a feed scannable, and the content here is
// unbounded — a pasted instruction, a document title somebody wrote a sentence
// into, a display name from an IdP. That contract is not this file's to keep
// any more: the row is `FeedRow` from the library, which types `title` and
// `meta` as `string`, clamps both with `truncate`, and puts the stamp and the
// Approve/Reject pair in flex tracks BESIDE the text rather than under it. A
// third line is not a thing this page can produce, whatever it is handed.
//
// This page used to draw that row by hand, mirroring a private `DigestRow`
// inside the library's ChannelViews. Two copies of a row drift; the row now
// exists once, and the five lists that need it all call it.
//
// ## Why the disc shows the outcome
//
// The disc used to say what KIND a row was, which meant a run that failed and
// a run that finished wore the same green sparkle and differed only by a word
// in the middle of a sentence. For a feed whose subject is "what happened to
// the things you set going", the outcome IS the row. So `item.outcome` — a
// real field off the builder's fold, never a regex over the title — picks the
// disc's tone, its glyph and its accessible name, and the kind is the
// fallback for rows that have no outcome to have.
//
// ## Why approvals are still on top
//
// The list is otherwise chronological, and a decision asked for on Tuesday
// would sit below Wednesday's noise for exactly as long as it takes somebody
// to give up scrolling. They are not a SECTION — same row, same shape, no
// heading — they are simply first, and marked `data-waiting` so a test or an
// e2e script can find them.

import type { ReactNode } from 'react';
import {
  ActivityIcon,
  Button,
  CloseIcon,
  EmptyState,
  FeedRow,
  Inline,
  LockIcon,
  PauseIcon,
  PhoneIcon,
  SparklesIcon,
  Spinner,
  Stack,
  TONE_SOFT,
  formatChatTime,
  fullTimestampLabel,
} from '@connorhoehn/ui-components';
import type {
  ActivityInboxDay, ActivityInboxItem, ActivityInboxKind, ActivityOutcome,
} from './activityFeed';

export type ActivityDecision = 'approve' | 'reject';

export interface ActivityViewProps {
  /** Approvals for the viewer — first in the feed, not a section of their own. */
  waiting?: readonly ActivityInboxItem[];
  /** Grouped by the builder; flattened here into one continuous feed. */
  days: readonly ActivityInboxDay[];
  /** Rows beyond the cap — counted under the feed, not listed. */
  older?: number;
  loading?: boolean;
  error?: string | null;
  /** Follow a row to its source. Receives the row's `href`. */
  onOpen: (href: string) => void;
  /** Decide an approval from its row. Omit to offer the row's link only. */
  onDecide?: (approval: { runId: string; stepId: string; pipelineId: string }, decision: ActivityDecision) => void;
  onRefresh?: () => void;
  /** Injectable clock, so "14:03" vs "Yesterday" is testable. */
  now?: Date;
  className?: string;
  'data-testid'?: string;
}

const cx = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');

/** What a disc says: a word for the reader, a tone and a glyph for the eye. */
interface Face {
  label: string;
  tone: 'warning' | 'info' | 'neutral' | 'success' | 'danger';
  glyph: ReactNode;
}

/**
 * What KIND of thing a row is, when it has no outcome to report.
 *
 * Four kinds is all the data can honestly tell us: `ActivityInboxItem.kind` is
 * the only signal on the item, and the bus event type that produced an
 * `activity` row is already spent on the title phrase by the builder. So a
 * mention and a share both come out as "activity" here; splitting them needs
 * `eventType` carried through `buildActivityFeed`, not a guess at this layer.
 */
const KIND: Record<ActivityInboxKind, Face> = {
  approval: { label: 'Waiting on you', tone: 'warning', glyph: <LockIcon size={13} /> },
  call: { label: 'Missed call', tone: 'info', glyph: <PhoneIcon size={13} /> },
  run: { label: 'Pipeline run', tone: 'neutral', glyph: <SparklesIcon size={13} /> },
  activity: { label: 'Activity', tone: 'neutral', glyph: <ActivityIcon size={13} /> },
};

/**
 * How it WENT — which is the question this feed exists to answer for a run,
 * and which the row used to answer only by the word "failed" sitting in the
 * middle of a sentence, on a disc the same green as a success.
 *
 * Three carriers, deliberately, because any one of them fails somebody:
 *
 *   - the TONE, which is the one a reader takes in without reading;
 *   - the GLYPH, because red and green are the same colour to roughly one man
 *     in twelve, and a ✕ is not a ✦ to anyone;
 *   - the LABEL, which is the disc's accessible name, so a screen reader is
 *     told the outcome whatever the title happens to say. That matters most
 *     for `running`, whose title ("You started a … run") does not carry it.
 *
 * `succeeded` stays quiet on purpose: a feed that shouts about everything
 * going right has nothing left to shout with when something does not.
 */
const OUTCOME: Record<ActivityOutcome, Face> = {
  failed: { label: 'Failed', tone: 'danger', glyph: <CloseIcon size={13} /> },
  cancelled: { label: 'Cancelled', tone: 'neutral', glyph: <PauseIcon size={13} /> },
  succeeded: { label: 'Finished', tone: 'success', glyph: <SparklesIcon size={13} /> },
  // The spinner is decorative: the disc already carries the name, and two
  // labels on one 28px circle is one announcement too many.
  running: { label: 'Still running', tone: 'info', glyph: <Spinner size="sm" decorative /> },
  waiting: { label: 'Waiting on you', tone: 'warning', glyph: <LockIcon size={13} /> },
};

/**
 * The row's own time signal, in the space a feed gives it: a clock time for
 * today, a word for yesterday, a weekday inside the week, a numeric date
 * beyond it. Never a phrase — "3 days ago" costs a reader arithmetic and gets
 * stale in place, and a right-aligned column of them cannot be scanned.
 *
 * `now` is injectable for the same reason `dayLabel`'s is: the whole point of
 * this function is that its answer changes at midnight.
 */
export function feedStamp(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  // Whole local days apart, measured midnight to midnight so a DST shift
  // inside the interval cannot round it off by one.
  const days = Math.round((midnight(now) - midnight(d)) / 86_400_000);
  if (days === 0) return formatChatTime(iso);
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'numeric',
    ...(sameYear ? {} : { year: '2-digit' }),
  });
}

/**
 * Where a row happened, when it carries no `meta` of its own — line two is
 * "where, then what" in Teams, and an empty line two would make every other
 * row a different height. Read off the destination, which is a fact; nothing
 * is invented from the title's prose.
 */
function destinationLabel(href: string | undefined): string | undefined {
  if (!href) return undefined;
  if (href.startsWith('/documents')) return 'Document';
  if (href.startsWith('/pipelines')) return 'Pipeline';
  if (href.startsWith('/social/calls')) return 'Calls';
  if (href.startsWith('/social/chat') || href.startsWith('/chat')) return 'Chat';
  return undefined;
}

function ActivityRow({
  item,
  now,
  onOpen,
  onDecide,
}: {
  item: ActivityInboxItem;
  now?: Date;
  onOpen: (href: string) => void;
  onDecide?: ActivityViewProps['onDecide'];
}) {
  // The outcome, where there is one, outranks the kind: what a person needs
  // off a run row is whether it worked, not that it was a run.
  const face = (item.outcome && OUTCOME[item.outcome]) ?? KIND[item.kind];
  const decide = item.approval && onDecide ? item.approval : null;
  // Line two always says something, so every row is the same height. A row
  // with an outcome falls back to the outcome rather than to its destination:
  // "Failed" beats "Chat" under a failed run that carried no error text.
  const secondary = item.meta ?? (item.outcome ? face.label : destinationLabel(item.href)) ?? face.label;

  return (
    <FeedRow
      data-testid={`activity-row-${item.id}`}
      data-kind={item.kind}
      // The outcome as an attribute, so a test or an e2e script can select the
      // failures without reading colours off a screenshot.
      data-outcome={item.outcome}
      // Set from the item, not from `onDecide`: a row IS a decision whether or
      // not this host is able to take it.
      data-waiting={item.approval ? 'true' : undefined}
      unread={item.unread}
      // The disc is the app's business, not the library's: `ActivityOutcome`
      // is a pipeline vocabulary off `activityFeed`, and a library prop that
      // took one could not type it. So it goes through `leading`, which
      // FeedRow renders OUTSIDE the jump — a link's accessible name replaces
      // its contents, and "Failed" nested in the button would be eaten by
      // "Open: …". As a sibling it is announced as part of the row, which is
      // the one place the outcome is guaranteed to be said: the titles of
      // `running` rows do not say it.
      leading={
        <span
          role="img"
          aria-label={face.label}
          title={face.label}
          data-testid={`activity-face-${item.id}`}
          className={cx('grid h-7 w-7 place-items-center rounded-full', TONE_SOFT[face.tone])}
        >
          {face.glyph}
        </span>
      }
      title={item.title}
      timestamp={feedStamp(item.timestamp, now)}
      timestampIso={item.timestamp}
      // The stamp is abbreviated by design; the full instant stays one hover
      // away rather than being lost.
      timestampTitle={fullTimestampLabel(item.timestamp)}
      meta={secondary}
      // The producer's error message read as ordinary metadata when it was the
      // same grey as "Document agent edit · asked by Bob". It is the one line
      // on a failed row that says what went wrong.
      metaTone={item.outcome === 'failed' ? 'danger' : undefined}
      // The row is the link. A separate "Open" button costs a third control
      // per row and the width that keeps line one readable — but the
      // accessible name it had is kept here, so anything keyed on
      // "Open: <title>" still finds it.
      onJump={item.href ? () => onOpen(item.href!) : undefined}
      jumpLabel={`Open: ${item.title}`}
      actions={
        decide && (
          <>
            <Button
              variant="primary"
              size="sm"
              aria-label={`Approve: ${item.title}`}
              data-testid={`activity-approve-${decide.runId}`}
              onClick={() => onDecide!(decide, 'approve')}
            >
              Approve
            </Button>
            <Button
              variant="danger"
              size="sm"
              aria-label={`Reject: ${item.title}`}
              data-testid={`activity-reject-${decide.runId}`}
              onClick={() => onDecide!(decide, 'reject')}
            >
              Reject
            </Button>
          </>
        )
      }
    />
  );
}

export function ActivityView({
  waiting = [],
  days,
  older = 0,
  loading = false,
  error,
  onOpen,
  onDecide,
  onRefresh,
  now,
  className,
  'data-testid': testId = 'activity-view',
}: ActivityViewProps) {
  // One list: decisions first, then everything else in the order the builder
  // already sorted it (newest first).
  const rows: ActivityInboxItem[] = [...waiting, ...days.flatMap((d) => d.items)];

  return (
    <section
      data-testid={testId}
      aria-label="Activity"
      className={cx('min-h-0 flex-1 overflow-y-auto', className)}
    >
      <Stack gap="sm" className="px-3 py-3">
        <Inline gap="sm" align="center">
          <h2 className="m-0 text-[15px] font-semibold text-text-primary">Activity</h2>
          <span className="flex-1" />
          {onRefresh && (
            <Button variant="ghost" size="sm" onClick={onRefresh} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh'}
            </Button>
          )}
        </Inline>

        {error && (
          <p role="alert" className="m-0 text-xs text-danger-fg">
            Couldn’t load your missed calls — {error}
          </p>
        )}

        {rows.length === 0 ? (
          <EmptyState
            size="sm"
            icon="⚡"
            title={loading ? 'Loading activity…' : 'Nothing yet'}
            body={
              loading
                ? undefined
                : 'Approvals waiting on you, calls you missed, and what happens in your documents and pipelines land here.'
            }
            testId={`${testId}-empty`}
          />
        ) : (
          <>
            <ul data-testid={`${testId}-feed`} className="m-0 flex list-none flex-col gap-0.5 p-0">
              {rows.map((item) => (
                <ActivityRow key={item.id} item={item} now={now} onOpen={onOpen} onDecide={onDecide} />
              ))}
            </ul>
            {older > 0 && (
              // The horizon, said once under the feed. It used to hang off the
              // last day's footer, and the last day is gone.
              <p data-testid={`${testId}-older`} className="m-0 px-2 text-[11px] text-text-tertiary">
                {older} older {older === 1 ? 'item' : 'items'} not shown
              </p>
            )}
          </>
        )}
      </Stack>
    </section>
  );
}

export default ActivityView;
