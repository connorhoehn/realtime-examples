// frontend/src/hooks/useDocumentLifecycle.ts
//
// Client for the server-side document review lifecycle.
//
//   GET  /api/documents/:documentId/lifecycle              (optionalAuth)
//   POST /api/documents/:documentId/lifecycle/transitions  (requireAuth)
//
// Why this exists: the app's document status was, until now, a CRDT metadata
// field ("status: final") that any connected client could flip, because
// `crdt:update` has no authorization hook. platform-api owns a real state
// machine — draft -> in_review -> {changes_requested, approved} -> finalized —
// with role gating (owner vs designated reviewer) and a compare-and-swap
// write. This hook is the frontend's door to it, and as of the `finalized`
// work it is the ONLY source of document status: the Y.Doc `meta.status` field
// is no longer read for status anywhere, and no longer written at all.
//
// The one thing the Y.Doc is still consulted for is `legacyCrdtStatus` — see
// `legacyFinalClaim` at the bottom of this file for what that is and why it is
// a claim to be resolved rather than a status to be trusted.
//
// Two contract facts worth knowing before reading further:
//
//  1. The SERVER decides which actions the caller may take. Both endpoints
//     return `availableActions`, computed from the caller's roles on that
//     specific document. We do not re-derive the role model here — a second
//     copy of the transition table on the client is exactly the drift that
//     made the old "Finalize" button a lie.
//
//  2. Refusals are HTTP errors with a `{ error: string }` body, and the server
//     uses 409 for TWO different situations: an illegal move from the current
//     state ("you can't approve a draft") and a lost compare-and-swap
//     ("someone else moved this document while you were looking at it"). Those
//     mean different things to a user, so `classifyFailure` separates them.
//     The server has no machine-readable error code, so the split keys off the
//     concurrency wording the repository produces; see the note there.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';

// ---------------------------------------------------------------------------
// Vocabulary — mirrors platform-api/src/lib/document-lifecycle.ts
// ---------------------------------------------------------------------------

export type DocumentLifecycleStatus =
  | 'draft'
  | 'in_review'
  | 'changes_requested'
  | 'approved'
  /** Terminal. Nothing leaves this state and no role can lift it. */
  | 'finalized';

export type LifecycleAction =
  | 'submit_for_review'
  | 'withdraw'
  | 'approve'
  | 'request_changes'
  | 'revise'
  | 'reopen'
  /** approved -> finalized. Owner-only, irreversible, all reviews satisfied. */
  | 'finalize';

/**
 * States with no way out.
 *
 * This is presentation only — the server never offers an action from a
 * terminal state, so nothing here gates anything. It exists so the UI can say
 * "this is permanent" instead of rendering an empty toolbar and leaving the
 * reader to infer it from an absence.
 */
export const TERMINAL_LIFECYCLE_STATUSES: readonly DocumentLifecycleStatus[] = [
  'finalized',
];

export function isTerminalLifecycleStatus(
  status: DocumentLifecycleStatus | null | undefined,
): boolean {
  return !!status && TERMINAL_LIFECYCLE_STATUSES.includes(status);
}

export interface LifecycleHistoryEntry {
  from: DocumentLifecycleStatus;
  to: DocumentLifecycleStatus;
  action: LifecycleAction;
  actor: string;
  at: string;
  reason?: string;
}

/** The `lifecycle` object returned by both endpoints (service `toView`). */
export interface DocumentLifecycleView {
  documentId: string;
  status: DocumentLifecycleStatus;
  ownerId: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  version: number;
  lastAction?: LifecycleAction;
  lastReason?: string;
  /** Present while the row still carries the pre-lifecycle 'final' value. */
  legacyStatus?: string;
  history: LifecycleHistoryEntry[];
  /** True until the document has a persisted lifecycle row on the server. */
  implicit: boolean;
}

/** A required review request the server considers unsatisfied. */
export interface OutstandingReview {
  requestKey: string;
  reviewerId: string;
  state: string;
  sectionId?: string;
  dueDate?: string;
}

// ---------------------------------------------------------------------------
// Failure model
// ---------------------------------------------------------------------------

/**
 * Why a transition did not happen. The distinction the UI actually needs is
 * `forbidden` ("you may not do this") vs `conflict` ("someone else changed
 * this"), which the server unhelpfully collapses onto 403 and 409-among-409s.
 */
