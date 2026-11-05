// `/documents/inbox` — everything waiting on me, across every document.
//
// ===========================================================================
// Why a route, and not an extension of My Items or a sidebar panel
// ===========================================================================
//
// Three places this could have gone, and two of them are structurally wrong:
//
//   My Items (`MyMentionsPanel`) is a margin panel on an OPEN document. It is
//   handed that document's `sections` and `comments` and can see nothing else.
//   Making it cross-document would mean the margin of document A listing work
//   in documents B and C — and, worse, that the only way to discover work in C
//   is to already have A open. That is the problem, not the fix. It stays what
//   it is: the answer to "what in THIS page concerns me", and it is the right
//   answer to that question.
//
//   The sidebar ACTIVITY section is a firehose of everything everyone did. It
//   is glanceable and it is not a queue: nothing in it is addressed to you,
//   nothing is retired by acting, and it is owned by the layout.
//
//   A route is addressable. A room notice can link to it, a person can
//   bookmark it, and it survives having no document open — which is exactly
//   the state somebody is in when they sit down and ask "what needs me".
//
// The precedent is already in this app and it is close to exact:
// `/pipelines/approvals` is a cross-pipeline queue of runs blocked on a human,
// on its own route, with a count badge in the section sub-nav. A document
// decision blocking a person is the same shape of thing, and it belongs in the
// same shape of place.
//
// ===========================================================================
// Two lanes because there are two kinds of waiting
// ===========================================================================
//
// DECISIONS lead, because something is stopped behind them and the cost of
// them sitting here is paid continuously by somebody who is not the reader.
// TASKS follow, because a task is a commitment whose clock belongs to its own
// owner. MENTIONS are last: they are FYI with a person attached, not work.
// The argument in full is in `inboxModel`'s header; the ordering here is that
// argument made visible.
//
// Within decisions, the two askers get different cards on purpose:
//
//   An AGENT's question renders as `ConsultCard`, whose copy was written for
//   exactly this ("agent waiting", "Expired unanswered — the agent stopped
//   waiting"). Its composer is FREE PROSE and appears only when the decision
//   carries a live write path — which today means one reached through its
//   mirror row (`decisionFromHitlItem`). A callout known only from a document
//   body still gets no composer and a link instead: nothing outside an open
//   editor can write a Y.Doc, and a composer that swallows an answer is worse
//   than no composer.
//
//   The composer is prose and never a row of named buttons even where the
//   callout declared some, because the row does not carry them. See the note
//   on `onAnswer` in `AgentDecisionCard`.
//
//   A PERSON's request renders with the two verdicts the endpoint actually
//   accepts, and those verdicts are delivered by a real PATCH. Reusing the
//   agent card here would be wrong twice over: it would say "agent waiting"
//   about a colleague, and its free-prose composer does not match a decision
//   whose answer is one of two named states.

import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  Avatar,
  Banner,
  Button,
  Chip,
  ConsultCard,
  Inline,
  InlineAlert,
  LiveRegion,
  MetaLine,
  PageHeader,
  SectionLabel,
  SegmentedControl,
  Stack,
  Textarea,
} from '@connorhoehn/ui-components/shared';
import { InboxSection, InboxSectionRow } from '@connorhoehn/ui-components/shared';

import {
  useInboxItems,
  type MacroCalloutInput,
  type WriteOutcome,
} from '../../hooks/useInboxItems';
import type { ActivityEvent } from '../../hooks/useActivityBus';
import { useCarryDevIdentity } from '../../utils/devIdentityLink';
import {
  decisionStaleness,
  MENTION_HORIZON_NOTE,
  type DecisionStaleness,
  type InboxDecision,
  type InboxMention,
  type InboxTask,
} from './inboxModel';

// ---------------------------------------------------------------------------
// Small shared bits
// ---------------------------------------------------------------------------

/** A document's name, or an honest placeholder — never a raw uuid at a reader. */
function docName(title: string): string {
  return title.trim() || 'a document';
}

