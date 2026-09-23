// frontend/src/components/doc-editor/useDeckAgent.ts
//
// The presentation editor's agent, as one hook: what the composer asks for,
// what is in flight, what the filmstrip should mark `Generating…`, and the
// one step of Undo.
//
// ## Four requests, two routes
//
//   revise(instruction, scope)   POST /api/deck/revise — a slide, one part of
//                                a slide (`target`, e.g. the third bullet),
//                                or the whole deck
//   createSlide(instruction)     the same route, deck scope, told to add ONE
//                                slide; a placeholder id stands in the
//                                filmstrip until the real slide arrives
//   generateDeck(source)         POST /api/deck/fixture — a complete deck from
//                                a grounded file (the `/deck` path)
//
// Every one of them writes NOTHING. The answer is applied through the page's
// own setter, exactly like a keystroke, and Save stays the step that files a
// revision.
//
// ## Real phases, not a percentage
//
// Each revise carries `documentId` + a `requestId` this hook mints, so the
// platform publishes `pipeline.deck.revise.*` on
// `pipeline:run:deck-revise:<documentId>` and `useDeckReviseStatus` turns them
// into Starting → Reading sources → Writing the edit → Checking the edit. The
// phase shown for this tab's request is the one those events name; before the
// first one arrives it says "Sending", which is true. Nothing here computes a
// percentage — there is none to report.
//
// The events are a progress signal, never the outcome. They ride the Redis
// relay only (not MQ) and can be lost across a gateway reconnect or replica
// switch; the HTTP answer is what gets applied, and a request this tab has an
// answer for stops counting as generating whatever the channel says. No
// polling is added: with no events the strip simply stays on "Sending".
//
// ## Honest refusals
//
//   400  the request itself (a target that slide does not have)
//   502  the model's edit broke the deck's rules — nothing was applied
//   503  the model did not answer — nothing was applied
//   409  the deck changed under the request (a hand edit, another revision
//        opened) — the answer is NOT applied over it, because that would throw
//        the newer edit away
//   timeout  no answer in `timeoutMs`; the generating mark is cleared
//
// ## Undo
//
// The spec from before the agent's last edit, for one step. Any change to the
// spec after it (a hand edit, a revision switch) drops it: undoing then would
// also throw away what came after. Page state only — README item 57 decided
// an Undo that survived a reload would undo something that no longer exists.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import {
  useDeckReviseStatus,
  type DeckReviseActivity,
  type UseDeckReviseStatusOptions,
  type UseDeckReviseStatusResult,
} from '@connorhoehn/realtime-modules/client';
import {
  DeckReviseError,
  DeckRevisionConflictError,
  generateDeck as generateDeckRequest,
  reviseDeck,
  type DeckGenerateSource,
  type DeckReviseSourceRef,
  type DeckReviseTarget,
} from './deckApi';

/** What the agent is pointed at. */
export type DeckAgentScope =
  | { kind: 'deck' }
  | { kind: 'slide'; slideId: string }
  | { kind: 'element'; slideId: string; target: DeckReviseTarget };

export type DeckAgentRequestKind = 'revise' | 'create-slide' | 'generate-deck';

/** This tab's request while it is in flight. */
export interface DeckAgentPending {
  requestId: string;
  kind: DeckAgentRequestKind;
  scope: DeckAgentScope;
  /** ms since epoch. */
  startedAt: number;
  /** `create-slide`: the id standing in the filmstrip until the real slide arrives. */
  placeholderSlideId?: string;
  /** `generate-deck`: what it is drafted from. */
  sourceTitle?: string;
}

export type DeckAgentErrorKind = 'invalid' | 'bad-edit' | 'model-unavailable' | 'conflict' | 'timeout' | 'signed-out' | 'failed';

export interface DeckAgentError {
  kind: DeckAgentErrorKind;
  /** A sentence a person can act on — the server's own where it gave one. */
  message: string;
  status?: number;
  requestId?: string;
}

export interface DeckAgentResult {
  requestId: string;
  kind: DeckAgentRequestKind;
  summary: string;
  changedSlideIds: string[];
  warnings: string[];
}

export type DeckAgentOutcome = { ok: true; result: DeckAgentResult } | { ok: false; error: DeckAgentError };

