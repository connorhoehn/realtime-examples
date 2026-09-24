// frontend/src/hooks/useRunSuggestionReview.ts
//
// Keeps a run's CARD and the run's SUGGESTIONS telling the same story.
//
// THE BUG THIS EXISTS FOR
//
// An agent run that edits in `mode: 'suggest'` leaves tracked changes in the
// document and a card in the conversation. Both offer the same decision, and
// they used to take it by completely different routes:
//
//   * The card POSTed `/api/pipelines/:id/runs/:runId/review`, which is what
//     writes the run's `review` field — the record.
//   * The margin ran an editor transaction and told nobody.
//
// So resolving in the margin left the card offering Accept and Reject forever,
// and pressing Accept there did real damage: it started a `document-agent-review`
// run whose `acceptSuggestion` found no marks under that key and no-opped, wrote
// `review: { decision: 'accept' }` onto a run whose change had been REJECTED,
// flipped the card to a green "Accepted by <name>", and claimed in a toast that
// the suggestions were being applied. The one guard on the route — "run X was
// already reviewed" — could not see a margin resolve at all.
//
// THE JOIN
//
// The link between a suggestion and the run that wrote it is the suggestion KEY
// (`${user}@${bucket}`): the pipeline's apply step reports it as its
// `suggestionKey` output, and that surfaces on the run's status as
// `suggestion.key`. It is a one-way link — from a run you can find its key, but
// nothing in the document's marks names a run — so the reverse index is built
// here, over the runs this conversation already tracks for its cards.
//
// Since NFR #213 each run writes its own key (`agent:haiku~<runId>@<ms>`), so
// the join is one-to-one. Keys written before that (`agent:haiku@<ten-minute
// bucket>`) could be shared by two runs; such a key is recorded on a run only
// when exactly one tracked run holds it.
//
// WHICH WAY THE DECISION TRAVELS
//
// Both surfaces now do the same thing when the document is open: resolve the
// marks through the editor, and record the verdict on the run with
// `applyServerSide` OFF — the route's own "the reviewer had the page open"
// path. Nothing is sent in to re-do what the editor already did. The server
// only applies the decision itself (`applyServerSide: true`) when the marks are
// genuinely not here to resolve: the card is in a conversation with no document
// beside it, or the run's suggestion belongs to some other page.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { suggestionKeyRunId } from '../editor/suggestions/runSuggestionKey';
import {
  useSuggestionModeOptional,
  type DocumentSuggestion,
  type SuggestionResolution,
} from '../editor/suggestions/SuggestionModeContext';
import {
  reviewRun,
  type AgentRunRef,
  type AgentRunReviewDecision,
  type AgentRunStatus,
  type AgentRunSuggestion,
} from './useAgentRunStatus';

/** A run whose suggestions are still awaiting a verdict, and where they live. */
interface ReviewableRun {
  runId: string;
  pipelineId: string;
  suggestionKey: string;
  documentId: string;
}

export interface UseRunSuggestionReviewOptions {
  /** The runs with a card in this conversation. */
  runs: readonly (AgentRunRef & { documentId?: string })[];
  /** The live status of one of them — `useAgentRunStatus`'s return. */
  statusFor: (runId: string) => AgentRunStatus | undefined;
  idToken: string | null;
  /** The reviewer's display name, so the record can say who without a lookup. */
  byName: string;
  /** The document these cards are beside, when there is one. */
  documentId?: string;
  /** Show the reader a line. Nothing here is ever an error they caused. */
  notify?: (message: string, type: 'success' | 'info' | 'error') => void;
}

/** What a run card's Accept / Reject should call. */
export type ReviewRunDecision = (
  runId: string,
  decision: AgentRunReviewDecision,
  suggestion: Pick<AgentRunSuggestion, 'key' | 'documentId'>,
) => void;

/**
 * The line a card shows once part of a run's change went one way and the rest
 * the other. See `recordVerdict` for why it goes in the record's `comment`.
 */
export const PARTIAL_REVIEW_NOTE =
  'Only part of this run’s change was resolved this way — the rest was resolved differently, in another section.';

function isNotSignedIn(idToken: string | null): idToken is null {
  return !idToken;
}