function relativeTime(iso: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then) || then <= 0) return '';
  const seconds = Math.floor((Date.now() - then) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * How the clock reads on a decision.
 *
 * `overdue` and `expired` deliberately say different things: one means you are
 * late and the answer is still wanted, the other means nobody is waiting any
 * more. Collapsing them into one red chip would tell somebody to hurry up
 * about a question that no longer has an answer worth giving.
 */
const STALENESS_CHIP: Record<
  Exclude<DecisionStaleness, 'none'>,
  { label: string; tone: 'danger' | 'warning' | 'neutral' }
> = {
  overdue: { label: 'overdue', tone: 'danger' },
  'due-soon': { label: 'due soon', tone: 'warning' },
  expired: { label: 'expired', tone: 'neutral' },
};

function StalenessChip({ decision }: { decision: InboxDecision }) {
  const staleness = decisionStaleness(decision);
  if (staleness === 'none') return null;
  const chip = STALENESS_CHIP[staleness];
  return <Chip tone={chip.tone} size="xs" uppercase>{chip.label}</Chip>;
}

// ---------------------------------------------------------------------------
// Rows. Each is an `InboxSectionRow` — the lane draws the frame and the rule
// between rows, so none of these carries a card of its own. A card inside a
// card is the shape this replaced.
// ---------------------------------------------------------------------------

function PersonDecisionCard({
  decision,
  onOpen,
  onAnswer,
}: {
  decision: InboxDecision;
  onOpen: () => void;
  onAnswer: (choiceId: string, comment: string) => Promise<WriteOutcome>;
}) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const where = docName(decision.documentTitle);

  const answer = async (choiceId: string) => {
    if (busy) return; // `aria-disabled` does not stop a click. This does.
    setBusy(choiceId);
    setFailure(null);
    const outcome = await onAnswer(choiceId, comment);
    setBusy(null);
    if (!outcome.ok) setFailure(outcome.message ?? 'Could not record the answer.');
  };

  return (
    <InboxSectionRow
      data-testid={`inbox-decision-${decision.id}`}
      role="group"
      aria-label={`Decision from ${decision.askedByName} in ${where}: ${decision.question}`}
      aria-busy={busy !== null}
    >
      <Stack gap="sm">
        <Inline gap="sm" align="center" wrap>
          {decision.blocking ? (
            <Chip tone="warning" size="xs" dot="pulse" uppercase>
              blocking
            </Chip>
          ) : (
            <Chip tone="neutral" size="xs" uppercase>advisory</Chip>
          )}
          <StalenessChip decision={decision} />
          <Chip tone="neutral" size="xs" mono>{where}</Chip>
          <span className="flex-1" />
          <MetaLine items={[relativeTime(decision.createdAt)]} />
        </Inline>

        <p className="m-0 text-[13.5px] font-medium text-text-primary leading-snug">
          {decision.question}
        </p>

        <Inline gap="xs" align="center">
          <Avatar name={decision.askedByName} size={18} />
          <MetaLine
            items={[
              `${decision.askedByName} asked`,
              decision.blocking ? `blocks ${decision.blockingWhat}` : null,
            ]}
          />
        </Inline>

        {failure && <InlineAlert tone="error">{failure}</InlineAlert>}

        {/* A placeholder is not a label: it vanishes the moment you type, and
            several of these composers can be on screen at once. Without the
            aria-label a screen reader announced "edit text, blank" and gave no
            clue which decision the box belonged to. */}
        <Textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          aria-label={`Comment on ${where}: ${decision.question}`}
          placeholder="Add a comment (optional)"
          rows={2}
          readOnly={busy !== null}
        />

        {/* Every one of these labels DEPENDS on the visible text being a
            prefix of the accessible name. A list has a dozen buttons all
            reading "Open document", so the name has to say which — but a name
            that replaced the visible words ("Open Q3 Plan") would break voice
            control, where the user says what they can see. Prefix, never
            substitute. */}
        <Inline gap="sm" align="center" justify="between" wrap>
          <Button variant="secondary" size="sm" aria-label={`Open document: ${where}`} onClick={onOpen}>
            Open document
          </Button>
          <Inline gap="sm" align="center">
            {decision.choices.map((choice) => (
              <Button
                key={choice.id}
                size="sm"
                variant={choice.tone === 'danger' ? 'danger' : choice.tone === 'primary' ? 'primary' : 'secondary'}
                aria-disabled={busy !== null}
                className={busy !== null ? 'opacity-50' : undefined}
                onClick={() => void answer(choice.id)}
              >
                {busy === choice.id ? 'Sending…' : choice.label}
              </Button>
            ))}
          </Inline>
        </Inline>
      </Stack>
    </InboxSectionRow>
  );
}

