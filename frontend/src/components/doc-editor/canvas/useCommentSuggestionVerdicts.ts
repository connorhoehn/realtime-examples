// Resolve on ACCEPT, not on suggest (WS-J polish).
//
// A comment handed to the agent ("Ask agent") gets a run that writes a
// SUGGESTION. The comment is settled from the person's verdict on it: when a
// suggestion is accepted or rejected in this document (margin card, review
// pane — anything that goes through the suggestion context), every root
// comment whose `agentRequest` names that suggestion key is reported to
// `POST /api/pipelines/:id/runs/:runId/review`. The route records the verdict
// on the run and publishes `pipeline:run:reviewed`; platform-api's
// CommentAgentResolver (every replica) then writes ONE reply and — on Accept
// with "Resolve when applied" — resolves the thread. The resolve is the
// server's, not this tab's: nothing here writes the comment.
//
// NFR #213/#214: a per-run key names exactly one run; the verdict is kept in an
// outbox from the click, sent with keepalive (and applyServerSide, so the marks
// resolve even if this tab's Yjs update never left), and replayed on reload.
//
// The same verdict may also be reported by the conversation's run card
// (useRunSuggestionReview); the route answers a repeat of the SAME decision
// with the record that stands, and the comment settle is a compare-and-set.

import { useEffect, useRef } from 'react';
import { useSuggestionModeOptional } from '../../../editor/suggestions/SuggestionModeContext';
import { reviewRun } from '../../../hooks/useAgentRunStatus';
import type { CommentThread } from '../../../types/document';
import { PLATFORM_API_URL } from '../../../utils/platformApi';
import { suggestionKeyRunId } from '../../../editor/suggestions/runSuggestionKey';
import {
  addPendingReview, isFinalAnswer, pendingReviewsFor, removePendingReview, type PendingReview,
} from '../../../hooks/reviewOutbox';

export interface CommentVerdictTarget {
  runId: string;
  pipelineId: string;
  suggestionKey: string;
}

type RowWithRequest = Pick<CommentThread, 'agentRequest'>;

/**
 * Rows whose run wrote `suggestionKey` and still await a verdict, once per run. Pure.
 *
 * NFR #213: a per-run key (`agent:haiku~<runId>@…`) names its run, so only that
 * run's row matches — even while it is still `pending` (the reviewer beat the
 * terminal event). A LEGACY key (`agent:haiku@<bucket>`) was shared by every
 * run in its ten-minute bucket; when more than one run claims it we cannot
 * prove which run the reader meant, and settle nothing.
 */
export function rowsAwaitingVerdict(rows: Iterable<RowWithRequest>, suggestionKey: string): CommentVerdictTarget[] {
  const keyRun = suggestionKeyRunId(suggestionKey);
  const out: CommentVerdictTarget[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const req = row.agentRequest;
    if (!req || seen.has(req.runId)) continue;
    if (keyRun) {
      if (req.runId !== keyRun || (req.state !== 'suggested' && req.state !== 'pending')) continue;
    } else if (req.state !== 'suggested' || req.suggestionKey !== suggestionKey) continue;
    seen.add(req.runId);
    out.push({ runId: req.runId, pipelineId: req.pipelineId, suggestionKey });
  }
  return keyRun || out.length <= 1 ? out : [];
}

/** Has this key's verdict been settled on the server (or can it never be)? Pure. */
export function verdictSettled(rows: Iterable<RowWithRequest>, suggestionKey: string): boolean {
  const keyRun = suggestionKeyRunId(suggestionKey);
  for (const row of rows) {
    const req = row.agentRequest;
    if (!req) continue;
    const mine = keyRun ? req.runId === keyRun : req.suggestionKey === suggestionKey;
    if (mine && (req.state === 'pending' || req.state === 'suggested')) return false;
  }
  return true;
}

const roots = (comments: Record<string, CommentThread[]>) => Object.values(comments).flat();

/** Root comments (as the page holds them) waiting on a verdict for `suggestionKey`. Pure. */
export function commentsAwaitingVerdict(
  comments: Record<string, CommentThread[]>,
  suggestionKey: string,
): CommentVerdictTarget[] {
  return rowsAwaitingVerdict(roots(comments), suggestionKey);
}

/** Is any thread still waiting on its agent run (so a verdict now may be for it)? Pure. */
export function hasOpenAgentRequest(comments: Record<string, CommentThread[]>): boolean {
  return roots(comments).some((t) => t.agentRequest?.state === 'pending' || t.agentRequest?.state === 'suggested');
}