export interface UseDeckAgentOptions {
  documentId: string;
  idToken: string | null;
  /** The spec on screen. The hook reads it at send time and compares it at answer time. */
  spec: DeckSpec | null;
  /** Applies an agent edit (or an undo) the way a keystroke would. */
  onApplySpec: (spec: DeckSpec) => void;
  /** The deck's sources, as the revise route names them. */
  sources?: readonly DeckReviseSourceRef[];
  /** Give up on an answer after this long. Default 60 s — past the server's own 45 s model timeout. */
  timeoutMs?: number;
  /** Passed through to `useDeckReviseStatus` (tests inject a fake socket). */
  status?: UseDeckReviseStatusOptions;
  /** Clock and id source, for tests. */
  now?: () => number;
  newRequestId?: () => string;
}

export interface UseDeckAgentResult {
  revise: (instruction: string, scope: DeckAgentScope) => Promise<DeckAgentOutcome>;
  createSlide: (instruction: string, afterSlideId?: string) => Promise<DeckAgentOutcome>;
  generateDeck: (source: DeckGenerateSource) => Promise<DeckAgentOutcome>;
  /** Abandons this tab's request; its answer, if one comes, is not applied. */
  cancel: () => void;
  undo: () => boolean;
  canUndo: boolean;
  busy: boolean;
  pending: DeckAgentPending | null;
  /** The live events for this tab's request, once the first one arrives. */
  live?: DeckReviseActivity;
  /** "Sending", then the platform's phase words. Undefined when idle. */
  phaseLabel?: string;
  /** Slides to mark `Generating…`: this tab's request and anyone else's on this document. */
  generatingSlideIds: string[];
  lastResult: DeckAgentResult | null;
  error: DeckAgentError | null;
  clearError: () => void;
  /** Every revise on this document, from any tab. */
  status: UseDeckReviseStatusResult;
}

export const DECK_AGENT_TIMEOUT_MS = 60_000;

/** Placeholder ids never collide with a real slide id (those are `SLIDE_ID_PATTERN`, no colon). */
export const PLACEHOLDER_SLIDE_PREFIX = 'generating:';

export function isPlaceholderSlideId(id: string): boolean {
  return id.startsWith(PLACEHOLDER_SLIDE_PREFIX);
}

function defaultRequestId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** The instruction a "create a slide" request sends. The server has no separate route for it. */
export function createSlideInstruction(instruction: string, afterSlideNumber?: number): string {
  const where = afterSlideNumber ? ` Place it directly after slide ${afterSlideNumber}.` : ' Place it where it fits the story.';
  return `Add exactly one new slide — ${instruction.trim().replace(/[.!\s]+$/, '')}.${where} Leave every other slide unchanged.`;
}

/** A refusal, classified by what the person can do about it. */
export function deckAgentErrorOf(err: unknown, timeoutMs = DECK_AGENT_TIMEOUT_MS): DeckAgentError {
  if (err instanceof DeckRevisionConflictError) return { kind: 'conflict', status: 409, message: err.message };
  if (err instanceof DeckReviseError) {
    const kind: DeckAgentErrorKind = err.status === 400 ? 'invalid'
      : err.status === 502 ? 'bad-edit'
        : err.status === 503 ? 'model-unavailable'
          : err.status === 409 ? 'conflict'
            : 'failed';
    const lead = kind === 'bad-edit' ? 'The agent’s edit broke the deck’s rules, so nothing was applied. '
      : kind === 'model-unavailable' ? 'The agent did not answer, so nothing was changed. '
        : '';
    return { kind, status: err.status, message: `${lead}${err.message}`, ...(err.requestId ? { requestId: err.requestId } : {}) };
  }
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return { kind: 'timeout', message: `The agent did not answer within ${Math.round(timeoutMs / 1000)} seconds, so nothing was changed.` };
  }
  return { kind: 'failed', message: err instanceof Error && err.message ? err.message : 'The agent could not change the deck.' };
}

/** The conflict a late answer meets when the deck moved underneath it. */
export const DECK_CHANGED_WHILE_WORKING = 'The deck changed while the agent was working, so its edit was not applied — nothing you did was lost. Ask again to edit the deck as it is now.';