function AgentDecisionCard({
  decision,
  onOpen,
  onAnswer,
}: {
  decision: InboxDecision;
  onOpen: () => void;
  /**
   * Present only for a callout with a live write path — which today means one
   * reached through its mirror row. Absent draws no composer at all.
   */
  onAnswer?: (answer: string) => Promise<WriteOutcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const staleness = decisionStaleness(decision);
  const where = docName(decision.documentTitle);

  const answer = decision.answerable && onAnswer
    ? async (text: string) => {
        if (busy) return;
        setBusy(true);
        setFailure(null);
        const outcome = await onAnswer(text);
        setBusy(false);
        if (!outcome.ok) setFailure(outcome.message ?? 'Could not record the answer.');
      }
    : undefined;

  return (
    <InboxSectionRow
      role="group"
      aria-label={`Agent question in ${where}: ${decision.question}`}
      aria-busy={busy}
    >
      <Stack gap="xs">
        {/*
          `flush`: the lane supplies the frame. The link to the source rides
          in the card's own footer — beside "Send answer" when there is a
          composer, on its own row when there is not — rather than floating
          under the card at the right, which is where it sat when a pending,
          unanswerable consult dropped its footer (fixed in uic).
        */}
        <ConsultCard
          data-testid={`inbox-callout-${decision.id}`}
          flush
          question={decision.question}
          context={decision.context}
          origin={[where]}
          askedAt={relativeTime(decision.createdAt)}
          status={staleness === 'expired' ? 'expired' : 'pending'}
          busy={busy}
          {...(answer ? { onAnswer: (text: string) => void answer(text) } : {})}
          footer={
            <Button
              variant="secondary"
              size="sm"
              aria-label={
                answer ? `Open the callout in document: ${where}` : `Answer in document: ${where}`
              }
              onClick={onOpen}
            >
              {answer ? 'Open the callout' : 'Answer in document'}
            </Button>
          }
        />
        {failure && <InlineAlert tone="error">{failure}</InlineAlert>}
      </Stack>
    </InboxSectionRow>
  );
}

function TaskCard({
  task,
  onOpen,
  onAck,
}: {
  task: InboxTask;
  onOpen: () => void;
  onAck: () => Promise<WriteOutcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const where = docName(task.documentTitle);

  const ack = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const outcome = await onAck();
    setBusy(false);
    if (!outcome.ok) setFailure(outcome.message ?? 'Could not acknowledge.');
  };

  return (
    <InboxSectionRow
      data-testid={`inbox-task-${task.id}`}
      role="group"
      aria-label={`${task.priority} priority action item in ${where}: ${task.text}`}
      aria-busy={busy}
    >
      <Stack gap="sm">
        <Inline gap="sm" align="center" wrap>
          <Chip tone={task.priority === 'high' ? 'danger' : task.priority === 'low' ? 'neutral' : 'warning'} size="xs" uppercase>
            {task.priority}
          </Chip>
          {task.status === 'acked' && <Chip tone="info" size="xs" uppercase>acked</Chip>}
          <Chip tone="neutral" size="xs" mono>{where}</Chip>
          <span className="flex-1" />
          <MetaLine items={[task.dueDate ? `due ${task.dueDate}` : null, relativeTime(task.createdAt)]} />
        </Inline>

        <p className="m-0 text-[13.5px] text-text-primary leading-snug">{task.text}</p>

        {failure && <InlineAlert tone="error">{failure}</InlineAlert>}

        <Inline gap="sm" align="center" justify="between" wrap>
          <Button variant="secondary" size="sm" aria-label={`Open document: ${where}`} onClick={onOpen}>
            Open document
          </Button>
          {task.status !== 'acked' && (
            <Button
              size="sm"
              aria-label={`Acknowledge: ${task.text}`}
              aria-disabled={busy}
              className={busy ? 'opacity-50' : undefined}
              onClick={() => void ack()}
            >
              {busy ? 'Saving…' : 'Acknowledge'}
            </Button>
          )}
        </Inline>
      </Stack>
    </InboxSectionRow>
  );
}

function MentionCard({ mention, onOpen }: { mention: InboxMention; onOpen: () => void }) {
  const where = docName(mention.documentTitle);
  return (
    <InboxSectionRow
      data-testid={`inbox-mention-${mention.id}`}
      role="group"
      aria-label={`${mention.authorName} mentioned you in ${where}`}
    >
      <Stack gap="sm">
        <Inline gap="xs" align="center" wrap>
          <Avatar name={mention.authorName} size={18} />
          <MetaLine
            items={[
              `${mention.authorName} mentioned you`,
              mention.sectionTitle || null,
            ]}
          />
          <Chip tone="neutral" size="xs" mono>{where}</Chip>
          <span className="flex-1" />
          <MetaLine items={[relativeTime(mention.createdAt)]} />
        </Inline>
        {mention.excerpt && (
          <p className="m-0 text-[13px] text-text-secondary leading-snug">{mention.excerpt}</p>
        )}
        <Inline gap="sm" justify="start">
          <Button variant="secondary" size="sm" aria-label={`Open document: ${where}`} onClick={onOpen}>
            Open document
          </Button>
        </Inline>
      </Stack>
    </InboxSectionRow>
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export interface InboxPageProps {
  idToken: string | null;
  userId: string;
  displayName: string;
  activityEvents: readonly ActivityEvent[];
  /** documentId → title, from the CRDT document list. Missing is normal. */
  documentTitles: Readonly<Record<string, string>>;
  /**
   * Agent callouts parsed from document bodies. Nothing supplies these yet —
   * see `MacroCalloutInput`. They are accepted here so the unanswerable path
   * is reachable and tested before the producer exists.
   */
  macroCallouts?: readonly MacroCalloutInput[];
}

type Lane = 'all' | 'notices' | 'decisions' | 'tasks' | 'mentions';

export default function InboxPage(props: InboxPageProps) {
  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();
  const [searchParams] = useSearchParams();
  const requestedLane = searchParams.get('lane');
  const [lane, setLane] = useState<Lane>(
    requestedLane === 'notices' ||
    requestedLane === 'decisions' ||
    requestedLane === 'tasks' ||
    requestedLane === 'mentions'
      ? requestedLane
      : 'all',
  );

  const inbox = useInboxItems({
    idToken: props.idToken,
    userId: props.userId,
    displayName: props.displayName,
    activityEvents: props.activityEvents,
    documentTitles: props.documentTitles,
    ...(props.macroCallouts ? { macroCallouts: props.macroCallouts } : {}),
  });

  const { counts } = inbox;

  const open = useCallback(
    (documentId: string) => navigate(withIdentity(`/documents/${documentId}`)),
    [navigate, withIdentity],
  );

  const laneOptions = useMemo(
    () => [
      { label: `All (${counts.total})`, value: 'all' },
      { label: `Notices (${counts.decisions + counts.mentions})`, value: 'notices' },
      { label: `Decisions (${counts.decisions})`, value: 'decisions' },
      { label: `Tasks (${counts.tasks})`, value: 'tasks' },
      { label: `Mentions (${counts.mentions})`, value: 'mentions' },
    ],
    [counts],
  );

  const showDecisions = lane === 'all' || lane === 'notices' || lane === 'decisions';
  const showTasks = lane === 'all' || lane === 'tasks';
  const showMentions = lane === 'all' || lane === 'notices' || lane === 'mentions';

  const laneNotice = useMemo(() => {
    const label = laneOptions.find((o) => o.value === lane)?.label ?? 'All';
    return `Showing ${label}`;
  }, [lane, laneOptions]);

  // Same gutter as `DocumentListPage` (`px-4`), so the header band, the
  // filter row and the lanes all share one left edge with the documents table
  // in the pane next door. The explorer pane itself is `panePadding="none"`
  // — the frame owns the rail, the page owns its gutters.
  return (
    <Stack gap="lg" className="px-4 py-4" data-testid="inbox-page">
      <PageHeader
        title="Inbox"
        description="Decisions, action items and mentions waiting on you, across every document."
        badge={
          counts.blocking > 0 ? (
            <Chip tone="warning" size="sm" dot="pulse">
              {counts.blocking} blocking
            </Chip>
          ) : undefined
        }
        actions={
          <Button variant="secondary" size="sm" onClick={inbox.refresh} disabled={inbox.loading}>
            {inbox.loading ? 'Refreshing…' : 'Refresh'}
          </Button>
        }
      />

      {inbox.error && (
        <Banner variant="error" title="Some of your inbox could not load" layout="stacked">
          {inbox.error}
        </Banner>
      )}

      <Inline justify="between" align="center" wrap>
        <SegmentedControl
          options={laneOptions}
          value={lane}
          onChange={(value) => setLane(value as Lane)}
          size="sm"
        />
        <SectionLabel data-testid="inbox-total">
          {counts.total === 0 ? 'Nothing waiting' : `${counts.total} waiting`}
        </SectionLabel>
      </Inline>
      <LiveRegion data-testid="inbox-lane-live" message={laneNotice} />

      {/* Each lane is an `InboxSection`: a real <section> named by a real
          <h2>, so the page can be navigated by landmark and by heading; the
          count lives in the header; and an empty lane says what would appear
          there instead of a bare grey line. */}
      {/* ---- Decisions --------------------------------------------------- */}
      {showDecisions && (
        <InboxSection
          title="Decisions"
          count={inbox.decisions.length}
          countTone={counts.blocking > 0 ? 'warning' : 'neutral'}
          data-testid="inbox-decisions"
          empty={{
            icon: '⚖️',
            title: 'No decisions waiting',
            body: 'Review requests addressed to you appear here, newest blockage first.',
            testId: 'inbox-decisions-empty',
          }}
        >
          {inbox.decisions.map((decision) =>
            decision.askedBy === 'agent' ? (
              <AgentDecisionCard
                key={decision.id}
                decision={decision}
                onOpen={() => open(decision.documentId)}
                onAnswer={(text) => inbox.answerDecision(decision, '', text)}
              />
            ) : (
              <PersonDecisionCard
                key={decision.id}
                decision={decision}
                onOpen={() => open(decision.documentId)}
                onAnswer={(choiceId, comment) =>
                  inbox.answerDecision(decision, choiceId, comment)
                }
              />
            ),
          )}
        </InboxSection>
      )}

      {/* ---- Tasks ------------------------------------------------------- */}
      {showTasks && (
        <InboxSection
          title="Action items"
          count={inbox.tasks.length}
          data-testid="inbox-tasks"
          {...(inbox.tasksUnreportable
            ? {}
            : {
                empty: {
                  icon: '☑️',
                  title: 'Nothing assigned to you',
                  body: 'Action items assigned to you across every document appear here.',
                  testId: 'inbox-tasks-empty',
                },
              })}
        >
          {/*
            The empty state is only allowed to say "nothing assigned to you"
            when the query actually answered. An empty state drawn over a
            query that returned nothing because it FAILED — or, as it did
            until the assignee id landed, because it structurally could not
            match anybody — is the exact failure this surface exists to
            avoid: it teaches the reader they are clear when nobody knows
            whether they are. So with `tasksUnreportable` the lane gets no
            `empty` at all, and this alert is its only row.
          */}
          {inbox.tasksUnreportable ? (
            <InboxSectionRow>
              <InlineAlert tone="warning">
                Action items could not be listed, so this lane is reporting nothing
                rather than reporting zero. It is not saying you are clear.
              </InlineAlert>
            </InboxSectionRow>
          ) : (
            inbox.tasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                onOpen={() => open(task.documentId)}
                onAck={() => inbox.ackTask(task)}
              />
            ))
          )}
        </InboxSection>
      )}

      {/* ---- Mentions ---------------------------------------------------- */}
      {showMentions && (
        <InboxSection
          title="Mentions"
          count={inbox.mentions.length}
          data-testid="inbox-mentions"
          empty={{
            icon: '@',
            title: 'No recent mentions',
            body: MENTION_HORIZON_NOTE,
            testId: 'inbox-mentions-empty',
          }}
          footer={MENTION_HORIZON_NOTE}
        >
          {inbox.mentions.map((mention) => (
            <MentionCard
              key={mention.id}
              mention={mention}
              onOpen={() => open(mention.documentId)}
            />
          ))}
        </InboxSection>
      )}
    </Stack>
  );
}