/** The document's comment rows straight from platform-api — the truth when the socket's copy lags. */
async function fetchRows(documentId: string, idToken: string): Promise<RowWithRequest[]> {
  const out: RowWithRequest[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const res = await fetch(`${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/comments${query}`, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) return out;
    const data = (await res.json()) as { comments?: RowWithRequest[]; nextCursor?: string };
    out.push(...(data.comments ?? []));
    cursor = data.nextCursor;
    if (!cursor) break;
  }
  return out;
}

const RETRY_MS = [0, 1500, 4000];

export interface UseCommentSuggestionVerdictsOptions {
  documentId: string;
  comments: Record<string, CommentThread[]>;
  idToken: string | null;
  /** The reviewer's display name — the reply says "Suggestion rejected by <name>". */
  byName: string;
}

export function useCommentSuggestionVerdicts({ documentId, comments, idToken, byName }: UseCommentSuggestionVerdictsOptions): void {
  const ctx = useSuggestionModeOptional();
  const latest = useRef({ documentId, comments, idToken, byName });
  latest.current = { documentId, comments, idToken, byName };
  const sent = useRef(new Set<string>());

  /** Send one owed verdict to every run it names; the outbox entry goes when the server answers for good. */
  const deliver = useRef((pending: PendingReview, token: string, targets: CommentVerdictTarget[]) => {
    const { documentId: docId, suggestionKey, decision, byName: name } = pending;
    if (!targets.length) return;
    let open = targets.length;
    const done = () => { if (--open === 0) removePendingReview(docId, suggestionKey); };
    for (const target of targets) {
      const guard = `${target.runId}:${decision}`;
      if (sent.current.has(guard)) { done(); continue; }
      sent.current.add(guard);
      void reviewRun(token, {
        pipelineId: target.pipelineId,
        runId: target.runId,
        decision,
        suggestionKey,
        documentId: docId,
        byName: name,
        // NFR #214: the editor resolved the marks, but its Yjs update may not
        // leave before the tab does. A per-run key is safe to resolve again
        // server-side (only this run's marks; a no-op if already gone; one
        // resolve run per run however often this is sent). A legacy key is not.
        ...(suggestionKeyRunId(suggestionKey) ? { applyServerSide: true } : {}),
      }).then(done, (err: unknown) => {
        // 409: the opposite verdict landed first (another reader, the run
        // card) — the record that stands is the one the comment reflects.
        // A network failure or 5xx stays in the outbox for the next open.
        sent.current.delete(guard);
        if (isFinalAnswer(err)) done();
      });
    }
  });

  /** Resolve an owed verdict against the server's rows (the page's copy lagged, or this is a replay). */
  const resolveFromServer = useRef(async (pending: PendingReview, token: string, retry: readonly number[]) => {
    for (const wait of retry) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      const rows = await fetchRows(pending.documentId, token).catch(() => null);
      if (!rows) continue;
      const targets = rowsAwaitingVerdict(rows, pending.suggestionKey);
      if (targets.length) { deliver.current(pending, token, targets); return; }
      if (verdictSettled(rows, pending.suggestionKey)) { removePendingReview(pending.documentId, pending.suggestionKey); return; }
    }
    // A legacy key several runs share never becomes provable; stop owing it.
    if (!suggestionKeyRunId(pending.suggestionKey)) removePendingReview(pending.documentId, pending.suggestionKey);
  });

  useEffect(() => {
    if (!ctx) return undefined;
    return ctx.onResolved(({ suggestionKey, decision }) => {
      const { documentId: docId, comments: now, idToken: token, byName: name } = latest.current;
      if (!token) return;
      const local = commentsAwaitingVerdict(now, suggestionKey);
      // A plain suggestion (a person's, no run behind it) costs nothing.
      const mayBeARun = local.length > 0 || suggestionKeyRunId(suggestionKey) !== null || hasOpenAgentRequest(now);
      if (!mayBeARun) return;
      // NFR #214: owed from the click — written before anything is sent.
      const pending: PendingReview = { documentId: docId, suggestionKey, decision, byName: name, at: Date.now() };
      addPendingReview(pending);
      if (local.length) { deliver.current(pending, token, local); return; }
      // The page's copy can lag the row: the verdict came before the socket
      // delivered the request, or before the run's terminal event wrote it.
      void resolveFromServer.current(pending, token, RETRY_MS);
    });
  }, [ctx]);

  // NFR #214: replay what an earlier page owed this document (closed before
  // its POST was answered). Idempotent server-side, per run.
  useEffect(() => {
    if (!idToken) return;
    for (const pending of pendingReviewsFor(documentId)) {
      void resolveFromServer.current(pending, idToken, [0]);
    }
  }, [documentId, idToken]);
}

export default useCommentSuggestionVerdicts;
