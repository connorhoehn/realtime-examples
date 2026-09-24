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
// The same verdict may also be reported by the conversation's run card
// (useRunSuggestionReview); the route answers a repeat of the SAME decision
// with the record that stands, and the comment settle is a compare-and-set.

import { useEffect, useRef } from 'react';
import { useSuggestionModeOptional } from '../../../editor/suggestions/SuggestionModeContext';
import { reviewRun } from '../../../hooks/useAgentRunStatus';
import type { CommentThread } from '../../../types/document';
import { PLATFORM_API_URL } from '../../../utils/platformApi';

export interface CommentVerdictTarget {
  runId: string;
  pipelineId: string;
  suggestionKey: string;
}

type RowWithRequest = Pick<CommentThread, 'agentRequest'>;

/** Rows whose run suggested under `suggestionKey` and still await a verdict, once per run. Pure. */
export function rowsAwaitingVerdict(rows: Iterable<RowWithRequest>, suggestionKey: string): CommentVerdictTarget[] {
  const out: CommentVerdictTarget[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const req = row.agentRequest;
    if (!req || req.state !== 'suggested' || req.suggestionKey !== suggestionKey) continue;
    if (seen.has(req.runId)) continue;
    seen.add(req.runId);
    out.push({ runId: req.runId, pipelineId: req.pipelineId, suggestionKey });
  }
  return out;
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

  useEffect(() => {
    if (!ctx) return undefined;
    return ctx.onResolved(({ suggestionKey, decision }) => {
      const { documentId: docId, comments: now, idToken: token, byName: name } = latest.current;
      if (!token) return;
      const report = (targets: CommentVerdictTarget[]) => {
        for (const target of targets) {
          const guard = `${target.runId}:${decision}`;
          if (sent.current.has(guard)) continue;
          sent.current.add(guard);
          void reviewRun(token, {
            pipelineId: target.pipelineId,
            runId: target.runId,
            decision,
            suggestionKey,
            documentId: docId,
            byName: name,
          }).catch(() => {
            // 409: the opposite verdict landed first (another reader, the run
            // card) — the record that stands is the one the comment reflects.
            sent.current.delete(guard);
          });
        }
      };
      const local = commentsAwaitingVerdict(now, suggestionKey);
      if (local.length) { report(local); return; }
      // The page's copy can lag the row: the verdict came before the socket
      // delivered `suggested` (a quick reviewer), or before the run's terminal
      // event wrote it at all. Ask the server, a few times, but only while some
      // thread is waiting on a run — a plain suggestion costs nothing.
      if (!hasOpenAgentRequest(now)) return;
      void (async () => {
        for (const wait of RETRY_MS) {
          if (wait) await new Promise((r) => setTimeout(r, wait));
          const rows = await fetchRows(docId, token).catch(() => [] as RowWithRequest[]);
          const targets = rowsAwaitingVerdict(rows, suggestionKey);
          if (targets.length) { report(targets); return; }
          if (!rows.some((r) => r.agentRequest?.state === 'pending')) return;
        }
      })();
    });
  }, [ctx]);
}

export default useCommentSuggestionVerdicts;
