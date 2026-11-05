// activityFeed — what the chat's Activity view shows, as data.
//
// Three streams that already exist in the app, folded into one list a person
// can read top to bottom:
//
//   - agent runs waiting on THIS person's approval (`/api/pipelines/approvals`)
//     — pinned above the days, with the decision on the row;
//   - the activity bus (documents, pipelines, sharing — the same events the
//     sidebar's Activity section and the documents "Recent activity" rail read);
//   - calls they missed and have not looked at (`/api/calls/log?filter=missed`).
//
// Pure, so the grouping, the wording and the destinations are testable without
// a DOM. Every row carries where it came from (`href`) when it can be reached:
// the document, the run, the conversation. A row that only tells you something
// happened and leaves you to find it has made you do the navigation yourself.
//
// ## Pipeline events are folded per run
//
// The bus carries a run as up to four events — started, approval requested,
// completed / failed — and the raw phrasing ("triggered pipeline
// document-agent-edit", "pipeline run completed in 7173ms") is the producer's
// vocabulary, not a person's. One run is one row here: "Your Document agent
// edit run finished in 7s", named with the pipeline's human name when the
// index has one, in seconds, and with the actor's name only when it is not
// the viewer.

import { dayKeyOf, dayLabel } from '@connorhoehn/ui-components/social';
import type { ActivityEvent } from '../../hooks/useActivityBus';
import type { PendingApproval } from '../pipelines/hooks/usePendingApprovals';
import type { CallLogEntry } from '../../hooks/useCallLog';
import { activityPhrase } from '../shared/activityText';
import { runPanelHref } from '../../chat/runPanel';

export type ActivityInboxKind = 'approval' | 'call' | 'run' | 'activity';

/**
 * How a run ENDED, as a field rather than as a word inside the title.
 *
 * The phrasing ("… run failed", "… finished in 7s") is for reading; a view
 * that wants to paint a failure red has to re-derive the fact from English to
 * use it, and a regex over a sentence this module composes is a coupling that
 * breaks the first time the wording improves. So the fold states it.
 *
 * `running` means "started, and no ending reached this client" — which is not
 * quite "still running": a completion event the bus dropped, or one that
 * arrived before the hydrate window, looks the same from here. It is the
 * honest reading of what we saw, and it is why the label is "Still running"
 * rather than a claim about the run itself.
 */
export type ActivityOutcome = 'failed' | 'cancelled' | 'succeeded' | 'running' | 'waiting';

export interface ActivityInboxItem {
  id: string;
  kind: ActivityInboxKind;
  /** ISO. Rows sort on it, newest first. */
  timestamp: string;
  /** One line: "Bob Martinez commented in "Launch plan"". */
  title: string;
  /** A quieter second line, when there is one. */
  meta?: string;
  /** Where the row leads. Absent when the source has no page. */
  href?: string;
  /** Needs the person's attention still: an approval, an unseen missed call. */
  unread: boolean;
  /**
   * How it went, for the rows where "how it went" is the point — `run` rows,
   * and `approval` rows, which are `waiting` by definition. Absent on rows
   * that have no outcome to have: a missed call, a comment on a document.
   */
  outcome?: ActivityOutcome;
  /** The decision an approval row takes. */
  approval?: { runId: string; stepId: string; pipelineId: string };
}

export interface ActivityInboxDay {
  dayKey: string;
  label: string;
  items: ActivityInboxItem[];
}

export interface BuildActivityFeedInput {
  events: readonly ActivityEvent[];
  approvals: readonly PendingApproval[];
  missedCalls: readonly CallLogEntry[];
  /** The signed-in person — "You" in the rows, and whose approvals count. */
  me: string;
  /** A display name for a userId, when the page has one. */
  nameFor?: (userId: string) => string | undefined;
  /** A pipeline's human name ("Document agent edit"), when the index has it. */
  pipelineNameFor?: (pipelineId: string) => string | undefined;
  /** The chat command that starts a pipeline ("/doc"), when there is one. */
  commandFor?: (pipelineId: string) => string | undefined;
  /** How this app addresses a chat channel. */
  conversationPath?: (channel: string) => string;
  /** Injectable clock for "Today"/"Yesterday". */
  now?: Date;
  /** Most-recent cap on the day groups. The rest are counted, not listed. */
  limit?: number;
}

