// Everything waiting on me, from every document, gathered from the three
// places that can actually answer that question today.
//
// ===========================================================================
// The three producers, and why exactly these three
// ===========================================================================
//
// The rule this hook is built to obey: an inbox that renders beautifully and
// is always empty is worse than no inbox, because it teaches people there is
// nothing to do. So every lane here is wired to something that exists, and the
// one lane that cannot report says so out loud rather than showing zero.
//
//  1. DECISIONS — `GET /api/reviews/mine` → `requests`.
//     Cross-document review requests ADDRESSED to the caller, with
//     `required` (does anything block on it), `dueDate` (when it goes stale)
//     and `note` (the question). It had no consumer in the app before this
//     one. Answering is a real endpoint — see `answerDecision`.
//
//  2. TASKS — `GET /api/items/mine`.
//     A real cross-document query on a real GSI, and it now answers. It used
//     to return nothing for everyone for the reason recorded in
//     `ASSIGNEE_KEY_MISMATCH` — the app assigned by display name and the
//     endpoint queried by Cognito sub. Assignments now carry `assigneeId` and
//     the query is keyed on it, so an empty answer means empty.
//
//     `tasksUnreportable` survives the fix and is now driven by whether THIS
//     fetch succeeded: an empty list from a request that failed must never be
//     drawn as "you are all clear". That is the same rule as before, applied
//     to the failure that can still happen rather than to one that can't.
//
//  3. MENTIONS — the global activity stream, already in memory.
//     `activity:broadcast` is a single channel every client is subscribed to,
//     and every `doc.*` publisher attaches `documentId`/`documentTitle`. No
//     fetch, no new backend, works today. Bounded by the stream's retention
//     rather than by a query, which is why it is labelled as recent-only.
//
//     `/api/items/mine` now answers TWO lanes, not one. A row's `category`
//     decides which: `hitl` rows are mirrored agent callouts and become
//     DECISIONS (see `decisionFromHitlItem`); everything else is a task. One
//     fetch, split — a second endpoint would have been a second thing to keep
//     in sync for no new information.
//
// Still deliberately NOT a producer: the document BODY. A `macro:hitl` callout
// or a `macro:action-items` checklist lives in a Y.Doc, and nothing outside an
// open editor can read one — there is no server-side Y.Doc, there is no
// `GET /api/documents` returning bodies (the document list is a CRDT
// WebSocket action carrying metadata only), and opening every document's Y.Doc
// to scan for macros is O(all documents) of CRDT sync to draw one list.
//
// That is why the callout MIRRORS itself into a section item on insert, which
// is the shape `MACRO_ITEM_SENTINEL_SECTION` in `inboxModel` describes and
// `useHitlMirror` implements. The body stays the record; the row is what makes
// it visible from here.
//
// ===========================================================================
// Why it refetches on activity rather than polling
// ===========================================================================
//
// Both endpoints are point-in-time reads, and the events that change their
// answers already arrive on a socket this app is holding open. So the refresh
// trigger is the activity stream itself: a `doc.lifecycle`, `doc.review_*` or
// `doc.add_item` anywhere means somebody's queue may have changed, and that is
// a far better signal than a timer — it is immediate when something happened
// and silent when nothing did.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { PLATFORM_API_URL } from '../utils/platformApi';
import type { ActivityEvent } from './useActivityBus';
import {
  decisionFromHitlItem,
  decisionFromHitlMacro,
  decisionFromReviewRequest,
  inboxCounts,
  mentionsFromActivity,
  sortDecisions,
  sortTasks,
  taskFromAssignedItem,
  TASK_LANE_BLOCKED,
  type InboxCounts,
  type InboxDecision,
  type InboxMention,
  type InboxRow,
  type HitlMacroPayload,
  type InboxTask,
  type WireAssignedItem,
  type WireReviewRequest,
} from '../components/inbox/inboxModel';

