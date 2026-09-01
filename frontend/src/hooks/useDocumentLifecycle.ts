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
// machine — draft -> in_review -> {changes_requested, approved} — with role
// gating (owner vs designated reviewer) and a compare-and-swap write. This
// hook is the frontend's door to it.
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
  | 'approved';

export type LifecycleAction =
  | 'submit_for_review'
  | 'withdraw'
  | 'approve'
  | 'request_changes'
  | 'revise'
  | 'reopen';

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

export interface UseDocumentLifecycleOptions {
  documentId: string | null | undefined;
  idToken: string | null;
}

export interface UseDocumentLifecycleReturn {
  /** Full server view; null until the first successful load. */
  lifecycle: DocumentLifecycleView | null;
  /** Current state, defaulting to 'draft' before the first load. */
  status: DocumentLifecycleStatus;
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
  const { documentId, idToken } = options;

  const [lifecycle, setLifecycle] = useState<DocumentLifecycleView | null>(null);
  const [availableActions, setAvailableActions] = useState<LifecycleAction[]>([]);
  const [outstandingReviews, setOutstandingReviews] = useState<OutstandingReview[]>([]);
  const [loading, setLoading] = useState(false);
  const [transitioning, setTransitioning] = useState(false);
  const [error, setError] = useState<LifecycleFailure | null>(null);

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

      if (!res.ok) {
        {
          const { message, code } = await readServerError(res);
          setError(classifyFailure(res.status, message, code));
        }
        return;
      }

      const data = (await res.json()) as LifecycleGetResponse;
      if (seq !== requestSeqRef.current) return;

      setLifecycle(data.lifecycle ?? null);
      setAvailableActions(data.availableActions ?? []);
      setOutstandingReviews(data.outstandingReviews ?? []);
      setError(null);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError({
        kind: 'network',
        message: 'Could not reach the server to read the document status.',
        detail: err instanceof Error ? err.message : String(err),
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
      return;
    }
    void load();
    // `load` reads documentId/idToken through refs, which the effect above
    // updates first; depending on the raw values is what makes it re-run.
  }, [documentId, idToken, load]);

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

  return useMemo(
    () => ({
      lifecycle,
      status,
      availableActions,
      can,
      outstandingReviews,
      loading,
      transitioning,
      error,
      clearError,
      transition,
      refresh: load,
    }),
    [
      lifecycle,
      status,
      availableActions,
      can,
      outstandingReviews,
      loading,
      transitioning,
      error,
      clearError,
      transition,
      load,
    ],
  );
}
