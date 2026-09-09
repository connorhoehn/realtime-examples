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
  Card,
  Chip,
  ConsultCard,
  EmptyState,
  Inline,
  InlineAlert,
  LiveRegion,
  MetaLine,
  PageHeader,
  SectionLabel,
  SegmentedControl,
  Stack,
  Textarea,
} from '@connorhoehn/ui-components';

import {
  useInboxItems,
  type MacroCalloutInput,
  type WriteOutcome,
} from '../../hooks/useInboxItems';
import type { ActivityEvent } from '../../hooks/useActivityBus';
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
// A person's decision — answerable, right here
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
    // Only a real success clears the card. A failure keeps the typed comment
    // and says why — the alternative is a button that looks like it worked.
    if (!outcome.ok) setFailure(outcome.message ?? 'Could not record the answer.');
  };

  return (
    <Card
      padding="md"
      data-testid={`inbox-decision-${decision.id}`}
      // The card is one unit of work, and naming it is what stops a screen
      // reader from reading a page of "Open document, Approve, Reject" with no
      // way to tell which decision any of them belongs to.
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
          <Chip tone="neutral" size="xs">{where}</Chip>
        </Inline>

        <p className="m-0 text-[13.5px] font-medium text-text-primary leading-snug">
          {decision.question}
        </p>

        <Inline gap="xs" align="center">
          <Avatar name={decision.askedByName} size={18} />
          <MetaLine
            items={[
              `${decision.askedByName} asked`,
              relativeTime(decision.createdAt),
              // Named only when true. "Nothing is blocked" is not worth a line.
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
            prefix of the accessible name. A card list has a dozen buttons all
            reading "Open document", so the name has to say which — but a name
            that replaced the visible words ("Open Q3 Plan") would break voice
            control, where the user says what they can see. Prefix, never
            substitute. */}
        <Inline gap="sm" align="center" justify="end">
          <Button variant="ghost" size="sm" aria-label={`Open document: ${where}`} onClick={onOpen}>
            Open document
          </Button>
          <span className="flex-1" />
          {decision.choices.map((choice) => (
            <Button
              key={choice.id}
              size="sm"
              variant={choice.tone === 'danger' ? 'danger' : choice.tone === 'primary' ? 'primary' : 'secondary'}
              // `aria-disabled`, not `disabled`. A real `disabled` on the
              // button you have just pressed removes it from the tab order
              // while it holds focus, so the browser drops focus to <body> —
              // and if the answer then fails, the error is announced to
              // somebody whose next Tab restarts at the top of the page. This
              // keeps focus where the user put it; `answer` refuses re-entry.
              aria-disabled={busy !== null}
              className={busy !== null ? 'opacity-50' : undefined}
              onClick={() => void answer(choice.id)}
            >
              {busy === choice.id ? 'Sending…' : choice.label}
            </Button>
          ))}
        </Inline>
      </Stack>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// An agent's callout — NOT answerable from here, and it says so
// ---------------------------------------------------------------------------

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

  // The gate, in one place, and it is `answerable` rather than "did somebody
  // pass a handler": the model is the half that knows whether a write path
  // exists for THIS decision, and a card that checked only for a callback
  // would draw a composer the day someone wired one optimistically.
  const answer = decision.answerable && onAnswer
    ? async (text: string) => {
        if (busy) return;
        setBusy(true);
        setFailure(null);
        const outcome = await onAnswer(text);
        setBusy(false);
        // Only a real success retires the card — the refetch does that. A
        // failure says why and leaves the question where it was.
        if (!outcome.ok) setFailure(outcome.message ?? 'Could not record the answer.');
      }
    : undefined;

  return (
    <Stack
      gap="xs"
      as="section"
      // `ConsultCard`'s own root is an unnamed <section>, so without this the
      // page grows a run of anonymous landmarks a screen reader cannot tell
      // apart. Reported upstream; named from out here in the meantime.
      aria-label={`Agent question in ${where}: ${decision.question}`}
      aria-busy={busy}
    >
      <ConsultCard
        data-testid={`inbox-callout-${decision.id}`}
        question={decision.question}
        context={decision.context}
        origin={[docName(decision.documentTitle)]}
        askedAt={relativeTime(decision.createdAt)}
        status={staleness === 'expired' ? 'expired' : 'pending'}
        busy={busy}
        // FREE PROSE, and never a row of named buttons.
        //
        // The mirror row carries the question, the addressee and the answer.
        // It cannot carry the callout's declared OPTIONS — a section item has
        // no field for a choice list — so this surface genuinely does not know
        // them, and `decision.choices` is empty by construction. Drawing
        // "Approve / Reject" from a row that never carried them would be
        // inventing the ask, and the person picking one would believe they had
        // answered the question the agent actually asked.
        //
        // The composer matches what the endpoint accepts: any non-empty
        // string. Someone who needs the declared choices opens the document,
        // where the block draws them.
        {...(answer ? { onAnswer: (text: string) => void answer(text) } : {})}
      />
      {failure && <InlineAlert tone="error">{failure}</InlineAlert>}
      {/*
        The link sits BESIDE the card rather than in its `footer` prop,
        because `ConsultCard` renders `footer` only when the card is not
        pending or when `onAnswer` was passed — so a pending, unanswerable
        consult drops it silently. That is backwards for exactly this case:
        when there is no composer, the link to the source is the ONLY
        affordance the card has, and it is the one state where the footer
        must render. Reported upstream; composed around here rather than
        losing the only way to act on the row.
      */}
      <Inline gap="sm" justify="end">
        <Button
          variant="secondary"
          size="sm"
          // The words change with what the card can do, because they are the
          // only thing telling the reader why they might go there. Without a
          // composer the link is the ONLY way to act; with one it is where the
          // declared choices and the context live, which this row does not
          // have — see the `onAnswer` note above.
          aria-label={
            answer ? `Open the callout in document: ${where}` : `Answer in document: ${where}`
          }
          onClick={onOpen}
        >
          {answer ? 'Open the callout' : 'Answer in document'}
        </Button>
      </Inline>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Tasks and mentions
// ---------------------------------------------------------------------------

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
    <Card
      padding="md"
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
          <Chip tone="neutral" size="xs">{where}</Chip>
        </Inline>

        <p className="m-0 text-[13.5px] text-text-primary leading-snug">{task.text}</p>

        <MetaLine items={[task.dueDate ? `due ${task.dueDate}` : null, relativeTime(task.createdAt)]} />

        {failure && <InlineAlert tone="error">{failure}</InlineAlert>}

        <Inline gap="sm" align="center" justify="end">
          <Button variant="ghost" size="sm" aria-label={`Open document: ${where}`} onClick={onOpen}>
            Open document
          </Button>
          <span className="flex-1" />
          {task.status !== 'acked' && (
            <Button
              size="sm"
              aria-label={`Acknowledge: ${task.text}`}
              // See PersonDecisionCard: `disabled` here drops focus to <body>
              // at the exact moment an error may be about to be announced.
              aria-disabled={busy}
              className={busy ? 'opacity-50' : undefined}
              onClick={() => void ack()}
            >
              {busy ? 'Saving…' : 'Acknowledge'}
            </Button>
          )}
        </Inline>
      </Stack>
    </Card>
  );
}

function MentionCard({ mention, onOpen }: { mention: InboxMention; onOpen: () => void }) {
  const where = docName(mention.documentTitle);
  return (
    <Card
      padding="md"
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
              // A canvas document has no sections, so this is absent on most
              // pages now — and an empty separator is worse than no field.
              mention.sectionTitle || null,
              where,
              relativeTime(mention.createdAt),
            ]}
          />
        </Inline>
        {mention.excerpt && (
          <p className="m-0 text-[13px] text-text-secondary leading-snug">{mention.excerpt}</p>
        )}
        <Inline gap="sm" justify="end">
          <Button variant="ghost" size="sm" aria-label={`Open document: ${where}`} onClick={onOpen}>
            Open document
          </Button>
        </Inline>
      </Stack>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Page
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

// `notices` is decisions + mentions: the things a PERSON or an agent asked of
// you, as against tasks, which are work you were given. It is the lane the
// explorer's Notices row lands on, and the split the accelerator's explorer
// draws between "notices" and "documents".
type Lane = 'all' | 'notices' | 'decisions' | 'tasks' | 'mentions';

/**
 * A lane with nothing in it.
 *
 * Two renderings, and which one you get depends on the REST of the inbox.
 *
 * When the whole inbox is empty, the full `EmptyState` earns its space: this
 * is someone's first look at a surface they have never used, and "review
 * requests addressed to you appear here" is the only thing that explains what
 * the lane is for.
 *
 * When something IS waiting, that same panel is ~250px of "nothing here"
 * standing between the reader and the thing they came for. Measured on a
 * 1728x876 viewport with a single mention in the inbox: the two empty lanes
 * pushed the mention's own "Open document" button to y=843, its bottom below
 * the fold — the only action on the page, behind two announcements of
 * absence. A lane that is empty while its neighbours are not needs one line,
 * not a panel.
 */
function EmptyLane({
  title,
  body,
  testId,
  compact,
}: {
  title: string;
  body: string;
  testId: string;
  compact: boolean;
}) {
  if (!compact) return <EmptyState title={title} body={body} testId={testId} />;
  return (
    <p
      data-testid={testId}
      className="m-0 px-0.5 text-[12px] leading-snug text-text-tertiary"
    >
      {title}
    </p>
  );
}

export default function InboxPage(props: InboxPageProps) {
  const navigate = useNavigate();
  // `?lane=decisions` opens on a lane — the explorer's "Notices" row lands
  // here. Anything else, or nothing, is the whole inbox.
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

  // No deep link: `scrollToDocumentTarget` only runs inside an open document,
  // and DocumentEditorPage reads no section/comment search param. Appending
  // one nothing consumes would be the same class of lie as a dead button —
  // so this lands on the page and the reader takes it from there.
  const open = useCallback(
    (documentId: string) => navigate(`/documents/${documentId}`),
    [navigate],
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

  // Picking a lane silently rewrites everything below the control, and the
  // control itself only reports the lane's own pressed state — so a screen
  // reader hears "Tasks, pressed" and learns nothing about what is now on the
  // page. `SegmentedControl` is a group of `aria-pressed` buttons rather than a
  // tablist, so there is no tab/panel relationship to lean on; this says out
  // loud what changed. It fires on lane change only, never while typing.
  // Does anything at all want the reader's attention? An empty lane only
  // earns a full explanatory panel when the answer is no — see `EmptyLane`.
  const anythingWaiting =
    inbox.decisions.length > 0 || inbox.tasks.length > 0 || inbox.mentions.length > 0;

  const laneNotice = useMemo(() => {
    const label = laneOptions.find((o) => o.value === lane)?.label ?? 'All';
    return `Showing ${label}`;
  }, [lane, laneOptions]);

  return (
    <div className="flex flex-col h-full overflow-hidden" data-testid="inbox-page">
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

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto w-full max-w-3xl">
          <Stack gap="lg">
            {inbox.error && (
              <Banner variant="error" title="Some of your inbox could not load" layout="stacked">
                {inbox.error}
              </Banner>
            )}

            <SegmentedControl
              options={laneOptions}
              value={lane}
              onChange={(value) => setLane(value as Lane)}
              size="sm"
            />
            <LiveRegion data-testid="inbox-lane-live" message={laneNotice} />

            {/* Each lane is a real <section> with a real <h2>, so the page can
                be navigated by landmark and by heading. It had neither: the
                lane captions were styled divs, which look like headings and
                are not, and the only heading on the route was the page title.
                `SectionLabel` takes an `as`, so this costs no markup of its
                own. */}
            {/* ---- Decisions ------------------------------------------- */}
            {showDecisions && (
              <Stack gap="sm" as="section" aria-label="Decisions">
                <SectionLabel as="h2">Decisions</SectionLabel>
                {inbox.decisions.length === 0 ? (
                  <EmptyLane
                    title="No decisions waiting"
                    body="Review requests addressed to you appear here, newest blockage first."
                    testId="inbox-decisions-empty"
                    compact={anythingWaiting}
                  />
                ) : (
                  inbox.decisions.map((decision) =>
                    decision.askedBy === 'agent' ? (
                      <AgentDecisionCard
                        key={decision.id}
                        decision={decision}
                        onOpen={() => open(decision.documentId)}
                        // The answer IS the prose for a callout with no
                        // choices, so it goes in as the comment — see
                        // `answerDecision`.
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
                  )
                )}
              </Stack>
            )}

            {/* ---- Tasks ----------------------------------------------- */}
            {showTasks && (
              <Stack gap="sm" as="section" aria-label="Action items">
                <SectionLabel as="h2">Action items</SectionLabel>
                {/*
                  The empty state is only allowed to say "nothing assigned to
                  you" when the query actually answered. An empty state drawn
                  over a query that returned nothing because it FAILED — or,
                  as it did until the assignee id landed, because it
                  structurally could not match anybody — is the exact failure
                  this surface exists to avoid: it teaches the reader they are
                  clear when nobody knows whether they are.
                */}
                {inbox.tasksUnreportable ? (
                  <InlineAlert tone="warning">
                    Action items could not be listed, so this lane is reporting nothing
                    rather than reporting zero. It is not saying you are clear.
                  </InlineAlert>
                ) : inbox.tasks.length === 0 ? (
                  <EmptyLane
                    title="Nothing assigned to you"
                    body="Action items assigned to you across every document appear here."
                    testId="inbox-tasks-empty"
                    compact={anythingWaiting}
                  />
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
              </Stack>
            )}

            {/* ---- Mentions -------------------------------------------- */}
            {showMentions && (
              <Stack gap="sm" as="section" aria-label="Mentions">
                <SectionLabel as="h2">Mentions</SectionLabel>
                {inbox.mentions.length === 0 ? (
                  <EmptyLane
                    title="No recent mentions"
                    body={MENTION_HORIZON_NOTE}
                    testId="inbox-mentions-empty"
                    compact={anythingWaiting}
                  />
                ) : (
                  <>
                    {inbox.mentions.map((mention) => (
                      <MentionCard
                        key={mention.id}
                        mention={mention}
                        onOpen={() => open(mention.documentId)}
                      />
                    ))}
                    <MetaLine items={[MENTION_HORIZON_NOTE]} />
                  </>
                )}
              </Stack>
            )}
          </Stack>
        </div>
      </div>
    </div>
  );
}
