// What is waiting on ME, across every document — and the honest distinction
// between the two things that can be waiting.
//
// ===========================================================================
// Why this exists
// ===========================================================================
//
// `MyMentionsPanel` answers "what in THIS document concerns me". That is a
// margin panel on an open page, and it is structurally per-document: it is
// handed the open document's `sections` and `comments` and cannot see past
// them. So an action item assigned to you in a page you have not opened, or an
// agent blocked on a question you never knew it asked, is discoverable only by
// remembering which document it was in. Which is to say: not discoverable.
//
// This module is the model behind the surface that fixes that. It is pure —
// no fetching, no React — so the two things worth arguing about (what counts
// as mine, and how a decision differs from a task) are testable on their own.
//
// ===========================================================================
// THE CENTRAL DISTINCTION: a decision is not a task
// ===========================================================================
//
// It is tempting to flatten "Ada should write the summary" and "should I
// proceed?" into one checklist, because both are rows with text on them. They
// are not the same kind of thing, and the difference shows up in every
// behaviour that matters:
//
//   A TASK is a COMMITMENT WITH AN OWNER.
//     * It ends when its owner says it is done. Nobody else's work depends on
//       the moment that happens.
//     * Its deadline is a nag. A task that is late is still a task, still
//       worth doing, and doing it late is doing it.
//     * Its states are the owner's: pending → acked → done. Every transition
//       is somebody choosing something.
//
//   A DECISION is a QUESTION WITH A WAITING CALLER.
//     * Something is stopped until it is answered — a document that cannot be
//       approved, an agent run parked mid-flight. The cost of it sitting here
//       is paid continuously by somebody who is not you.
//     * Its deadline is not a nag, it is the point. A decision goes stale on
//       the CLOCK, with nobody acting: the run gave up, the moment passed, the
//       branch merged anyway. That is a state transition no user performed.
//     * There is no "done". It is answered, or it stops mattering. Rendering
//       an unanswered-and-now-pointless decision as an incomplete to-do is a
//       lie about who failed and about whether anything is still owed.
//
// So they are two types, not one type with a flag. Concretely:
//
//   * `InboxTask.status` is moved by its owner. `InboxDecision.staleness` is
//     computed from `Date.now()` and moves with no one's help.
//   * Tasks sort by the owner's own priority and due date. Decisions sort by
//     how much is blocked behind them and how long the caller has been waiting
//     (`decisionUrgency`).
//   * A task offers "I did it". A decision offers an ANSWER — and only when
//     one can actually be delivered. See `answerable` below, which is the
//     whole reason this file has a type for it at all.
//
// ===========================================================================
// `answerable` — why the model, not the component, decides
// ===========================================================================
//
// An answer control that does not dispatch an answer is worse than no
// control: the person believes the agent was unblocked, walks away, and the
// run stays parked. The failure is silent and it costs more than the missing
// feature did.
//
// The defence is structural rather than a rule someone has to remember. A
// decision carries `answerable`, and only a normalizer that KNOWS a live write
// path exists for that particular decision may set it true. A card handed
// `answerable: false` has nothing to render an answer control from — it has no
// `choices` to draw and no verb to name — so the mistake is not available to
// make. `DECISION_SOURCES` below records, per source, which write path backs
// it and why.
//
// ===========================================================================
// Consistency with `roomNotice.ts`
// ===========================================================================
//
// The room-notice allow-list already ruled on which document events deserve
// to interrupt a person, and this module agrees with it rather than
// re-litigating: an event that NAMES someone (`doc.mention`) is worth
// carrying to a person who is not looking, and checklist churn
// (`doc.add_item`) is not. The inbox takes the same line — it carries
// mentions of you and things addressed to you, and it does not carry the fact
// that a checklist grew.
//
// `formatMentionNames` is imported from `roomNotice` rather than copied, so
// "Ada, Bo and 2 others" cannot come out differently in the two places.

import { formatMentionNames } from '../doc-editor/roomNotice';
import type { ActivityEvent } from '../../hooks/useActivityBus';
import { dueDeadlineMs } from '../../lib/dateOnly';

// ---------------------------------------------------------------------------
// Shared shape
// ---------------------------------------------------------------------------

