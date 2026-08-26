// frontend/src/hooks/useWorkItems.ts
//
// The client half of: utterance -> work item -> AI proposal -> acceptance.
//
// THE ONE THING THIS FILE MUST GET RIGHT
//
// `accept` mutates the document, and only reports success when it did. Every
// other behaviour here is negotiable; that one is not. The repo already contains
// a proposals queue whose accept records a decision and applies nothing
// (DocTypeProposalsPage), and a queue like that is worse than no queue because
// it manufactures the belief that the work is done. So the order is always:
//
//     mutate the Y.Doc  ->  observe what actually changed  ->  post the receipt
//
// and a refusal at step one short-circuits the rest and surfaces the reason.
//
// WHY THE BROWSER IS THE ONE DOING IT
//
// There is no server-side Y.Doc anywhere in this system. The gateway relays CRDT
// bytes opaquely and platform-api never materialises a document. So the server
// cannot read the document to draft against, and cannot write it to apply. It
// gets shown a snapshot and it is handed a receipt; the mutation happens here,
// in the only process that holds the document.
//
// This is the SECOND consumer of the voice-capture transcript bus. The comment
// sink is the first. Neither forks the other — that is what the bus is for.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as Y from 'yjs';
import {
  subscribeTranscripts,
  type TranscriptReadyEvent,
} from '@connorhoehn/realtime-modules/client/voice';

import { PLATFORM_API_URL } from '../utils/platformApi';
import { applyFieldChange, type FieldChange } from '../editor/proposals/applyFieldChange';
import { describeFieldApplyFailure } from '../editor/proposals/applyFieldChange';
import {
  stageProseProposal,
  describeProseStageFailure,
  editorPlainText,
  type ProseProposal,
} from '../editor/proposals/applyProseProposal';
import { useSuggestionModeOptional } from '../editor/suggestions/SuggestionModeContext';

// ---------------------------------------------------------------------------
// Wire types — mirror platform-api/src/types/workItem.ts
// ---------------------------------------------------------------------------

export type ConfidenceTier = 'high' | 'medium' | 'low';
export type AttachState = 'attached' | 'author_only' | 'inbox' | 'healed';
export type ProposalStatus = 'none' | 'drafting' | 'ready' | 'applied' | 'rejected' | 'failed';

export interface FieldProposal {
  kind: 'field';
  proposalId: string;
  change: FieldChange;
  rationale?: string;
}

export type Proposal = FieldProposal | ProseProposal;

export interface WorkItem {
  itemId: string;
  documentId: string;
  sectionId: string;
  text: string;
  utterance?: string;
  confidenceTier?: ConfidenceTier;
  attachState?: AttachState;
  capturedContext?: {
    tier: string;
    confidence: string;
    reason: string;
    contextSplit: boolean;
    anchor?: { relPos?: string; sectionId?: string; quote?: string };
  };
  candidates?: Array<{ sectionId: string; sectionTitle?: string; score: number; reason: string }>;
  proposal?: Proposal;
  proposalStatus?: ProposalStatus;
  proposalError?: string;
  createdAt: string;
}

/** What `accept` reports. Mirrors ui-components' ProposalApplyOutcome. */
export interface ApplyOutcome {
  ok: boolean;
  message?: string;
  stale?: { expected: unknown; actual: unknown };
}

export const INBOX_SECTION_ID = '_inbox';

export interface UseWorkItemsOptions {
  documentId: string;
  idToken: string | null;
  ydoc: Y.Doc | null;
  /** Sections in document order, for candidate ranking and snapshots. */
  sections: Array<{ id: string; title: string }>;
  /** Turn the transcript sink off (e.g. read-only or finalized documents). */
  enabled?: boolean;
}

export interface UseWorkItemsReturn {
  items: WorkItem[];
  inbox: WorkItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  propose: (itemId: string) => Promise<void>;
  accept: (itemId: string) => Promise<ApplyOutcome>;
  reject: (itemId: string, reason: string) => Promise<void>;
  reattach: (itemId: string, toSectionId: string) => Promise<void>;
  confirmAttachment: (itemId: string) => Promise<void>;
}

// ---------------------------------------------------------------------------
// Candidate ranking (LOW tier only)
// ---------------------------------------------------------------------------