export interface ActivityFeed {
  /** Approvals for me — above the days, never buried by the day they were asked. */
  waiting: ActivityInboxItem[];
  days: ActivityInboxDay[];
  /** Rows that did not make the cap. */
  older: number;
  /** Approvals for me plus unseen missed calls — the shelf badge. */
  unread: number;
}

/** Is this approval addressed to `me`? Roles cannot be resolved here, so they count. */
export function approvalIsMine(a: PendingApproval, me: string): boolean {
  const approvers = a.approvers ?? [];
  if (approvers.length === 0) return true;
  return approvers.some((ap) => ap.type === 'role' || (ap.type === 'user' && ap.value === me));
}

/** "7s", "1m 12s", "under a second" — never "7173ms" in front of a person. */
export function formatRunDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return 'under a second';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m}m ${rest}s` : `${m}m`;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

const ms = (iso: string) => {
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
};

/** Where an activity-bus event leads, if anywhere. */
export function activityEventHref(
  e: ActivityEvent,
  conversationPath?: (channel: string) => string,
): string | undefined {
  const d = e.detail;
  const documentId = str(d.documentId);
  if (documentId) return `/documents/${encodeURIComponent(documentId)}`;
  const runId = str(d.runId);
  const pipelineId = str(d.pipelineId);
  const channel = str(d.channel) ?? str(d.roomChannel);
  if (runId && pipelineId) return runHref(pipelineId, runId, channel, str(d.messageId), conversationPath);
  if (pipelineId) return `/pipelines/${encodeURIComponent(pipelineId)}`;
  if (channel && conversationPath) return conversationPath(channel);
  return undefined;
}

/**
 * A run opens BESIDE the chat, not as the pipeline page: in its conversation
 * with the card scrolled into view when the event knows them, beside the
 * Activity feed when it does not. The full run page is one click away from
 * the panel's footer.
 */
const runHref = (
  pipelineId: string | undefined,
  runId: string,
  channel?: string,
  messageId?: string,
  conversationPath?: (channel: string) => string,
) => (pipelineId ? runPanelHref(pipelineId, runId, { channel, messageId, conversationPath }) : undefined);

// ---------------------------------------------------------------------------
// Approvals — the rows with a decision on them
// ---------------------------------------------------------------------------

function approvalItem(
  a: PendingApproval,
  pipelineNameFor?: (id: string) => string | undefined,
  commandFor?: (id: string) => string | undefined,
): ActivityInboxItem {
  const pipeline = a.pipelineName ?? pipelineNameFor?.(a.pipelineId) ?? a.pipelineId;
  // What the person asked for, in their own words: the chat command that
  // started the run plus its instruction ("/doc delete the second paragraph").
  // Falls back to the approval's own message, then the pipeline's name.
  const instruction = str(a.runContext?.instruction);
  const command = commandFor?.(a.pipelineId);
  const what = instruction
    ? command ? `${command} ${instruction}` : instruction
    : a.message ?? pipeline;
  const by = a.requestedBy ? ` · asked by ${a.requestedBy}` : '';
  return {
    id: `approval:${a.runId}:${a.stepId}`,
    kind: 'approval',
    timestamp: a.requestedAt,
    title: `Waiting for your approval: ${what}`,
    meta: `${pipeline}${a.stepName ? ` · ${a.stepName}` : ''}${by}`,
    href: runHref(a.pipelineId, a.runId),
    unread: true,
    outcome: 'waiting',
    approval: { runId: a.runId, stepId: a.stepId, pipelineId: a.pipelineId },
  };
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

function callItem(c: CallLogEntry, nameFor?: (id: string) => string | undefined): ActivityInboxItem {
  const who = c.callerName ?? nameFor?.(c.callerId) ?? c.callerId;
  const medium = c.audioOnly ? 'Audio call' : 'Video call';
  return {
    id: `call:${c.callId}`,
    kind: 'call',
    timestamp: c.startedAt,
    title: `Missed call from ${who}`,
    meta: c.voicemailId ? `${medium} · left a voicemail` : medium,
    href: '/social/calls',
    unread: !c.seenAt,
  };
}

// ---------------------------------------------------------------------------
// Pipeline runs — one row per run, however many events it produced
// ---------------------------------------------------------------------------

const RUN_EVENTS = new Set([
  'pipeline.run.started',
  'pipeline.run.completed',
  'pipeline.run.failed',
  'pipeline.run.cancelled',
  'pipeline.approval.requested',
]);

interface RunFold {
  runId: string;
  pipelineId?: string;
  actorId?: string;
  actorName?: string;
  startedLocally: boolean;
  latest: string;
  started?: ActivityEvent;
  completed?: ActivityEvent;
  failed?: ActivityEvent;
  cancelled?: ActivityEvent;
  awaiting?: ActivityEvent;
  /**
   * How many `pipeline.run.failed` events this runId produced, independent
   * of which one `failed` above ends up holding. Honest, since it only
   * counts events this client actually saw (same hydration-window caveat as
   * everything else here) — but when the run's current state is `completed`,
   * every failed event necessarily happened before it, so this is a safe
   * "succeeded after N earlier failures" count, not a guess.
   */
  failedCount: number;
}

function actorPrefix(fold: RunFold, me: string, nameFor?: (id: string) => string | undefined): { possessive: string; subject: string } {
  const isMe = fold.actorId === me || (!fold.actorId && fold.startedLocally);
  if (isMe) return { possessive: 'Your', subject: 'You' };
  const name = fold.actorName ?? (fold.actorId ? nameFor?.(fold.actorId) : undefined);
  if (name) return { possessive: `${name}’s`, subject: name };
  return { possessive: 'A', subject: 'Someone' };
}

type RunState = 'failed' | 'cancelled' | 'completed' | 'awaiting' | 'started';

/**
 * Which lifecycle slot is CURRENTLY true for this run: whichever the fold
 * holds with the latest timestamp, not a fixed failed-then-cancelled-then-
 * completed-then-started precedence. A run retried under the same runId can
 * hold a `failed` from one attempt and a `completed` from a later one; a
 * fixed precedence would read that as a failure forever. Recency is what
 * makes it read as whatever actually happened last.
 *
 * The event's own `id` is a server-random UUID (see
 * `lambdas/activity-log/handler.ts`), not sortable, so `timestamp` is the
 * only ordering key available — and it is a reasonable one: it is the
 * producer's own publish time, and the lifecycle events for one run are
 * inherently sequential (you cannot fail an attempt before it started, or
 * retry before the previous attempt ended), so genuine ties are not
 * expected outside synthetic data. When one does occur — an exact
 * millisecond match, or more than one missing/invalid timestamp reading as
 * epoch 0 — this resolves it by the same bias the old fixed order used: a
 * terminal event outranks a non-terminal one, and among terminals,
 * failed > cancelled > completed.
 */
function currentRunState(fold: RunFold): { state: RunState; event: ActivityEvent } | null {
  const candidates: Array<{ state: RunState; event: ActivityEvent }> = [];
  if (fold.failed) candidates.push({ state: 'failed', event: fold.failed });
  if (fold.cancelled) candidates.push({ state: 'cancelled', event: fold.cancelled });
  if (fold.completed) candidates.push({ state: 'completed', event: fold.completed });
  if (fold.awaiting) candidates.push({ state: 'awaiting', event: fold.awaiting });
  if (fold.started) candidates.push({ state: 'started', event: fold.started });
  if (candidates.length === 0) return null;
  return candidates.reduce((best, c) => (ms(c.event.timestamp) > ms(best.event.timestamp) ? c : best));
}

function runItem(
  fold: RunFold,
  me: string,
  nameFor?: (id: string) => string | undefined,
  pipelineNameFor?: (id: string) => string | undefined,
  awaitingListed: boolean = false,
): ActivityInboxItem | null {
  const name = fold.pipelineId ? (pipelineNameFor?.(fold.pipelineId) ?? fold.pipelineId) : 'pipeline';
  const who = actorPrefix(fold, me, nameFor);
  const base = {
    id: `run:${fold.runId}`,
    kind: 'run' as const,
    timestamp: fold.latest,
    href: runHref(fold.pipelineId, fold.runId),
    unread: false,
  };
  const article = /^[aeiou]/i.test(name) ? 'an' : 'a';
  const startedTitle = `${who.subject} started ${article} ${name} run`;

  const current = currentRunState(fold);
  if (!current) return null;

  switch (current.state) {
    case 'failed':
      return {
        ...base,
        outcome: 'failed',
        title: `${who.possessive} ${name} run failed`,
        meta: str(current.event.detail.error),
      };
    case 'cancelled':
      return { ...base, outcome: 'cancelled', title: `${who.possessive} ${name} run was cancelled` };
    case 'completed': {
      const took = typeof current.event.detail.durationMs === 'number'
        ? formatRunDuration(current.event.detail.durationMs)
        : '';
      // The data can honestly say how many failed attempts preceded this
      // success (fold.failedCount), so the row says so rather than reading
      // as if the run had gone smoothly the whole time. It does not say
      // "retried" — nothing here names an attempt as a retry, just a count.
      const meta = fold.failedCount > 0
        ? `Succeeded after ${fold.failedCount} earlier ${fold.failedCount === 1 ? 'failure' : 'failures'}`
        : undefined;
      return {
        ...base,
        outcome: 'succeeded',
        title: `${who.possessive} ${name} run finished${took ? ` in ${took}` : ''}`,
        meta,
      };
    }
    case 'awaiting':
      if (!fold.started) {
        // An approval request with no start we saw: if it is listed under
        // "Waiting on you" already, saying it again here is noise.
        if (awaitingListed) return null;
        return { ...base, outcome: 'waiting', title: `A ${name} run is waiting for approval` };
      }
      // Blocked on a person beats "in progress": a run sitting on an
      // approval is not working, it is waiting, and those want different
      // treatment.
      return { ...base, outcome: 'waiting', title: startedTitle, meta: 'Waiting for approval' };
    case 'started':
      // The most recent thing we saw is a start with nothing after it — no
      // *current* approval request, even if an earlier attempt had one.
      return { ...base, outcome: 'running', title: startedTitle };
  }
}

/**
 * Keeps the later of two events occupying the same lifecycle slot (e.g. two
 * `pipeline.run.started` for a retried run), by timestamp. The old code used
 * `??=` here — first-write-wins — which pins the fold to the first attempt
 * forever; a retry's later start/completion/failure would be silently
 * dropped. On an exact timestamp tie, keeps `existing` (the one folded in
 * first): only reachable with synthetic same-millisecond data, so any
 * deterministic choice is fine and this is the simplest one.
 */
function keepLatest(existing: ActivityEvent | undefined, incoming: ActivityEvent): ActivityEvent {
  if (!existing) return incoming;
  return ms(incoming.timestamp) > ms(existing.timestamp) ? incoming : existing;
}

function foldRuns(events: readonly ActivityEvent[]): { runs: RunFold[]; rest: ActivityEvent[] } {
  const byRun = new Map<string, RunFold>();
  const rest: ActivityEvent[] = [];
  for (const e of events) {
    const runId = str(e.detail.runId);
    if (!RUN_EVENTS.has(e.eventType) || !runId) {
      rest.push(e);
      continue;
    }
    let fold = byRun.get(runId);
    if (!fold) {
      fold = { runId, startedLocally: false, latest: e.timestamp, failedCount: 0 };
      byRun.set(runId, fold);
    }
    if (ms(e.timestamp) > ms(fold.latest)) fold.latest = e.timestamp;
    fold.pipelineId ??= str(e.detail.pipelineId);
    // Who ran it: the bus event's user (the relay publishes as the viewer who
    // relayed it — which is the viewer), or the trigger's own user id.
    const trigger = e.detail.triggeredBy as { userId?: unknown } | undefined;
    fold.actorId ??= str(trigger?.userId) ?? e.userId;
    fold.actorName ??= e.displayName;
    if (e.source === 'local') fold.startedLocally = true;
    switch (e.eventType) {
      case 'pipeline.run.started': fold.started = keepLatest(fold.started, e); break;
      case 'pipeline.run.completed': fold.completed = keepLatest(fold.completed, e); break;
      case 'pipeline.run.failed':
        fold.failedCount += 1;
        fold.failed = keepLatest(fold.failed, e);
        break;
      case 'pipeline.run.cancelled': fold.cancelled = keepLatest(fold.cancelled, e); break;
      case 'pipeline.approval.requested': fold.awaiting = keepLatest(fold.awaiting, e); break;
    }
  }
  return { runs: [...byRun.values()], rest };
}

// ---------------------------------------------------------------------------
// Everything else on the bus
// ---------------------------------------------------------------------------

function eventItem(
  e: ActivityEvent,
  me: string,
  nameFor?: (id: string) => string | undefined,
  conversationPath?: (channel: string) => string,
): ActivityInboxItem {
  // "You" for your own doings; a display name, never a raw id, for anyone else.
  const who =
    e.userId === me || (!e.userId && e.source === 'local')
      ? 'You'
      : e.displayName ?? (e.userId ? nameFor?.(e.userId) : undefined) ?? 'Someone';
  return {
    id: `event:${e.id}`,
    kind: 'activity',
    timestamp: e.timestamp,
    title: `${who} ${activityPhrase(e.eventType, e.detail)}`,
    href: activityEventHref(e, conversationPath),
    unread: false,
  };
}

// ---------------------------------------------------------------------------

export function buildActivityFeed({
  events,
  approvals,
  missedCalls,
  me,
  nameFor,
  pipelineNameFor,
  commandFor,
  conversationPath,
  now = new Date(),
  limit = 40,
}: BuildActivityFeedInput): ActivityFeed {
  // Defensive on every source: a call-log body without `calls`, an approvals
  // body without `approvals` — the REST hooks pass through what they were
  // given, and a badge is not worth a blank page.
  const mine = (approvals ?? []).filter((a) => approvalIsMine(a, me));
  const missed = (missedCalls ?? []).filter((c) => c.direction === 'incoming' && c.outcome === 'missed');
  const { runs, rest } = foldRuns(events ?? []);
  const waitingRuns = new Set(mine.map((a) => a.runId));

  const waiting = mine
    .map((a) => approvalItem(a, pipelineNameFor, commandFor))
    .sort((a, b) => ms(b.timestamp) - ms(a.timestamp));

  const items: ActivityInboxItem[] = [
    ...missed.map((c) => callItem(c, nameFor)),
    ...runs
      .map((r) => runItem(r, me, nameFor, pipelineNameFor, waitingRuns.has(r.runId)))
      .filter((i): i is ActivityInboxItem => i !== null),
    ...rest.map((e) => eventItem(e, me, nameFor, conversationPath)),
  ]
    .filter((i) => ms(i.timestamp) > 0)
    .sort((a, b) => ms(b.timestamp) - ms(a.timestamp));

  const shown = items.slice(0, limit);
  const days: ActivityInboxDay[] = [];
  for (const item of shown) {
    const dayKey = dayKeyOf(item.timestamp);
    const last = days[days.length - 1];
    if (last && last.dayKey === dayKey) last.items.push(item);
    else days.push({ dayKey, label: dayLabel(item.timestamp, now), items: [item] });
  }

  return {
    waiting,
    days,
    older: items.length - shown.length,
    unread: waiting.length + missed.filter((c) => !c.seenAt).length,
  };
}