export type LifecycleFailureKind =
  /** 403 (or unauthenticated) — legal move, wrong actor. */
  | 'forbidden'
  /** 400, or a 409 meaning the move is illegal from the current state. */
  | 'invalid'
  /** 409 from the compare-and-swap — the document moved underneath us. */
  | 'conflict'
  /** fetch() rejected: offline, DNS, connection refused. */
  | 'network'
  /** A second transition was requested while one was still in flight. */
  | 'busy'
  /** 5xx or anything unclassifiable. */
  | 'unknown';

export interface LifecycleFailure {
  kind: LifecycleFailureKind;
  /** Ready to render. Never empty. */
  message: string;
  /** The raw server text, when there was one. */
  detail?: string;
  status?: number;
  /**
   * The banner's bold lead when the kind's default is wrong for it: a failed
   * READ changed nothing because it never tried to change anything.
   */
  lead?: string;
  /** A failed read of the status (not a refused change) — retried on its own. */
  read?: boolean;
}

export type TransitionOutcome =
  | { ok: true; from: DocumentLifecycleStatus; to: DocumentLifecycleStatus; action: LifecycleAction }
  | { ok: false; error: LifecycleFailure };

// ---------------------------------------------------------------------------
// Wire shapes
// ---------------------------------------------------------------------------

interface LifecycleGetResponse {
  lifecycle: DocumentLifecycleView;
  availableActions: LifecycleAction[];
  outstandingReviews: OutstandingReview[];
}

interface LifecycleTransitionResponse {
  lifecycle: DocumentLifecycleView;
  from: DocumentLifecycleStatus;
  to: DocumentLifecycleStatus;
  action: LifecycleAction;
  availableActions: LifecycleAction[];
}

// ---------------------------------------------------------------------------
// Failure classification
// ---------------------------------------------------------------------------

/**
 * The concurrency 409 is produced by DocumentLifecycleRepository's
 * LifecycleConcurrencyError, wrapped by the service as
 *
 *   "Document <id> is no longer in state '<from>'. Re-read the document
 *    lifecycle and retry."
 *
 * Every other 409 comes from the pure transition table and means the move was
 * illegal (or reviews are outstanding). There is no error code on the wire to
 * tell them apart, so we match the wording. If platform-api ever adds a code
 * field, switch to it and delete this.
 */
const CONCURRENCY_MARKERS = ['no longer in state', 're-read the document lifecycle'];

function looksLikeConcurrencyLoss(serverMessage: string): boolean {
  const lower = serverMessage.toLowerCase();
  return CONCURRENCY_MARKERS.some((m) => lower.includes(m));
}

const CONFLICT_LEAD = 'Someone else changed this document.';

export function classifyFailure(
  status: number,
  serverMessage: string,
  /**
   * The server's machine-readable code. Preferred over the prose below —
   * the wording fallback exists only for a server that predates the codes,
   * and should be deleted once none can.
   */
  serverCode = '',
): LifecycleFailure {
  const detail = serverMessage.trim();
  const withDetail = (kind: LifecycleFailureKind, message: string): LifecycleFailure => ({
    kind,
    message,
    ...(detail ? { detail } : {}),
    status,
  });

  if (status === 401) {
    return withDetail('forbidden', detail || 'Sign in to change this document’s status.');
  }
  if (status === 403) {
    return withDetail('forbidden', detail || 'You are not allowed to make this change.');
  }
  // Code first. The three 409s — illegal transition, outstanding reviews and a
  // lost compare-and-swap — are indistinguishable by status alone, and telling
  // them apart by wording is what this replaces.
  if (serverCode === 'concurrent_modification') {
    return withDetail('conflict', `${CONFLICT_LEAD} ${detail || 'Reload and try again.'}`.trim());
  }
  if (serverCode === 'illegal_transition' || serverCode === 'reviews_outstanding') {
    return withDetail('invalid', detail || 'That change is not allowed right now.');
  }
  if (status === 409 && looksLikeConcurrencyLoss(detail)) {
    return withDetail(
      'conflict',
      `${CONFLICT_LEAD} ${detail || 'Reload and try again.'}`.trim(),
    );
  }
  if (status === 409 || status === 400) {
    return withDetail('invalid', detail || 'That change is not allowed right now.');
  }
  return withDetail('unknown', detail || `The server rejected the change (${status}).`);
}

/**
 * Read `{ error, code }` off a failed response without letting parsing throw.
 *
 * `code` is the machine-readable half and is what classification should key
 * on. `error` is prose for a human and may be reworded at any time — matching
 * on it is a latent break, which is exactly what this pair replaced.
 */