/** Where an inbox row came from, for the badge and for `DECISION_SOURCES`. */
export type InboxSource =
  /** `GET /api/reviews/mine` → `requests`. A person asked a person. */
  | 'review-request'
  /** `GET /api/items/mine`. A section item whose assignee is me. */
  | 'assigned-item'
  /** `doc.mention` on the global activity bus. */
  | 'activity-mention'
  /** A `macro:hitl` callout in a document body. An agent asked a person. */
  | 'document-macro'
  /**
   * The MIRROR ROW of a `macro:hitl` callout, from `GET /api/items/mine`.
   *
   * The same callout `document-macro` describes, reached the only way a
   * surface with no open editor can reach one. The two sources are not
   * redundant and they are not interchangeable: this one is answerable and
   * carries less. See `DECISION_SOURCES`.
   */
  | 'hitl-item';

interface InboxRowBase {
  /**
   * Stable across refetches, because dismissal and selection are keyed on it.
   * Namespaced by source so an item id and a request key can never collide.
   */
  id: string;
  source: InboxSource;
  documentId: string;
  /**
   * Resolved from the document list where possible. Empty when the list has
   * not arrived — the renderer says "a document" rather than printing a uuid
   * at a reader, and never blocks the row on a title it may never get.
   */
  documentTitle: string;
  /** Deep-link target inside the document, or null when the page is enough. */
  sectionId: string | null;
  /** ISO. When the thing started waiting, not when we noticed it. */
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Task
// ---------------------------------------------------------------------------

export type TaskStatus = 'pending' | 'acked' | 'done' | 'rejected';

export interface InboxTask extends InboxRowBase {
  kind: 'task';
  itemId: string;
  text: string;
  status: TaskStatus;
  priority: 'low' | 'medium' | 'high';
  /** ISO date, or null. A nag, deliberately — see the header. */
  dueDate: string | null;
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

/**
 * How much time has run out, and what that MEANS.
 *
 * `overdue` and `expired` are different facts and must not be merged:
 *
 *   `overdue`  A due date has passed and the answer is still wanted. Somebody
 *              is still waiting; you are late, and answering still helps.
 *   `expired`  An explicit `expiresAt` has passed. The caller has given up —
 *              the run timed out, the window closed. Answering now changes
 *              nothing, and offering an answer control would be theatre.
 *
 * A due date NEVER produces `expired`. Only a declared expiry does. That is
 * why review requests (which carry `dueDate` only) can go overdue but never
 * expire, and an agent callout that declared a timeout can do both.
 */
export type DecisionStaleness = 'none' | 'due-soon' | 'overdue' | 'expired';

/** Who is waiting. This changes what the row means, so it is not cosmetic. */
export type DecisionAsker = 'person' | 'agent';

/**
 * One answer a decision will accept.
 *
 * `id` is the value handed to the write path verbatim — for a review request
 * it is the literal `state` the PATCH expects — so a choice list cannot drift
 * from what the server accepts by way of a label change.
 */
export interface DecisionChoice {
  id: string;
  label: string;
  tone: 'primary' | 'danger' | 'neutral';
}

export interface InboxDecision extends InboxRowBase {
  kind: 'decision';
  /** The question, in the asker's words. */
  question: string;
  /** What the asker was doing. Empty when none was given. */
  context: string;
  askedByName: string;
  askedBy: DecisionAsker;
  /**
   * Whether anything actually stops until this is answered.
   *
   * For a review request this is the server's `required` flag: a required
   * review gates approval, an optional one is advisory. An advisory question
   * is still a question, but it must not be shown as a blockage — crying
   * "blocked" over everything is how a queue gets ignored.
   */
  blocking: boolean;
  /** Plain words for what is stopped. Empty when nothing is. */
  blockingWhat: string;
  /** ISO, or null. Passing it makes the decision overdue, never expired. */
  dueDate: string | null;
  /** ISO, or null. Passing it makes the decision expired — the caller gave up. */
  expiresAt: string | null;
  /**
   * True only when a real write path can deliver an answer for THIS decision.
   * False renders no answer control at all — see the header.
   */
  answerable: boolean;
  /** Empty when `answerable` is false. */
  choices: DecisionChoice[];
  /** Whether the write path accepts a free-prose comment beside the choice. */
  acceptsComment: boolean;
}

// ---------------------------------------------------------------------------
// Mention
// ---------------------------------------------------------------------------

export interface InboxMention extends InboxRowBase {
  kind: 'mention';
  authorName: string;
  /** The comment, already clipped by the publisher to ~80 chars. */
  excerpt: string;
  /** Present when the mention names a section; used for the deep link. */
  sectionTitle: string;
}

export type InboxRow = InboxTask | InboxDecision | InboxMention;

// ---------------------------------------------------------------------------
// Which write path backs which decision — the `answerable` ledger
// ---------------------------------------------------------------------------

/**
 * Documented per source so that "can this be answered from here" is a fact
 * recorded next to its reason, not a boolean someone flipped optimistically.
 */
export const DECISION_SOURCES: Record<
  Extract<InboxSource, 'review-request' | 'document-macro' | 'hitl-item'>,
  { answerable: boolean; writePath: string; why: string }
> = {
  'review-request': {
    answerable: true,
    writePath: 'PATCH /api/documents/:documentId/review-requests/:requestKey',
    why:
      'A real, addressed-reviewer-only endpoint. It takes `state` ' +
      '(approved | changes_requested) and an optional `comment`, records ' +
      'respondedAt, and returns the recomputed document lifecycle — so ' +
      'answering here genuinely unblocks the document.',
  },
  'document-macro': {
    answerable: false,
    writePath: '(none)',
    why:
      'A macro callout lives in the document BODY, which is a Y.Doc. There ' +
      'is no server-side Y.Doc anywhere in this system — the gateway relays ' +
      'CRDT bytes opaquely and platform-api never materialises a document — ' +
      'so an answer cannot be written by anything that has not opened the ' +
      'page. This surface has not. The row therefore links to the callout ' +
      'instead of pretending to answer it.',
  },
  'hitl-item': {
    answerable: true,
    writePath: 'POST /api/documents/:documentId/sections/_macro/items/:itemId/answer',
    why:
      'The same callout as `document-macro`, reached through its MIRROR ROW ' +
      'instead of through the body — which is the whole point, because the ' +
      'row is the half a surface with no open editor can read and write. The ' +
      'endpoint refuses anyone who is not the addressee and anyone answering ' +
      'a row that is no longer waiting, and an answered row is what the ' +
      'asker polls, so answering here genuinely unblocks the agent. The ' +
      'document body catches up from the row — live if anyone has the page ' +
      'open, on the next open otherwise.',
  },
};

// ---------------------------------------------------------------------------
// The producer contract for the macro half
// ---------------------------------------------------------------------------

/**
 * `macro:hitl` — an agent's question, embedded in a page.
 *
 * This is the payload the in-page macro renderer owns; it is declared here
 * because this surface has to read the same fields, and a shape agreed in two
 * places is a shape that drifts. It deliberately mirrors the fields
 * `InboxDecision` already needs, and nothing more.
 *
 * Serialisation is the established one: a `macro` textblock whose literal text
 * is the YAML body (`macroTextFromData` in realtime-modules), so it round
 * trips through markdown exactly and degrades in a foreign tool to a labelled
 * fence rather than vanishing.
 */
export interface HitlMacroPayload {
  /** Stable id, minted at insert. The inbox row's identity. */
  id: string;
  question: string;
  /** What the agent was doing. Optional. */
  context?: string;
  /** The agent's name, for "who is waiting". */
  askedBy?: string;
  /** Free prose when omitted. */
  options?: string[];
  /** ISO. Present when the agent will stop waiting. */
  expiresAt?: string;
  /** Set once answered, which is what retires the row. */
  answer?: string;
  answeredBy?: string;
  answeredAt?: string;
}

/**
 * HOW A MACRO CALLOUT REACHES THIS SURFACE — the one thing the producing half
 * must get right, and the one it is most likely to get wrong.
 *
 * The obvious implementation is to keep the whole payload in the macro's YAML
 * and let each surface read the document. That works in the page and fails
 * here, absolutely and permanently, for a reason no amount of frontend work
 * can route around: **nothing outside an open editor can read a document
 * body.** There is no server-side Y.Doc; `GET /api/documents` does not exist
 * (the document list is a CRDT WebSocket action returning metadata only, with
 * no body and no item counts); and opening every document's Y.Doc to scan for
 * macros is O(all documents) of CRDT sync to render one list.
 *
 * So a body-only macro produces an inbox that is empty by construction.
 *
 * The fix is the one `macro:diagram` already made, for reasons that apply
 * here unchanged: **the macro body carries a REFERENCE, and the payload lives
 * in a substrate that can be queried.** For a diagram that substrate is the
 * Y.Doc's `excalidraw:<id>` root. For an action item and a HITL callout it is
 * the section-items table, which already has exactly the right query:
 *
 *   write   POST  /api/documents/:documentId/sections/<sentinel>/items
 *   read    GET   /api/items/mine?status=pending      ← cross-document, by assignee
 *   answer  POST  /api/documents/:documentId/sections/<sentinel>/items/:itemId/ack
 *
 * `sectionId` is an opaque path segment — the handlers never look it up
 * against a real section, and the partition key is a plain
 * `${documentId}:${sectionId}` concatenation — so a page-shaped document with
 * no sections uses a sentinel. `_inbox` is already in use for exactly this
 * (unattached work items), so `_page` or `_macro` is the same move, not a new
 * one. It must be non-empty: `/sections//items` collapses in Express routing.
 *
 * See `ASSIGNEE_KEY_MISMATCH` for the one thing that has to be fixed before
 * that read returns anything at all.
 */
export const MACRO_ITEM_SENTINEL_SECTION = '_macro';

/**
 * THE BUG THAT USED TO MAKE THE TASK LANE EMPTY — kept as the record of it.
 *
 * `GET /api/items/mine` queried the `assignee-status-index` GSI with
 * `assignee = <the caller's Cognito sub>`, while the only place in the app
 * that assigned anything wrote a DISPLAY NAME (`TaskItemRow` did
 * `onUpdate({ assignee: user.displayName })`) and the server stored whatever
 * string it was handed. The two halves of the one working cross-document
 * query never agreed on what a person is called, so it returned an empty list
 * for every user, always.
 *
 * FIXED by splitting the field rather than replacing it, because the name is
 * what the badge renders and swapping it for a sub would have blanked every
 * assignee badge in the product:
 *
 *   * `assignee`   — the human label. Unchanged, still what renders.
 *   * `assigneeId` — the auth subject (`dev-alice`), normalised out of the
 *     bare directory id by `toAuthSubject`. The only field the query is keyed
 *     on, backed by a new `assigneeId-status-index` GSI.
 *
 * The writer sets both; the endpoint also still reads the legacy index for the
 * same ID (never for a name), so voice work items and projected action items —
 * which always wrote a real userId into `assignee` — keep answering. Rows
 * holding a display name and nothing else stay unfindable: there is no
 * server-side name→identity directory, and they were never findable anyway.
 */
export const ASSIGNEE_KEY_MISMATCH =
  'Assignment writes a display name; /api/items/mine queries the Cognito sub.';

/**
 * True while the task query cannot report at all — see `ASSIGNEE_KEY_MISMATCH`.
 *
 * False since assigned items carry `assigneeId`. The branch it drives is kept,
 * not deleted: the honest degradation has to be one flag away if this lane ever
 * loses its query again, and `useInboxItems` now ORs it with a genuine failure
 * of the tasks fetch — an empty list from a request that did not succeed must
 * never render as "nothing assigned to you".
 */
export const TASK_LANE_BLOCKED = false;

// ---------------------------------------------------------------------------
// Wire shapes, mirrored
// ---------------------------------------------------------------------------

/** A row of `GET /api/reviews/mine` → `requests`. */
export interface WireReviewRequest {
  documentId: string;
  requestKey: string;
  requestId?: string;
  scope?: 'document' | 'section';
  sectionId?: string;
  reviewerId?: string;
  requestedBy?: string;
  requestedByName?: string;
  state?: string;
  required?: boolean;
  dueDate?: string;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** A row of `GET /api/items/mine`. */
export interface WireAssignedItem {
  itemId?: string;
  id?: string;
  documentId?: string;
  sectionId?: string;
  sectionKey?: string;
  text?: string;
  status?: string;
  priority?: string;
  /** Human label. */
  assignee?: string;
  /** Auth subject — what the endpoint matched on to return this row. */
  assigneeId?: string;
  dueDate?: string;
  createdAt?: string;
  /**
   * What KIND of row this is. `'hitl'` marks the mirror of a `macro:hitl`
   * callout, and it is the one field that decides which lane the row belongs
   * in — see `taskFromAssignedItem`, which refuses those.
   */
  category?: string;
  /** The recorded answer, once there is one. Written by the answer endpoint. */
  notes?: string;
}

/**
 * The `category` a mirrored HITL callout carries.
 *
 * Same literal as `HITL_ITEM_CATEGORY` in ui-components' `hitlText.ts` and as
 * the constant of the same name in platform-api's `sectionItems.ts`. It is a
 * WIRE value shared by three repositories, so it is written out in each rather
 * than imported across a boundary that does not exist — and pinned by a test
 * in each, so a change in one goes red rather than quietly emptying a lane.
 */
export const HITL_ITEM_CATEGORY = 'hitl';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// ---------------------------------------------------------------------------
// Staleness and urgency
// ---------------------------------------------------------------------------

/** Inside this window a due date is worth flagging but is not yet late. */
export const DUE_SOON_MS = 24 * 60 * 60 * 1000;

/**
 * Where a decision stands against the clock.
 *
 * Order matters: an expiry that has passed wins over any due date, because
 * "the caller stopped waiting" makes "you are three days late" irrelevant.
 */
export function decisionStaleness(
  decision: Pick<InboxDecision, 'dueDate' | 'expiresAt'>,
  now: number = Date.now(),
): DecisionStaleness {
  const expires = decision.expiresAt ? Date.parse(decision.expiresAt) : NaN;
  if (Number.isFinite(expires) && expires <= now) return 'expired';

  // `dueDeadlineMs`, not `Date.parse`: a bare "2026-08-16" parses as UTC
  // midnight, which in US/Pacific is 5pm on the 15th — so a plain comparison
  // called a decision overdue about 31 hours early and `decisionUrgency` then
  // sorted it to the top of the lane. A due DATE is breached when the day is
  // out; a due INSTANT is itself. See lib/dateOnly.ts.
  const due = dueDeadlineMs(decision.dueDate);
  if (!Number.isFinite(due)) return 'none';
  if (due <= now) return 'overdue';
  if (due - now <= DUE_SOON_MS) return 'due-soon';
  return 'none';
}

/**
 * Sort weight for the decisions lane — lower sorts first.
 *
 * The ordering encodes the claim in the header: what ranks a decision is how
 * much is stopped behind it, not how old it is. A blocking question asked ten
 * minutes ago outranks an advisory one that has been sitting a week, because
 * the first is costing somebody time right now and the second is not.
 *
 * Expired sinks to the bottom rather than being dropped. Dropping it would
 * erase the evidence that a question went unanswered until it stopped
 * mattering, which is exactly the thing a person should see once.
 */
export function decisionUrgency(
  decision: Pick<InboxDecision, 'dueDate' | 'expiresAt' | 'blocking'>,
  now: number = Date.now(),
): number {
  const staleness = decisionStaleness(decision, now);
  if (staleness === 'expired') return 100;
  if (decision.blocking) {
    if (staleness === 'overdue') return 0;
    if (staleness === 'due-soon') return 1;
    return 2;
  }
  if (staleness === 'overdue') return 3;
  if (staleness === 'due-soon') return 4;
  return 5;
}

/**
 * Decisions in the order a person should work them: most blocked and most
 * late first, then longest-waiting within a tier.
 */
export function sortDecisions(
  decisions: readonly InboxDecision[],
  now: number = Date.now(),
): InboxDecision[] {
  return [...decisions].sort((a, b) => {
    const delta = decisionUrgency(a, now) - decisionUrgency(b, now);
    if (delta !== 0) return delta;
    // Longest-waiting first: the caller that has been parked longest is the
    // one paying the most for this row still being here.
    return Date.parse(a.createdAt) - Date.parse(b.createdAt);
  });
}

const PRIORITY_WEIGHT: Record<string, number> = { high: 0, medium: 1, low: 2 };

/**
 * Tasks in the order their OWNER would work them — their own priority, then
 * their own deadline. Deliberately a different rule from `sortDecisions`:
 * nobody else's clock is running on a task.
 */
export function sortTasks(tasks: readonly InboxTask[]): InboxTask[] {
  return [...tasks].sort((a, b) => {
    const delta = (PRIORITY_WEIGHT[a.priority] ?? 1) - (PRIORITY_WEIGHT[b.priority] ?? 1);
    if (delta !== 0) return delta;
    const ad = a.dueDate ? dueDeadlineMs(a.dueDate) : Number.POSITIVE_INFINITY;
    const bd = b.dueDate ? dueDeadlineMs(b.dueDate) : Number.POSITIVE_INFINITY;
    if (ad !== bd) return ad - bd;
    return Date.parse(a.createdAt) - Date.parse(b.createdAt);
  });
}

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

/** The two answers the review-request PATCH accepts, as its literal `state`s. */
const REVIEW_CHOICES: DecisionChoice[] = [
  { id: 'approved', label: 'Approve', tone: 'primary' },
  { id: 'changes_requested', label: 'Request changes', tone: 'danger' },
];

/**
 * A review request becomes a decision.
 *
 * `required` carries straight through to `blocking` because that is exactly
 * what the server means by it: a required request gates approval, an optional
 * one is advisory.
 *
 * There is no `expiresAt`, and none is invented from the due date. A review
 * somebody is late on is still wanted — see `DecisionStaleness`.
 */
export function decisionFromReviewRequest(
  request: WireReviewRequest,
  documentTitle: string,
): InboxDecision | null {
  const documentId = str(request.documentId);
  const requestKey = str(request.requestKey);
  if (!documentId || !requestKey) return null;
  // Only what is still open is waiting on anyone. An answered or withdrawn
  // request is history, and history belongs in the document, not the inbox.
  if (str(request.state) !== 'pending') return null;

  const blocking = request.required === true;
  const asker = str(request.requestedByName) || 'Someone';

  return {
    kind: 'decision',
    id: `review:${documentId}:${requestKey}`,
    source: 'review-request',
    documentId,
    documentTitle,
    sectionId: str(request.sectionId) || null,
    createdAt: str(request.createdAt) || new Date(0).toISOString(),
    question: str(request.note) || `Review ${documentTitle || 'this document'}`,
    context: '',
    askedByName: asker,
    askedBy: 'person',
    blocking,
    blockingWhat: blocking ? 'approval of this document' : '',
    dueDate: str(request.dueDate) || null,
    expiresAt: null,
    answerable: DECISION_SOURCES['review-request'].answerable,
    choices: REVIEW_CHOICES,
    acceptsComment: true,
  };
}

/**
 * A `macro:hitl` callout becomes a decision that CANNOT be answered here.
 *
 * Exported and tested now, ahead of the macro that produces it, so that the
 * shape the producing half writes to is pinned rather than negotiated later —
 * and so that the day it starts producing, this surface already renders it
 * correctly and, crucially, already refuses to offer an answer control for it.
 *
 * `answerable` is read from `DECISION_SOURCES` rather than written as `false`
 * here: the day a write path exists, one entry changes and this normalizer
 * does not have to be found and remembered.
 */
export function decisionFromHitlMacro(
  payload: HitlMacroPayload,
  ctx: { documentId: string; documentTitle: string; sectionId?: string | null },
): InboxDecision | null {
  if (!payload.id || !payload.question) return null;
  // Answered is not waiting.
  if (payload.answer) return null;

  const source = DECISION_SOURCES['document-macro'];
  return {
    kind: 'decision',
    id: `hitl:${ctx.documentId}:${payload.id}`,
    source: 'document-macro',
    documentId: ctx.documentId,
    documentTitle: ctx.documentTitle,
    sectionId: ctx.sectionId ?? null,
    createdAt: new Date(0).toISOString(),
    question: payload.question,
    context: payload.context ?? '',
    askedByName: payload.askedBy ?? 'An agent',
    askedBy: 'agent',
    // An agent that asked and is still running is stopped by definition.
    blocking: true,
    blockingWhat: 'an agent run',
    dueDate: null,
    expiresAt: payload.expiresAt ?? null,
    answerable: source.answerable,
    // Empty BECAUSE it is unanswerable — a card with no choices has no answer
    // control to draw. See the header.
    choices: source.answerable
      ? (payload.options ?? []).map((o) => ({ id: o, label: o, tone: 'neutral' as const }))
      : [],
    acceptsComment: false,
  };
}

/** Statuses a mirror row is still waiting in. `open` is the create default. */
const HITL_OPEN_STATUSES = new Set(['pending', 'open']);

/**
 * A mirrored `macro:hitl` row becomes a decision that CAN be answered here.
 *
 * The counterpart to `decisionFromHitlMacro`, and the honest difference
 * between them is what each one is allowed to draw:
 *
 *   * `decisionFromHitlMacro` has the whole callout — options, expiry, the
 *     lot — and no way to deliver an answer, so it offers none.
 *   * this one has a write path and LESS INFORMATION. A section item has no
 *     field for the declared options and none for `expiresAt`, so this row
 *     genuinely does not know either. `choices` is therefore empty and
 *     `expiresAt` is null — not defaulted, not inferred, ABSENT — and the
 *     surface draws a free-prose composer, which is exactly what the endpoint
 *     accepts (a non-empty string, validated against nothing else).
 *
 * Drawing "Approve / Reject" here from a row that never carried them would be
 * inventing the ask, and a person picking one of two buttons this module made
 * up would believe they answered the question the agent asked.
 *
 * The id is deliberately the SAME shape `decisionFromHitlMacro` mints, so a
 * caller holding both an open body and the row does not show one callout
 * twice — see `useInboxItems`, which dedupes on it and keeps the answerable
 * one.
 */
export function decisionFromHitlItem(
  item: WireAssignedItem,
  resolveTitle: (documentId: string) => string,
): InboxDecision | null {
  if (str(item.category) !== HITL_ITEM_CATEGORY) return null;

  const itemId = str(item.itemId) || str(item.id);
  // Same first-colon split `taskFromAssignedItem` documents: `sectionKey` is
  // `${documentId}:${sectionId}` and a sentinel section id may contain one.
  const key = str(item.sectionKey);
  const cut = key.indexOf(':');
  const documentId = str(item.documentId) || (cut > 0 ? key.slice(0, cut) : '');
  const sectionId = str(item.sectionId) || (cut > 0 ? key.slice(cut + 1) : '');
  const question = str(item.text);
  if (!itemId || !documentId || !question) return null;

  // Answered is not waiting — and neither is a row somebody withdrew. The
  // answer lives on in the document, which is where the record belongs.
  if (!HITL_OPEN_STATUSES.has(str(item.status))) return null;

  return {
    kind: 'decision',
    id: `hitl:${documentId}:${itemId}`,
    source: 'hitl-item',
    documentId,
    documentTitle: resolveTitle(documentId),
    // Non-null, and it has to be: it is half the address the answer endpoint
    // is reached at. The sentinel `_macro` is what a page-shaped document
    // files these under.
    sectionId: sectionId || null,
    createdAt: str(item.createdAt) || new Date(0).toISOString(),
    question,
    // The row carries no context. Saying nothing is the only honest option;
    // the body has it and the card links to the page.
    context: '',
    askedByName: 'An agent',
    askedBy: 'agent',
    // An agent that asked and has not been answered is stopped by definition.
    blocking: true,
    blockingWhat: 'an agent run',
    dueDate: str(item.dueDate) || null,
    // NOT the callout's `expiresAt`. There is no field for it on a section
    // item, so this surface cannot know whether the asker has stopped waiting
    // — and a null here means "unknown", which renders as no staleness chip
    // rather than as a confident "still live".
    expiresAt: null,
    answerable: DECISION_SOURCES['hitl-item'].answerable,
    // Empty because the row never carried the options. See the header.
    choices: [],
    acceptsComment: true,
  };
}

/** An assigned section item becomes a task. */
export function taskFromAssignedItem(
  item: WireAssignedItem,
  resolveTitle: (documentId: string) => string,
): InboxTask | null {
  const itemId = str(item.itemId) || str(item.id);
  // `sectionKey` is the raw partition key `${documentId}:${sectionId}`; the
  // repository returns it, and it is the only place a documentId appears on
  // rows written before the flat fields were added. Split on the FIRST colon
  // only — a sentinel section id is free to contain one.
  const key = str(item.sectionKey);
  const cut = key.indexOf(':');
  const documentId =
    str(item.documentId) || (cut > 0 ? key.slice(0, cut) : '');
  const sectionId = str(item.sectionId) || (cut > 0 ? key.slice(cut + 1) : '');
  if (!itemId || !documentId) return null;

  // A mirrored callout is a DECISION, not a task, and the difference is the
  // one this module exists to keep — see the header. Without this line every
  // agent question addressed to somebody landed in the action-items lane as a
  // to-do with an Acknowledge button, which would have retired the row for the
  // person while leaving the agent parked: acknowledging is not answering.
  if (str(item.category) === HITL_ITEM_CATEGORY) return null;

  const status = str(item.status);
  // Terminal rows are not waiting on anyone.
  if (status === 'done' || status === 'rejected') return null;

  const priority = str(item.priority);
  return {
    kind: 'task',
    id: `item:${documentId}:${itemId}`,
    source: 'assigned-item',
    documentId,
    documentTitle: resolveTitle(documentId),
    sectionId: sectionId || null,
    createdAt: str(item.createdAt) || new Date(0).toISOString(),
    itemId,
    text: str(item.text),
    status: status === 'acked' ? 'acked' : 'pending',
    priority: priority === 'high' || priority === 'low' ? priority : 'medium',
    dueDate: str(item.dueDate) || null,
  };
}

/**
 * A `doc.mention` from the global activity stream becomes a mention row.
 *
 * Returns null for anything not naming me, and for my own events — you are not
 * notified of mentioning yourself, and the publisher fires on the author's own
 * client, so without this every mention you WRITE lands in your own inbox.
 *
 * The stream is the one genuinely cross-document producer that works today:
 * `activity:broadcast` is a single global channel every client is subscribed
 * to, and every `doc.*` publisher attaches `documentId` and `documentTitle`.
 * Its limit is a horizon, not a filter — `useActivityBus` keeps 100 events and
 * the server retains 200 for 24h — so this lane shows recent mentions, not all
 * of them. `MENTION_HORIZON_NOTE` is what the surface tells the reader.
 */
export function mentionFromActivity(
  event: ActivityEvent,
  me: { userId: string; displayName: string },
): InboxMention | null {
  if (event.eventType !== 'doc.mention') return null;
  if (event.userId && event.userId === me.userId) return null;

  const detail = event.detail ?? {};
  const names = Array.isArray(detail.mentionedNames)
    ? detail.mentionedNames.filter((n): n is string => typeof n === 'string')
    : [];
  const named = names.some(
    (n) => n.toLowerCase() === me.displayName.toLowerCase(),
  );
  if (!named) return null;

  const documentId = str(detail.documentId);
  if (!documentId) return null;

  return {
    kind: 'mention',
    // The activity id is per-delivery, not per-fact: the same mention arrives
    // once optimistically and once as the server echo. Key on the fact — who
    // was named, where, and what was said — so a row cannot appear twice.
    id: `mention:${documentId}:${str(detail.sectionId)}:${formatMentionNames(
      names,
    )}:${str(detail.commentText)}`,
    source: 'activity-mention',
    documentId,
    documentTitle: str(detail.documentTitle),
    sectionId: str(detail.sectionId) || null,
    createdAt: event.timestamp,
    authorName: str(detail.authorName) || event.displayName || 'Someone',
    excerpt: str(detail.commentText),
    sectionTitle: str(detail.sectionTitle),
  };
}

/** Said once, on the surface, so the horizon is a stated limit not a silent one. */
export const MENTION_HORIZON_NOTE =
  'Recent mentions only — the activity stream keeps the last 200 events for 24 hours.';

/**
 * Every mention of me in the stream, newest first, deduped by fact.
 *
 * The stream is already newest-first; the Map keeps the first occurrence of
 * each fact, so a re-delivery cannot displace the original timestamp.
 */
export function mentionsFromActivity(
  events: readonly ActivityEvent[],
  me: { userId: string; displayName: string },
): InboxMention[] {
  const byFact = new Map<string, InboxMention>();
  for (const event of events) {
    const mention = mentionFromActivity(event, me);
    if (mention && !byFact.has(mention.id)) byFact.set(mention.id, mention);
  }
  return [...byFact.values()];
}

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------

export interface InboxCounts {
  decisions: number;
  /** Decisions with something stopped behind them, and not yet expired. */
  blocking: number;
  tasks: number;
  mentions: number;
  total: number;
}

/**
 * What the badge says.
 *
 * Expired decisions are excluded from every count. They are still LISTED —
 * the fact that a question rotted is worth seeing once — but counting them
 * would make the badge a number nobody can drive to zero by working, which is
 * how a badge stops meaning anything.
 */
export function inboxCounts(
  rows: readonly InboxRow[],
  now: number = Date.now(),
): InboxCounts {
  let decisions = 0;
  let blocking = 0;
  let tasks = 0;
  let mentions = 0;

  for (const row of rows) {
    if (row.kind === 'task') { tasks += 1; continue; }
    if (row.kind === 'mention') { mentions += 1; continue; }
    if (decisionStaleness(row, now) === 'expired') continue;
    decisions += 1;
    if (row.blocking) blocking += 1;
  }

  return { decisions, blocking, tasks, mentions, total: decisions + tasks + mentions };
}
