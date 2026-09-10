// ActivityView — the pane behind the rail's "Activity" row.
//
// What is waiting on this person, then what happened around them, grouped by
// day: agent runs blocked on their approval (with the decision on the row),
// calls they missed, their documents and pipelines from the activity bus. It
// sits where a conversation would, because that is what the shelf promises —
// a destination, not a filter — and every row leads somewhere: the run, the
// document, the Calls page, the conversation.
//
// Built from ui-components' inbox composites: one `InboxSection` for the
// approvals, one per day for the rest, an `InboxSectionRow` per item — the
// same row grammar as /documents/inbox so a person who has seen one has seen
// both.

import {
  Button, Chip, EmptyState, InboxSection, InboxSectionRow, Inline, MetaLine, Stack,
} from '@connorhoehn/ui-components';
import { relativeTime } from '../pipelines/utils/formatTime';
import type { ActivityInboxDay, ActivityInboxItem, ActivityInboxKind } from './activityFeed';

export type ActivityDecision = 'approve' | 'reject';

export interface ActivityViewProps {
  /** Approvals for the viewer — pinned above the days. */
  waiting?: readonly ActivityInboxItem[];
  days: readonly ActivityInboxDay[];
  /** Rows beyond the cap — said in the last day's footer, not listed. */
  older?: number;
  loading?: boolean;
  error?: string | null;
  /** Follow a row to its source. Receives the row's `href`. */
  onOpen: (href: string) => void;
  /** Decide an approval from its row. Omit to offer Open only. */
  onDecide?: (approval: { runId: string; stepId: string; pipelineId: string }, decision: ActivityDecision) => void;
  onRefresh?: () => void;
  className?: string;
  'data-testid'?: string;
}

const KIND: Record<ActivityInboxKind, { label: string; tone: 'warning' | 'info' | 'neutral' | 'success' }> = {
  approval: { label: 'approval', tone: 'warning' },
  call: { label: 'missed call', tone: 'info' },
  run: { label: 'run', tone: 'success' },
  activity: { label: 'activity', tone: 'neutral' },
};

function ActivityRow({
  item,
  onOpen,
  onDecide,
}: {
  item: ActivityInboxItem;
  onOpen: (href: string) => void;
  onDecide?: ActivityViewProps['onDecide'];
}) {
  const kind = KIND[item.kind];
  const decide = item.approval && onDecide ? item.approval : null;
  return (
    <InboxSectionRow data-testid={`activity-row-${item.id}`} data-kind={item.kind}>
      <Stack gap="xs">
        <Inline gap="sm" align="center" wrap>
          <Chip tone={kind.tone} size="xs" uppercase dot={item.unread ? 'pulse' : undefined}>
            {kind.label}
          </Chip>
          <span className="flex-1" />
          <MetaLine items={[relativeTime(item.timestamp)]} />
        </Inline>
        <Inline gap="sm" align="center" wrap>
          <span className="min-w-0 flex-1">
            <p className="m-0 text-[13.5px] font-medium leading-snug text-text-primary">{item.title}</p>
            {item.meta && (
              <p className="m-0 text-[12px] leading-snug text-text-secondary">{item.meta}</p>
            )}
          </span>
          {decide && (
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
          )}
          {item.href && (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Open: ${item.title}`}
              onClick={() => onOpen(item.href!)}
            >
              Open
            </Button>
          )}
        </Inline>
      </Stack>
    </InboxSectionRow>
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
  className,
  'data-testid': testId = 'activity-view',
}: ActivityViewProps) {
  const total = waiting.length + days.reduce((n, d) => n + d.items.length, 0);

  return (
    <section
      data-testid={testId}
      aria-label="Activity"
      className={['min-h-0 flex-1 overflow-y-auto', className].filter(Boolean).join(' ')}
    >
      <Stack gap="md" className="px-4 py-4">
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

        {total === 0 ? (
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
            {waiting.length > 0 && (
              <InboxSection
                title="Waiting on you"
                count={waiting.length}
                countTone="warning"
                hint="newest first"
                headingLevel={3}
                data-testid={`${testId}-waiting`}
              >
                {waiting.map((item) => (
                  <ActivityRow key={item.id} item={item} onOpen={onOpen} onDecide={onDecide} />
                ))}
              </InboxSection>
            )}
            {days.map((day, i) => (
              <InboxSection
                key={day.dayKey}
                title={day.label}
                count={day.items.length}
                headingLevel={3}
                data-testid={`${testId}-day-${day.dayKey}`}
                footer={
                  i === days.length - 1 && older > 0
                    ? `${older} older ${older === 1 ? 'item' : 'items'} not shown`
                    : undefined
                }
              >
                {day.items.map((item) => (
                  <ActivityRow key={item.id} item={item} onOpen={onOpen} />
                ))}
              </InboxSection>
            ))}
          </>
        )}
      </Stack>
    </section>
  );
}

export default ActivityView;