export function useDeckAgent(opts: UseDeckAgentOptions): UseDeckAgentResult {
  const { documentId, idToken, spec, onApplySpec } = opts;
  const timeoutMs = opts.timeoutMs ?? DECK_AGENT_TIMEOUT_MS;
  const status = useDeckReviseStatus(documentId, opts.status ?? {});

  const [pending, setPending] = useState<DeckAgentPending | null>(null);
  const [error, setError] = useState<DeckAgentError | null>(null);
  const [lastResult, setLastResult] = useState<DeckAgentResult | null>(null);
  const [undoState, setUndoState] = useState<{ before: DeckSpec; applied: DeckSpec } | null>(null);

  const specRef = useRef(spec);
  specRef.current = spec;
  const applyRef = useRef(onApplySpec);
  applyRef.current = onApplySpec;
  const sourcesRef = useRef(opts.sources);
  sourcesRef.current = opts.sources;
  const nowRef = useRef(opts.now ?? Date.now);
  nowRef.current = opts.now ?? Date.now;
  const idRef = useRef(opts.newRequestId ?? defaultRequestId);
  idRef.current = opts.newRequestId ?? defaultRequestId;
  const inFlight = useRef<{ requestId: string; controller: AbortController; timer: ReturnType<typeof setTimeout> } | null>(null);
  // Requests this tab has an HTTP answer for. The answer is authoritative: if
  // the `completed` frame was lost (a reconnect, a replica switch, a
  // deployment with no Redis relay), the live status would keep the slide
  // "generating" until it goes stale 60 s later. This tab knows better.
  const [settledIds, setSettledIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => () => {
    const current = inFlight.current;
    if (current) { clearTimeout(current.timer); current.controller.abort(); }
  }, []);

  /**
   * One request: mark it pending, run it with a deadline, apply the answer
   * only if the spec on screen is still the one it was asked about.
   */
  const run = useCallback(async (
    meta: Omit<DeckAgentPending, 'requestId' | 'startedAt'>,
    call: (base: DeckSpec, requestId: string, token: string, signal: AbortSignal) => Promise<{ spec: DeckSpec; summary: string; changedSlideIds: string[]; warnings: string[]; requestId?: string }>,
  ): Promise<DeckAgentOutcome> => {
    const fail = (e: DeckAgentError): DeckAgentOutcome => { setError(e); return { ok: false, error: e }; };
    if (!idToken) return fail({ kind: 'signed-out', message: 'Sign in to ask the agent.' });
    const base = specRef.current;
    if (!base) return fail({ kind: 'failed', message: 'The deck is still opening.' });
    if (inFlight.current) return fail({ kind: 'failed', message: 'The agent is still working on the last request.' });

    const requestId = idRef.current();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), timeoutMs);
    inFlight.current = { requestId, controller, timer };
    setError(null);
    setPending({ ...meta, requestId, startedAt: nowRef.current() });

    const settle = () => {
      clearTimeout(timer);
      setSettledIds((prev) => new Set(prev).add(requestId));
      if (inFlight.current?.requestId === requestId) inFlight.current = null;
      setPending((current) => (current?.requestId === requestId ? null : current));
    };

    try {
      const answer = await call(base, requestId, idToken, controller.signal);
      const abandoned = inFlight.current?.requestId !== requestId;
      settle();
      if (abandoned) return { ok: false, error: { kind: 'failed', message: 'Cancelled.' } };
      if (specRef.current !== base) {
        return fail({ kind: 'conflict', status: 409, message: DECK_CHANGED_WHILE_WORKING, requestId });
      }
      applyRef.current(answer.spec);
      setUndoState({ before: base, applied: answer.spec });
      const result: DeckAgentResult = {
        requestId: answer.requestId ?? requestId,
        kind: meta.kind,
        summary: answer.summary,
        changedSlideIds: answer.changedSlideIds,
        warnings: answer.warnings,
      };
      setLastResult(result);
      return { ok: true, result };
    } catch (err) {
      const abandoned = inFlight.current?.requestId !== requestId;
      const reason = controller.signal.aborted ? controller.signal.reason : undefined;
      settle();
      if (abandoned) return { ok: false, error: { kind: 'failed', message: 'Cancelled.' } };
      const timedOut = reason instanceof DOMException && reason.name === 'TimeoutError';
      return fail(deckAgentErrorOf(timedOut ? reason : err, timeoutMs));
    }
  }, [idToken, timeoutMs]);

  const revise = useCallback((instruction: string, scope: DeckAgentScope) => run(
    { kind: 'revise', scope },
    async (base, requestId, token, signal) => reviseDeck(base, instruction, {
      ...(scope.kind !== 'deck' ? { slideId: scope.slideId } : {}),
      ...(scope.kind === 'element' ? { target: scope.target } : {}),
      sources: [...(sourcesRef.current ?? [])],
      documentId,
      requestId,
    }, token, signal),
  ), [run, documentId]);

  const createSlide = useCallback((instruction: string, afterSlideId?: string) => {
    const base = specRef.current;
    const after = afterSlideId ? (base?.slides.findIndex((slide) => slide.id === afterSlideId) ?? -1) + 1 : 0;
    return run(
      { kind: 'create-slide', scope: { kind: 'deck' }, placeholderSlideId: `${PLACEHOLDER_SLIDE_PREFIX}${nowRef.current().toString(36)}` },
      async (spec, requestId, token, signal) => reviseDeck(spec, createSlideInstruction(instruction, after || undefined), {
        sources: [...(sourcesRef.current ?? [])],
        documentId,
        requestId,
      }, token, signal),
    );
  }, [run, documentId]);

  const generateDeck = useCallback((source: DeckGenerateSource) => run(
    { kind: 'generate-deck', scope: { kind: 'deck' }, sourceTitle: source.title },
    async (base, requestId, token, signal) => {
      const drafted = await generateDeckRequest(source, token, { title: base.title, signal });
      // The deck keeps its own name; the draft supplies the slides.
      const next: DeckSpec = { ...drafted.spec, title: base.title };
      const fallback = drafted.source === 'fixture';
      return {
        spec: next,
        requestId,
        summary: fallback
          ? `The model did not draft this${drafted.reason ? ` (${drafted.reason})` : ''}; it is the outline built from ${source.title} without it. Review before saving.`
          : `Drafted ${next.slides.length} slides from ${source.title}.`,
        changedSlideIds: next.slides.map((slide) => slide.id),
        warnings: [],
      };
    },
  ), [run]);

  const cancel = useCallback(() => {
    const current = inFlight.current;
    if (!current) return;
    clearTimeout(current.timer);
    current.controller.abort();
    inFlight.current = null;
    setPending(null);
  }, []);

  const canUndo = !!undoState && spec === undoState.applied;
  const undo = useCallback(() => {
    if (!undoState || specRef.current !== undoState.applied) return false;
    applyRef.current(undoState.before);
    setUndoState(null);
    return true;
  }, [undoState]);

  const clearError = useCallback(() => setError(null), []);

  const live = pending ? status.get(pending.requestId) : undefined;
  const phaseLabel = pending
    ? pending.kind === 'generate-deck' ? 'Drafting slides' : (live?.label ?? 'Sending')
    : undefined;

  const generatingSlideIds = useMemo(() => {
    const ids = new Set<string>();
    for (const activity of status.active) {
      if (activity.scope === 'slide' && activity.slideId && !settledIds.has(activity.requestId)) ids.add(activity.slideId);
    }
    if (pending?.scope.kind === 'slide' || pending?.scope.kind === 'element') ids.add(pending.scope.slideId);
    if (pending?.placeholderSlideId) ids.add(pending.placeholderSlideId);
    return [...ids];
  }, [status.active, settledIds, pending]);

  // Memoized so a consumer's effect keyed on the agent (or on a task derived
  // from it) runs when something changed, not on every render.
  return useMemo(() => ({
    revise,
    createSlide,
    generateDeck,
    cancel,
    undo,
    canUndo,
    busy: !!pending,
    pending,
    ...(live ? { live } : {}),
    ...(phaseLabel ? { phaseLabel } : {}),
    generatingSlideIds,
    lastResult,
    error,
    clearError,
    status,
  }), [revise, createSlide, generateDeck, cancel, undo, canUndo, pending, live, phaseLabel, generatingSlideIds, lastResult, error, clearError, status]);
}

export default useDeckAgent;