async function readServerError(res: Response): Promise<{ message: string; code: string }> {
  try {
    const body = (await res.json()) as { error?: unknown; code?: unknown } | null;
    return {
      message: typeof body?.error === 'string' ? body.error : '',
      code: typeof body?.code === 'string' ? body.code : '',
    };
  } catch {
    return { message: '', code: '' };
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The legacy CRDT `status: 'final'` claim
// ---------------------------------------------------------------------------

/**
 * What a pre-lifecycle "final" document looks like once the server owns status.
 *
 * Migration in one sentence: nothing is migrated automatically, because
 * nothing CAN be — and the documents affected are reported as carrying an
 * unverified claim rather than silently treated as either finalized or normal.
 *
 * Why no batch migration exists
 * -----------------------------
 * The old Finalize wrote `status: 'final'` into the Y.Doc's meta map. That
 * value lives only inside the CRDT document; it was never mirrored anywhere
 * the server reads. The `crdt-documents` row carries its own `status` column,
 * but that column is written by the metadata API on a fixed vocabulary and is
 * never fed from the Y.Doc meta map — verified against the live store, where
 * every row reads 'draft' despite Finalize having shipped for months. So there
 * is no server-side query that can even enumerate the affected documents, let
 * alone transition them. A migration job would have to load and parse every
 * Y.Doc, and it still could not answer the question that actually matters:
 * who approved it, and when.
 *
 * What happens to such a document instead
 * ---------------------------------------
 * The server has no lifecycle row for it, so it reports `implicit: true` and
 * status `draft` — and that is the answer the app now shows. The document is
 * editable again. The CRDT 'final' is NOT honoured, because honouring it would
 * mean the server taking a client-asserted value as terminal state, which is
 * precisely the hole this whole change closes.
 *
 * That is a real downgrade for whoever finalized it, so it is surfaced rather
 * than performed quietly: while the claim and the server disagree, the header
 * says so in words and points at the path to make it true. There is
 * deliberately NO "adopt this claim" endpoint — a one-call route from a CRDT
 * string to a terminal server state is the original bug wearing a REST
 * endpoint. The way to finalize such a document is the ordinary one: own it,
 * submit it, have a reviewer approve it, then finalize.
 */
export interface LegacyFinalClaim {
  /** The Y.Doc said 'final'; the server has no record of any transition. */
  unreconciled: true;
  /** What the server actually reports for this document. */
  serverStatus: DocumentLifecycleStatus;
}

/**
 * Reconcile the Y.Doc's legacy status against the server's.
 *
 * Returns a claim ONLY in the exact case that needs explaining: the CRDT says
 * 'final' and the server has never recorded a transition (`implicit`). Once a
 * document has any lifecycle row at all, the server's answer is simply the
 * answer and the stale CRDT string is not worth a word of UI.
 */
export function legacyFinalClaim(
  legacyCrdtStatus: string | null | undefined,
  lifecycle: DocumentLifecycleView | null,
): LegacyFinalClaim | null {
  if (legacyCrdtStatus !== 'final') return null;
  if (!lifecycle || !lifecycle.implicit) return null;
  return { unreconciled: true, serverStatus: lifecycle.status };
}

export interface UseDocumentLifecycleOptions {
  documentId: string | null | undefined;
  idToken: string | null;
  /**
   * The Y.Doc's `meta.status`, passed in ONLY so the pre-lifecycle 'final'
   * claim can be reported. It is never treated as a status and never written
   * back. Omit it and the claim is simply never reported.
   */
  legacyCrdtStatus?: string | null;
}

export interface UseDocumentLifecycleReturn {
  /** Full server view; null until the first successful load. */
  lifecycle: DocumentLifecycleView | null;
  /** Current state, defaulting to 'draft' before the first load. */
  status: DocumentLifecycleStatus;
  /**
   * True when the document is in a state nothing leaves. Equivalent to
   * `availableActions` being empty for EVERY user rather than just this one,
   * which is why it is derived from the status and not from the empty array.
   */
  terminal: boolean;
  /**
   * Set only for a document the old CRDT Finalize marked 'final' that has
   * never had a server transition. See `LegacyFinalClaim`.
   */
  legacyClaim: LegacyFinalClaim | null;
  /** Actions the SERVER says this caller may take right now. */
  availableActions: LifecycleAction[];
  can: (action: LifecycleAction) => boolean;
  outstandingReviews: OutstandingReview[];
  /** True during the initial load / a refresh. */
  loading: boolean;
  /** True while a transition is in flight. Blocks a second submit. */
  transitioning: boolean;
  /** Last failure, from either a load or a transition. */
  error: LifecycleFailure | null;
  /**
   * The platform answered 404 for this document's lifecycle: it has no review
   * status THIS caller can read. platform-api says "not found" both for a
   * document it has no row for and for one the caller may not read under
   * `document:read` (it never tells a stranger which) — while the dev
   * gateway's example identities can open any document's CRDT. Neither is a
   * failure of the page: it is the quiet default — no status pill, no banner,
   * review actions disabled with this as the reason. Cleared by a 200.
   */
  unavailable: boolean;
  clearError: () => void;
  /**
   * Attempt a transition. Resolves with the outcome; never rejects, so a
   * refusal cannot be silently swallowed by a missing catch.
   */
  transition: (action: LifecycleAction, reason?: string) => Promise<TransitionOutcome>;
  /** Re-read the server state (e.g. on a `doc:lifecycle_changed` signal). */
  refresh: () => Promise<void>;
}

export function useDocumentLifecycle(
  options: UseDocumentLifecycleOptions,
): UseDocumentLifecycleReturn {
  const { documentId, idToken, legacyCrdtStatus } = options;

  const [lifecycle, setLifecycle] = useState<DocumentLifecycleView | null>(null);
  const [availableActions, setAvailableActions] = useState<LifecycleAction[]>([]);
  const [outstandingReviews, setOutstandingReviews] = useState<OutstandingReview[]>([]);
  const [loading, setLoading] = useState(false);
  const [transitioning, setTransitioning] = useState(false);
  const [error, setError] = useState<LifecycleFailure | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  // The double-submit guard MUST be a ref: two clicks in the same tick both
  // read the pre-render value of `transitioning` and both would pass.
  const inFlightRef = useRef(false);

  // Bumped on every documentId/token change so a slow response for a document
  // we have navigated away from cannot overwrite fresher state.
  const requestSeqRef = useRef(0);

  const documentIdRef = useRef(documentId);
  const idTokenRef = useRef(idToken);
  useEffect(() => {
    documentIdRef.current = documentId;
    idTokenRef.current = idToken;
  }, [documentId, idToken]);

  const authHeaders = useCallback((json: boolean): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (json) headers['Content-Type'] = 'application/json';
    const token = idTokenRef.current;
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }, []);

  // ---- load -----------------------------------------------------------------

  const load = useCallback(async (): Promise<void> => {
    const id = documentIdRef.current;
    if (!id) return;

    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const res = await fetch(`${PLATFORM_API_URL}/api/documents/${id}/lifecycle`, {
        headers: authHeaders(false),
      });
      if (seq !== requestSeqRef.current) return;

      if (res.status === 404) {
        // No lifecycle this caller can read — the quiet default, not an
        // error (see `unavailable`). No retry: a 404 is an answer.
        setLifecycle(null);
        setAvailableActions([]);
        setOutstandingReviews([]);
        setError(null);
        setUnavailable(true);
        return;
      }
      if (!res.ok) {
        {
          const { message, code } = await readServerError(res);
          const failure = classifyFailure(res.status, message, code);
          // A read, never a change: its lead says so, and a 5xx retries itself.
          setError({ ...failure, lead: 'The document status could not be loaded.', ...(res.status >= 500 ? { read: true } : {}) });
        }
        return;
      }

      const data = (await res.json()) as LifecycleGetResponse;
      if (seq !== requestSeqRef.current) return;

      setLifecycle(data.lifecycle ?? null);
      setAvailableActions(data.availableActions ?? []);
      setOutstandingReviews(data.outstandingReviews ?? []);
      setError(null);
      setUnavailable(false);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      // A read that could not reach the platform (a restart, a blip) is not
      // a refusal. It used to sit on the page as "…so nothing was changed"
      // until the document was reopened, long after the server was back; it
      // now says what it is and retries itself (below), clearing on success.
      setError({
        kind: 'network',
        lead: 'The document status could not be loaded.',
        message: 'The server could not be reached — retrying.',
        detail: err instanceof Error ? err.message : String(err),
        read: true,
      });
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    if (!documentId) {
      requestSeqRef.current++;
      setLifecycle(null);
      setAvailableActions([]);
      setOutstandingReviews([]);
      setUnavailable(false);
      return;
    }
    void load();
    // A read still in flight when the page unmounts (or the document changes)
    // must not land: bumping the sequence makes every check in `load` drop it,
    // including the `finally` that would otherwise setLoading on an unmounted
    // tree — which, after a test environment tears down, throws
    // "window is not defined" as an unhandled rejection.
    // A counter, not a DOM node: bumping its CURRENT value is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { requestSeqRef.current++; };
    // `load` reads documentId/idToken through refs, which the effect above
    // updates first; depending on the raw values is what makes it re-run.
  }, [documentId, idToken, load]);

  // A failed READ retries with backoff (5 s, 10 s, … 60 s) and on reconnect
  // or focus; a success clears the banner. A refused CHANGE is never retried.
  const readFailed = error?.read === true;
  useEffect(() => {
    if (!readFailed || !documentId) return undefined;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      timer = setTimeout(() => { attempt += 1; void load(); schedule(); }, Math.min(60_000, 5_000 * 2 ** attempt));
    };
    schedule();
    const now = () => { void load(); };
    window.addEventListener('online', now);
    window.addEventListener('focus', now);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('online', now);
      window.removeEventListener('focus', now);
    };
  }, [readFailed, documentId, load]);

  // ---- transition -----------------------------------------------------------

  const transition = useCallback(
    async (action: LifecycleAction, reason?: string): Promise<TransitionOutcome> => {
      const id = documentIdRef.current;
      if (!id) {
        return {
          ok: false,
          error: { kind: 'invalid', message: 'No document is open.' },
        };
      }
      if (!idTokenRef.current) {
        const failure: LifecycleFailure = {
          kind: 'forbidden',
          message: 'Sign in to change this document’s status.',
        };
        setError(failure);
        return { ok: false, error: failure };
      }
      if (inFlightRef.current) {
        // Deliberately does NOT overwrite `error` — the user's second click is
        // not a new failure to report, it is a no-op.
        return {
          ok: false,
          error: {
            kind: 'busy',
            message: 'A status change is already in progress.',
          },
        };
      }

      inFlightRef.current = true;
      setTransitioning(true);
      setError(null);

      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/documents/${id}/lifecycle/transitions`,
          {
            method: 'POST',
            headers: authHeaders(true),
            body: JSON.stringify({
              action,
              ...(reason !== undefined ? { reason } : {}),
            }),
          },
        );

        if (!res.ok) {
          const { message: errMessage, code: errCode } = await readServerError(res);
          const failure = classifyFailure(res.status, errMessage, errCode);
          setError(failure);
          // A refusal means our idea of the state may be stale — that is the
          // whole point of the conflict case — so re-read rather than leaving
          // the user staring at buttons the server has already rejected.
          if (failure.kind === 'conflict') void load();
          return { ok: false, error: failure };
        }

        const data = (await res.json()) as LifecycleTransitionResponse;
        setLifecycle(data.lifecycle ?? null);
        setAvailableActions(data.availableActions ?? []);
        return { ok: true, from: data.from, to: data.to, action: data.action };
      } catch (err) {
        const failure: LifecycleFailure = {
          kind: 'network',
          message: 'Could not reach the server. The status was not changed.',
          detail: err instanceof Error ? err.message : String(err),
        };
        setError(failure);
        return { ok: false, error: failure };
      } finally {
        inFlightRef.current = false;
        setTransitioning(false);
      }
    },
    [authHeaders, load],
  );

  const clearError = useCallback(() => { setError(null); }, []);

  const can = useCallback(
    (action: LifecycleAction) => availableActions.includes(action),
    [availableActions],
  );

  const status = lifecycle?.status ?? 'draft';
  const terminal = isTerminalLifecycleStatus(lifecycle?.status);
  const legacyClaim = useMemo(
    () => legacyFinalClaim(legacyCrdtStatus, lifecycle),
    [legacyCrdtStatus, lifecycle],
  );

  return useMemo(
    () => ({
      lifecycle,
      status,
      terminal,
      legacyClaim,
      availableActions,
      can,
      outstandingReviews,
      loading,
      transitioning,
      error,
      unavailable,
      clearError,
      transition,
      refresh: load,
    }),
    [
      lifecycle,
      status,
      terminal,
      legacyClaim,
      availableActions,
      can,
      outstandingReviews,
      loading,
      transitioning,
      error,
      unavailable,
      clearError,
      transition,
      load,
    ],
  );
}