/**
 * Rank sections for an unplaced remark, by word overlap with their titles.
 *
 * Deliberately dumb and deliberately transparent: this list is ORDERING for a
 * human to choose from, never a decision. Anything cleverer would invite being
 * trusted, and the moment it is trusted enough to auto-apply we are back to
 * guessing which container a remark belongs to — the failure every system in the
 * prior art shares.
 */
export function rankCandidates(
  utterance: string,
  sections: Array<{ id: string; title: string }>,
  limit = 3,
): Array<{ sectionId: string; sectionTitle: string; score: number; reason: string }> {
  const words = new Set(
    utterance
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3),
  );
  if (words.size === 0) return [];

  return sections
    .map((s) => {
      const titleWords = s.title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      const hits = titleWords.filter((w) => words.has(w));
      return {
        sectionId: s.id,
        sectionTitle: s.title,
        score: hits.length / Math.max(1, titleWords.length),
        reason: hits.length
          ? `mentions ${hits.map((h) => `“${h}”`).join(', ')}`
          : 'no words in common',
      };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useWorkItems(options: UseWorkItemsOptions): UseWorkItemsReturn {
  const { documentId, idToken, ydoc, sections, enabled = true } = options;

  const [items, setItems] = useState<WorkItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const suggestions = useSuggestionModeOptional();

  // Read through refs inside the transcript handler: the bus delivers
  // synchronously to whoever is subscribed, and re-subscribing on every section
  // edit would drop an utterance that landed mid-render.
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  const tokenRef = useRef(idToken);
  tokenRef.current = idToken;
  const documentIdRef = useRef(documentId);
  documentIdRef.current = documentId;

  const api = useCallback(
    async (path: string, init?: RequestInit): Promise<Record<string, unknown>> => {
      const res = await fetch(`${PLATFORM_API_URL}/api/documents/${documentIdRef.current}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {}),
          ...(init?.headers ?? {}),
        },
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const detail = (body['detail'] ?? body['error'] ?? `HTTP ${res.status}`) as string;
        throw new Error(String(detail));
      }
      return body;
    },
    [],
  );

  // ---- Load ---------------------------------------------------------------

  const refresh = useCallback(async () => {
    if (!documentId || !idToken) return;
    setLoading(true);
    try {
      const body = await api('/work-items');
      setItems((body['items'] as WorkItem[]) ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, documentId, idToken]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // ---- Transcript sink ----------------------------------------------------

  useEffect(() => {
    if (!enabled) return;

    return subscribeTranscripts((event: TranscriptReadyEvent) => {
      const { context, text, outcome } = event;

      // 'lost' means our own RMS gate scored the audio as speech and no
      // transcript ever came back — the sidecar's drop-oldest ASR queue ate it.
      // Raising a work item from a partial or absent transcript would attach a
      // sentence fragment to a section and call it a request. Refuse, exactly as
      // the comment sink does.
      if (outcome === 'lost' || !text.trim()) return;

      // Not our document. The bus is global and other surfaces subscribe to it.
      if (context.entityType !== 'document' || context.entityId !== documentIdRef.current) return;

      const candidates =
        !context.autoAttach || context.contextSplit || !context.sectionId
          ? rankCandidates(text, sectionsRef.current)
          : undefined;

      void (async () => {
        try {
          await api('/work-items', {
            method: 'POST',
            body: JSON.stringify({
              utterance: text,
              utteranceId: event.utteranceId,
              captureId: event.captureId,
              context,
              ...(candidates ? { candidates } : {}),
            }),
          });
          await refresh();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })();
    });
  }, [api, enabled, refresh]);

  // ---- Snapshot -----------------------------------------------------------

  /**
   * What the document holds right now, as the drafter must see it.
   *
   * Section prose comes from the LIVE EDITOR when one is mounted, flattened by
   * the same function that will later resolve the model's quotes. Falling back
   * to a separate Y.XmlFragment walk would produce subtly different text and the
   * mismatch would only show up as an accept that found nothing.
   */
  const buildSnapshot = useCallback(() => {
    const meta: Record<string, unknown> = {};
    if (ydoc) {
      ydoc.getMap('meta').forEach((value, key) => {
        meta[key] = value;
      });
    }
    return {
      meta,
      sections: sectionsRef.current.map((s) => {
        const editor = suggestions?.editorFor(s.id) ?? null;
        return {
          id: s.id,
          title: s.title,
          text: editor ? editorPlainText(editor) : '',
        };
      }),
      observedAt: new Date().toISOString(),
    };
  }, [ydoc, suggestions]);

  // ---- Actions ------------------------------------------------------------

  const propose = useCallback(
    async (itemId: string) => {
      setError(null);
      try {
        await api(`/work-items/${itemId}/propose`, {
          method: 'POST',
          body: JSON.stringify({ snapshot: buildSnapshot() }),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        await refresh();
      }
    },
    [api, buildSnapshot, refresh],
  );

  /**
   * Accept a proposal: MUTATE THE DOCUMENT, then record that it happened.
   *
   * The two substrates diverge here and it is worth being explicit about why:
   *
   *   field — the target is a Y.Map scalar (the document header, a section
   *           title). No mark can express it, so this is a compare-and-set:
   *           write only if the value the proposal was drafted against is still
   *           there. A stale value is refused, never overwritten. This is the
   *           operator's own example, and it is the case suggestion marks do not
   *           cover.
   *
   *   prose — the target is text, so the change becomes SUGGESTION MARKS in the
   *           live editor rather than a direct edit. "Accepting" the proposal
   *           means it is now a tracked suggestion attributed to the AI; a human
   *           then accepts or rejects it with the ordinary review chrome. That
   *           second step is where prose actually changes, and it is deliberate:
   *           an AI rewriting a paragraph unreviewed is not something a person
   *           should be able to trigger with one click.
   */
  const accept = useCallback(
    async (itemId: string): Promise<ApplyOutcome> => {
      const item = items.find((i) => i.itemId === itemId);
      if (!item?.proposal) return { ok: false, message: 'This item has no proposal.' };
      if (!ydoc) return { ok: false, message: 'The document is not loaded.' };

      let receipt: Record<string, unknown>;

      if (item.proposal.kind === 'field') {
        const result = applyFieldChange(ydoc, item.proposal.change);
        if (!result.ok) {
          return {
            ok: false,
            message: describeFieldApplyFailure(result),
            ...(result.reason === 'stale'
              ? { stale: { expected: result.expectedFrom, actual: result.observedFrom } }
              : {}),
          };
        }
        receipt = { observedFrom: result.observedFrom, wrote: result.wrote };
      } else {
        const editor = suggestions?.editorFor(item.proposal.sectionId) ?? null;
        const result = stageProseProposal(editor, item.proposal);
        if (!result.ok) {
          return { ok: false, message: describeProseStageFailure(result) };
        }
        receipt = { editsApplied: result.editsApplied, suggestionKey: result.suggestionKey };
      }

      // Only now. The receipt endpoint rejects one that does not evidence a real
      // mutation, so an apply that quietly did nothing cannot be recorded as
      // done — which is the failure mode this whole feature exists to correct.
      try {
        await api(`/work-items/${itemId}/applied`, {
          method: 'POST',
          body: JSON.stringify({ receipt }),
        });
      } catch (err) {
        return {
          ok: false,
          message: `The document was changed, but recording it failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        };
      }
      await refresh();
      return { ok: true };
    },
    [api, items, refresh, suggestions, ydoc],
  );

  const reject = useCallback(
    async (itemId: string, reason: string) => {
      try {
        await api(`/work-items/${itemId}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        await refresh();
      }
    },
    [api, refresh],
  );

  const reattach = useCallback(
    async (itemId: string, toSectionId: string) => {
      try {
        await api(`/work-items/${itemId}/reattach`, {
          method: 'POST',
          body: JSON.stringify({ toSectionId, via: 'human' }),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        await refresh();
      }
    },
    [api, refresh],
  );

  const confirmAttachment = useCallback(
    async (itemId: string) => {
      try {
        await api(`/work-items/${itemId}/confirm`, { method: 'POST' });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        await refresh();
      }
    },
    [api, refresh],
  );

  const inbox = useMemo(
    () => items.filter((i) => i.sectionId === INBOX_SECTION_ID || i.attachState === 'inbox'),
    [items],
  );

  return {
    items,
    inbox,
    loading,
    error,
    refresh,
    propose,
    accept,
    reject,
    reattach,
    confirmAttachment,
  };
}