/**
 * One `macro:hitl` callout, located.
 *
 * The seam for a caller that has a document body IN HAND — it parsed the
 * callout out of an open editor and knows more than the mirror row does.
 * Nothing in this app supplies these today, and the seam is kept because the
 * important half of it is the REFUSAL: a body-only callout renders as
 * unanswerable, with no composer, by construction, since nothing outside an
 * open editor can write a Y.Doc.
 *
 * The answerable path is the mirror row, which needs no caller at all: it
 * arrives on `/api/items/mine` with `category: 'hitl'`. Where both describe
 * the same callout the decisions memo collapses them and keeps the answerable
 * one.
 */
export interface MacroCalloutInput {
  documentId: string;
  sectionId?: string | null;
  payload: HitlMacroPayload;
}

/**
 * Activity events that can change what is in somebody's queue.
 *
 * Kept short for the same reason `roomNotice`'s relay list is short: this is a
 * refetch trigger, and a list that includes every event type turns an active
 * editing session into a request storm. Commenting on a paragraph cannot
 * change whether a review is assigned to you; finishing a review can.
 */
const REFRESH_ON = new Set([
  'doc.lifecycle',
  'doc.review_requested',
  'doc.review_approved',
  'doc.review_changes_requested',
  'doc.add_item',
  'doc.ack',
]);

/** Coalesce a burst of events into one refetch. */
const REFRESH_DEBOUNCE_MS = 750;

/** Stable identity, so an omitted `macroCallouts` cannot re-run the memo. */
const EMPTY_CALLOUTS: readonly MacroCalloutInput[] = [];

export interface UseInboxItemsOptions {
  idToken: string | null;
  /** The caller. `userId` must be the same id the activity bus stamps events with. */
  userId: string;
  displayName: string;
  /** The live global activity stream, straight from `useActivityBus`. */
  activityEvents: readonly ActivityEvent[];
  /**
   * Document id → title, from the CRDT document list. A missing title is
   * normal (the list may not have arrived) and is never a reason to drop a
   * row — the renderer says "a document" instead.
   */
  documentTitles: Readonly<Record<string, string>>;
  /**
   * Agent callouts parsed out of document bodies, when the caller has any.
   * See `MacroCalloutInput` — this is a seam, not a producer.
   */
  macroCallouts?: readonly MacroCalloutInput[];
}

/** What `answerDecision` and `ackTask` report. Never a bare boolean. */
export interface WriteOutcome {
  ok: boolean;
  /** Present when `ok` is false. Shown to the person who pressed the button. */
  message?: string;
}

export interface UseInboxItemsReturn {
  decisions: InboxDecision[];
  tasks: InboxTask[];
  mentions: InboxMention[];
  rows: InboxRow[];
  counts: InboxCounts;
  loading: boolean;
  /** Non-null when a lane failed to load. The lane shows the reason, not zero. */
  error: string | null;
  /**
   * True when the task lane cannot report — either structurally (see
   * `ASSIGNEE_KEY_MISMATCH`, now fixed) or because this load of
   * `/api/items/mine` failed. The surface must say "cannot report" rather than
   * draw an empty state that reads as "nothing assigned to you".
   */
  tasksUnreportable: boolean;
  refresh: () => void;
  /**
   * Deliver an answer. `choiceId` is the literal `state` the endpoint expects,
   * carried on the choice so a label change cannot desync it.
   *
   * For a decision with NO choices — an agent callout reached through its
   * mirror row, which cannot carry options — the answer is the `comment`
   * instead, and `choiceId` is ignored. That asymmetry is the row's, not this
   * hook's: see `decisionFromHitlItem`.
   *
   * Refuses rather than pretends when the decision is not answerable — the
   * model's `answerable` is checked here too, so even a caller that ignored it
   * cannot produce a silent no-op.
   */
  answerDecision: (
    decision: InboxDecision,
    choiceId: string,
    comment?: string,
  ) => Promise<WriteOutcome>;
  /** Acknowledge an assigned item. A real endpoint; records `ackedBy`. */
  ackTask: (task: InboxTask) => Promise<WriteOutcome>;
}