/** The HTTP status a failed `reviewRun` carries, when it carries one. */
function statusOf(err: unknown): number | undefined {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : undefined;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function useRunSuggestionReview({
  runs,
  statusFor,
  idToken,
  byName,
  documentId,
  notify,
}: UseRunSuggestionReviewOptions): ReviewRunDecision {
  const ctx = useSuggestionModeOptional();

  // Read through refs inside the callbacks below. The listener is registered
  // once per provider — re-registering it on every status tick would churn a
  // subscription that fires only on a person's click.
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const statusRef = useRef(statusFor);
  statusRef.current = statusFor;
  const idTokenRef = useRef(idToken);
  idTokenRef.current = idToken;
  const byNameRef = useRef(byName);
  byNameRef.current = byName;
  const documentIdRef = useRef(documentId);
  documentIdRef.current = documentId;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  // `runId:decision` already sent and not yet answered. A suggestion key can
  // span several section editors, and each resolves separately, so one run can
  // be reported two or three times in a row for the same verdict; the first
  // POST is the one that counts and the rest are noise on the wire.
  const inFlightRef = useRef(new Set<string>());

  /** Runs whose unreviewed suggestions sit under `suggestionKey`. */
  const runsForKey = useCallback((suggestionKey: string): ReviewableRun[] => {
    const out: ReviewableRun[] = [];
    for (const run of runsRef.current) {
      const status = statusRef.current(run.runId);
      const key = status?.suggestion?.key;
      if (!key || key !== suggestionKey) continue;
      // Already settled: the record stands and must not be written over.
      if (status?.review) continue;
      const docId = status?.suggestion?.documentId ?? run.documentId ?? documentIdRef.current;
      if (!docId) continue;
      out.push({ runId: run.runId, pipelineId: run.pipelineId, suggestionKey: key, documentId: docId });
    }
    // NFR #213: a legacy key (before per-run keys) shared by several runs
    // proves none of them — recording it on all would settle every run's
    // linked comment. A per-run key matches one run by construction.
    if (out.length > 1 && !suggestionKeyRunId(suggestionKey)) return [];
    return out;
  }, []);

  /**
   * Write the verdict onto one run. Never `applyServerSide` — the marks are
   * already resolved in the editor and that resolve replicates through Yjs.
   *
   * A partial verdict goes in as `decision` plus a `comment`, because that is
   * the whole of what the record can hold: `RunReview.decision` is two values,
   * and realtime-modules' `reviewOf()` drops any review whose decision is not
   * one of them — a third value would make the card show NO review and go back
   * to offering both buttons, which is the bug. So the card says the verdict
   * that landed first and the run's own page carries the note that it was not
   * the whole story. Saying "partly accepted" on the card needs
   * `PipelineReviewDecision` to gain a third value in realtime-modules and the
   * run card in ui-components to render it.
   */
  const recordVerdict = useCallback(
    (run: ReviewableRun, decision: AgentRunReviewDecision, partial: boolean) => {
      const token = idTokenRef.current;
      if (isNotSignedIn(token)) return;
      const guard = `${run.runId}:${decision}`;
      if (inFlightRef.current.has(guard)) return;
      inFlightRef.current.add(guard);
      void reviewRun(token, {
        pipelineId: run.pipelineId,
        runId: run.runId,
        decision,
        suggestionKey: run.suggestionKey,
        documentId: run.documentId,
        byName: byNameRef.current,
        ...(partial ? { comment: PARTIAL_REVIEW_NOTE } : {}),
      })
        .catch((err: unknown) => {
          // 409 is the other surface having recorded the same suggestion first
          // — a race between the margin and the card, or between two people.
          // The record that landed first is the true one and this one loses on
          // purpose; the reader did nothing wrong and hears nothing.
          if (statusOf(err) === 409) return;
          notifyRef.current?.(
            `Resolved here, but the run card could not be updated: ${messageOf(err, 'the record could not be written')}`,
            'info',
          );
        })
        .finally(() => inFlightRef.current.delete(guard));
    },
    [],
  );

  // The margin and the Suggestions pane resolve through the editor; this is
  // where that resolve becomes a record.
  useEffect(() => {
    if (!ctx) return;
    return ctx.onResolved(({ suggestionKey, decision, partial }: SuggestionResolution) => {
      for (const run of runsForKey(suggestionKey)) recordVerdict(run, decision, partial);
    });
  }, [ctx, runsForKey, recordVerdict]);

  const resolveHere = useCallback(
    (found: DocumentSuggestion[], decision: AgentRunReviewDecision) => {
      if (!ctx) return;
      // A copy: resolving mutates the editors the list was read from.
      for (const s of [...found]) {
        if (decision === 'accept') ctx.acceptOne(s);
        else ctx.rejectOne(s);
      }
    },
    [ctx],
  );

  // The card's own Accept / Reject.
  return useMemo<ReviewRunDecision>(
    () => (runId, decision, suggestion) => {
      const token = idTokenRef.current;
      if (isNotSignedIn(token)) {
        notifyRef.current?.('Not signed in.', 'error');
        return;
      }
      const run = runsRef.current.find((r) => r.runId === runId);
      const targetDocumentId = suggestion.documentId ?? run?.documentId ?? documentIdRef.current;
      if (!run || !targetDocumentId) {
        notifyRef.current?.(
          'This run’s document is not known, so its suggestions cannot be reviewed from here.',
          'error',
        );
        return;
      }

      // The marks are in front of the reader: resolve them where they are. The
      // `onResolved` listener above turns that into the record, so the card and
      // the margin cannot disagree about what happened.
      const here = ctx?.suggestionsWithKey(suggestion.key) ?? [];
      if (here.length > 0) {
        resolveHere(here, decision);
        notifyRef.current?.(
          decision === 'accept' ? 'Suggestions accepted.' : 'Suggestions rejected.',
          'success',
        );
        return;
      }

      // Nobody has the marks here — platform-api resolves them as a run of its
      // own, which is what `applyServerSide` is for.
      void reviewRun(token, {
        pipelineId: run.pipelineId,
        runId,
        decision,
        suggestionKey: suggestion.key,
        documentId: targetDocumentId,
        byName: byNameRef.current,
        applyServerSide: true,
      })
        .then(() =>
          notifyRef.current?.(
            decision === 'accept'
              ? 'Suggestions accepted — applying them to the document.'
              : 'Suggestions rejected.',
            'success',
          ),
        )
        .catch((err: unknown) => {
          // Somebody — quite possibly this same reader, in the margin, a moment
          // ago — already settled this run. Nothing went wrong; say what the
          // record actually holds and let the card settle to it.
          notifyRef.current?.(
            messageOf(err, `Could not ${decision} the suggestions`),
            statusOf(err) === 409 ? 'info' : 'error',
          );
        });
    },
    [ctx, resolveHere],
  );
}

export default useRunSuggestionReview;