function authHeaders(idToken: string | null): Record<string, string> {
  return idToken
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` }
    : { 'Content-Type': 'application/json' };
}

/** The server's message when it bothered to send one, else something honest. */
async function failureMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string; message?: string };
    return body.error ?? body.message ?? `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

export function useInboxItems(options: UseInboxItemsOptions): UseInboxItemsReturn {
  const {
    idToken,
    userId,
    displayName,
    activityEvents,
    documentTitles,
    macroCallouts = EMPTY_CALLOUTS,
  } = options;

  const [requests, setRequests] = useState<WireReviewRequest[]>([]);
  const [items, setItems] = useState<WireAssignedItem[]>([]);
  // How the LAST attempt at the tasks query went. Tracked separately from
  // `error`, which is one string across both lanes: a failed decisions fetch
  // must not make the task lane claim it cannot report, and a failed tasks
  // fetch must not let it claim you are clear.
  //
  // 'idle' — not asked yet. Deliberately NOT "cannot report": every lane here
  // draws its empty state while the first load is in flight, and a warning
  // banner that flashes on every mount would train people to ignore it.
  const [tasksLoad, setTasksLoad] = useState<'idle' | 'ok' | 'failed'>('idle');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const refresh = useCallback(() => setReloadNonce((n) => n + 1), []);

  // ---- Load the two queried lanes -----------------------------------------
  //
  // One effect, both requests in parallel, and a generation guard rather than
  // an AbortController: a refetch triggered by activity can overlap the one in
  // flight, and the risk being defended against is an OLD response landing
  // last and reinstating rows that have since been answered.
  const generationRef = useRef(0);

  useEffect(() => {
    if (!idToken) {
      setRequests([]);
      setItems([]);
      // Signed out is not "nothing assigned to you" — nobody asked.
      setTasksLoad('idle');
      return;
    }

    const generation = ++generationRef.current;
    setLoading(true);

    const headers = authHeaders(idToken);

    const loadReviews = fetch(`${PLATFORM_API_URL}/api/reviews/mine?state=pending`, { headers })
      .then(async (res) => {
        if (!res.ok) throw new Error(await failureMessage(res, 'Could not load decisions'));
        const body = (await res.json()) as { requests?: WireReviewRequest[] };
        return body.requests ?? [];
      });

    const loadItems = fetch(`${PLATFORM_API_URL}/api/items/mine`, { headers })
      .then(async (res) => {
        if (!res.ok) throw new Error(await failureMessage(res, 'Could not load tasks'));
        const body = (await res.json()) as { items?: WireAssignedItem[] };
        return body.items ?? [];
      });

    Promise.allSettled([loadReviews, loadItems]).then(([reviewResult, itemResult]) => {
      if (generation !== generationRef.current) return;

      const failures: string[] = [];
      if (reviewResult.status === 'fulfilled') setRequests(reviewResult.value);
      else failures.push((reviewResult.reason as Error).message);

      if (itemResult.status === 'fulfilled') {
        setItems(itemResult.value);
        setTasksLoad('ok');
      } else {
        setItems([]);
        setTasksLoad('failed');
        failures.push((itemResult.reason as Error).message);
      }

      // A lane that failed reports its reason. Falling back to an empty list
      // silently would render exactly like "nothing is waiting on you", which
      // is the one wrong answer this surface can give.
      setError(failures.length > 0 ? failures.join(' · ') : null);
      setLoading(false);
    });
  }, [idToken, reloadNonce]);

  // ---- Refetch when the stream says a queue may have moved -----------------
  //
  // Keyed on the newest RELEVANT event rather than on the array: the activity
  // list changes on every comment and typing notice, and re-running on those
  // would refetch both endpoints several times a minute during normal editing.
  const refreshSignal = useMemo(() => {
    const hit = activityEvents.find((e) => REFRESH_ON.has(e.eventType));
    return hit ? `${hit.eventType}:${hit.timestamp}` : '';
  }, [activityEvents]);

  const firstSignalRef = useRef<string | null>(null);
  useEffect(() => {
    if (!refreshSignal) return;
    // The signal present on mount describes something that happened before we
    // loaded; the initial fetch already covers it.
    if (firstSignalRef.current === null) {
      firstSignalRef.current = refreshSignal;
      return;
    }
    if (firstSignalRef.current === refreshSignal) return;
    firstSignalRef.current = refreshSignal;
    const timer = setTimeout(refresh, REFRESH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [refreshSignal, refresh]);

  // ---- Normalize -----------------------------------------------------------

  const resolveTitle = useCallback(
    (documentId: string) => documentTitles[documentId] ?? '',
    [documentTitles],
  );

  // People's requests and agents' callouts share one lane and one ordering:
  // what a person should answer next does not depend on who asked. What DOES
  // depend on the asker is whether an answer can be delivered at all, and that
  // is carried per-decision by `answerable`.
  const decisions = useMemo(() => {
    const fromReviews = requests
      .map((r) => decisionFromReviewRequest(r, resolveTitle(r.documentId)))
      .filter((d): d is InboxDecision => d !== null);

    // Agent callouts, from their MIRROR ROWS — the lane this hook's header
    // used to say could not exist. It can now: the callout dual-writes a
    // section item under the `_macro` sentinel, and `/api/items/mine` is a
    // real cross-document query keyed on the addressee. Same fetch as the
    // tasks lane, split by `category` rather than fetched twice.
    const fromItems = items
      .map((i) => decisionFromHitlItem(i, resolveTitle))
      .filter((d): d is InboxDecision => d !== null);

    const fromMacros = macroCallouts
      .map((c) =>
        decisionFromHitlMacro(c.payload, {
          documentId: c.documentId,
          documentTitle: resolveTitle(c.documentId),
          sectionId: c.sectionId ?? null,
        }),
      )
      .filter((d): d is InboxDecision => d !== null);

    // One callout, one row. A caller that supplies `macroCallouts` for a
    // document it has open will describe the same callout twice — once from
    // the body and once from its mirror — and both normalizers mint the same
    // id on purpose so this can collapse them. The ANSWERABLE one wins: the
    // body-derived row knows more (the options, the expiry) but can deliver
    // nothing, and a card that cannot act is the worse of the two to keep.
    const byId = new Map<string, InboxDecision>();
    for (const decision of [...fromReviews, ...fromMacros, ...fromItems]) {
      const existing = byId.get(decision.id);
      if (existing && existing.answerable && !decision.answerable) continue;
      byId.set(decision.id, decision);
    }

    return sortDecisions([...byId.values()]);
  }, [requests, items, macroCallouts, resolveTitle]);

  const tasks = useMemo(
    () =>
      sortTasks(
        items
          .map((i) => taskFromAssignedItem(i, resolveTitle))
          .filter((t): t is InboxTask => t !== null),
      ),
    [items, resolveTitle],
  );

  const mentions = useMemo(
    () => mentionsFromActivity(activityEvents, { userId, displayName }),
    [activityEvents, userId, displayName],
  );

  const rows = useMemo<InboxRow[]>(
    () => [...decisions, ...tasks, ...mentions],
    [decisions, tasks, mentions],
  );

  const counts = useMemo(() => inboxCounts(rows), [rows]);

  // ---- Writes --------------------------------------------------------------

  const answerDecision = useCallback(
    async (
      decision: InboxDecision,
      choiceId: string,
      comment?: string,
    ): Promise<WriteOutcome> => {
      // Belt and braces against the failure this whole surface is designed to
      // avoid. The model already withholds `choices` from an unanswerable
      // decision, so no card can offer the control; if one somehow calls in
      // anyway, it is told no rather than handed a resolved promise.
      if (!decision.answerable) {
        return {
          ok: false,
          message:
            'This callout lives in the document body and has no write path from here. Open the document to answer it.',
        };
      }
      if (!idToken) return { ok: false, message: 'Not signed in.' };

      // ---- An agent's callout, through its mirror row --------------------
      //
      // A different endpoint and a different shape of answer: the row carries
      // no options, so there is no `choiceId` to send — the answer IS the
      // prose. The server refuses anyone who is not the addressee and any row
      // that is no longer waiting, which is what makes this control honest;
      // both come back here as a message the card shows.
      if (decision.source === 'hitl-item') {
        const answer = (comment ?? choiceId).trim();
        if (!answer) return { ok: false, message: 'Type an answer first.' };
        if (!decision.sectionId) {
          return { ok: false, message: 'This callout has no section to address.' };
        }
        // Same offset slice the review branch uses and for the same reason:
        // the tail after `hitl:<documentId>:` is the item id, and an item id
        // is allowed to contain a colon.
        const prefix = `hitl:${decision.documentId}:`;
        if (!decision.id.startsWith(prefix)) {
          return { ok: false, message: 'This callout has no addressable key.' };
        }
        const itemId = decision.id.slice(prefix.length);
        try {
          const res = await fetch(
            `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(
              decision.documentId,
            )}/sections/${encodeURIComponent(
              decision.sectionId,
            )}/items/${encodeURIComponent(itemId)}/answer`,
            {
              method: 'POST',
              headers: authHeaders(idToken),
              body: JSON.stringify({ answer }),
            },
          );
          if (!res.ok) {
            return { ok: false, message: await failureMessage(res, 'Could not record the answer') };
          }
          // Re-read rather than dropping the row here: the endpoint also
          // publishes to the document's channel, and anyone with the page open
          // is writing the same answer into the body right now.
          refresh();
          return { ok: true };
        } catch (err) {
          return { ok: false, message: (err as Error).message };
        }
      }

      // The id after the `review:<documentId>:` namespace IS the requestKey,
      // which itself contains a colon (`<scope>:<reviewerId>`) — so the tail
      // is taken by offset, never by splitting on every colon.
      const prefix = `review:${decision.documentId}:`;
      if (!decision.id.startsWith(prefix)) {
        return { ok: false, message: 'This decision has no addressable key.' };
      }
      const requestKey = decision.id.slice(prefix.length);

      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(
            decision.documentId,
          )}/review-requests/${encodeURIComponent(requestKey)}`,
          {
            method: 'PATCH',
            headers: authHeaders(idToken),
            body: JSON.stringify({
              state: choiceId,
              ...(comment && comment.trim() ? { comment: comment.trim() } : {}),
            }),
          },
        );
        if (!res.ok) {
          return { ok: false, message: await failureMessage(res, 'Could not record the answer') };
        }
        // Re-read rather than removing the row locally: the response also
        // recomputes the document's lifecycle, and other people's answers may
        // have landed alongside this one.
        refresh();
        return { ok: true };
      } catch (err) {
        return { ok: false, message: (err as Error).message };
      }
    },
    [idToken, refresh],
  );

  const ackTask = useCallback(
    async (task: InboxTask): Promise<WriteOutcome> => {
      if (!idToken) return { ok: false, message: 'Not signed in.' };
      if (!task.sectionId) {
        return { ok: false, message: 'This item has no section to address.' };
      }
      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(
            task.documentId,
          )}/sections/${encodeURIComponent(task.sectionId)}/items/${encodeURIComponent(
            task.itemId,
          )}/ack`,
          { method: 'POST', headers: authHeaders(idToken) },
        );
        if (!res.ok) {
          return { ok: false, message: await failureMessage(res, 'Could not acknowledge') };
        }
        refresh();
        return { ok: true };
      } catch (err) {
        return { ok: false, message: (err as Error).message };
      }
    },
    [idToken, refresh],
  );

  return {
    decisions,
    tasks,
    mentions,
    rows,
    counts,
    loading,
    error,
    // Only meaningful once the query has actually run and come back empty.
    // Only ever true over an EMPTY lane — rows on screen are their own proof
    // the lane can report, whatever else failed.
    tasksUnreportable: (TASK_LANE_BLOCKED || tasksLoad === 'failed') && tasks.length === 0,
    refresh,
    answerDecision,
    ackTask,
  };
}

export default useInboxItems;
