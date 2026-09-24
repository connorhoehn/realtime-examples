// frontend/src/components/doc-editor/useDeckAgent.ts
//
// The presentation editor's agent, as one hook. Every composer edit is a real
// PIPELINE RUN (REVIEW.md "Composer edits run as pipelines"): this hook starts
// it, follows it, and then opens the revision the run wrote. It never applies
// a model's answer to the page and saves it.
//
// ## Three requests, one route
//
//   revise(instruction, scope)   a slide, one part of a slide (`target`, e.g.
//                                the third bullet), or the whole deck
//   createSlide(instruction)     deck scope, told to add ONE slide; a
//                                placeholder id stands in the filmstrip
//   generateDeck(source)         deck scope, told to redraft the whole deck
//                                from one grounded file (and cite only it)
//
// All three are `POST /api/deck/revise-run` → `{ runId }` (202, idempotent by
// the `requestId` minted here). The request carries the spec on screen and
// the revision it came from, so the run edits what the person is looking at
// and writes on top of that revision — or fails with `revision-conflict`
// rather than overwriting someone's save.
//
// ## Following the run
//
// `useDeckReviseStatus` on `pipeline:run:deck-revise:<documentId>` gives the
// phases (Starting → Reading sources → Writing the edit → Checking the edit →
// Saving the new revision) and the outcome (`revisionId`, `changedSlideIds`,
// or `status`/`code`/`reason`). The summary and warnings are not on the wire
// (ids only), so on completion the run is read ONCE for its write step's
// output. The events ride the Redis relay only and can be lost across a
// reconnect or replica switch: if no terminal event arrives by the deadline,
// the run is read once to settle it. Nothing polls.
//
// ## Undo
//
// Restores the revision before the agent's, as a NEW revision on top of the
// one the run wrote (the conditional save, so a revision that landed since is
// never buried). Offered only while the agent's revision is the head AND the
// one on screen. There is no restore pipeline yet; this is the one write the
// browser makes, and it writes back a revision, not model output.
//
// What to undo is DERIVED from the revision history when the host passes
// `revisions`: the head names the run that wrote it (`producedBy`, pipeline
// `deck-revise`) and its base is the revision before it — the run's write is
// conditioned on the head, so the one before it is exactly what it was written
// on top of (after a rebase too). No tab state is needed, so Undo survives a
// remount, a reload, a platform pod swap or a second tab. Without `revisions`
// (tests, embeds) the hook falls back to remembering its own last run.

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
  fetchDeckReviseRun,
  fetchRevisionSpec,
  generateSourceRef,
  saveDeckRevision,
  startDeckReviseRun,
  type DeckGenerateSource,
  type DeckReviseRunOutcome,
  type DeckReviseSourceRef,
  type DeckReviseTarget,
} from './deckApi';

/** The part of a listed revision Undo reads. */
export interface DeckAgentRevisionRef {
  id: string;
  label?: string;
  producedBy?: { pipelineId: string; runId: string; requestId: string };
}

/** The agent's revision Undo would take back, and the one it restores. */
export interface DeckAgentUndoable {
  revisionId: string;
  beforeRevisionId: string;
  label?: string;
  beforeLabel?: string;
  runId?: string;
}

export const DECK_REVISE_PIPELINE_ID = 'deck-revise';

/**
 * The agent's edit Undo would take back: the head, when a `deck-revise` run
 * wrote it, it is the revision on screen, and there is one before it.
 */
export function undoableFromRevisions(
  revisions: readonly DeckAgentRevisionRef[],
  onScreenRevisionId: string | null,
): DeckAgentUndoable | null {
  const head = revisions.at(-1);
  const before = revisions.at(-2);
  if (!head || !before || head.id !== onScreenRevisionId) return null;
  if (head.producedBy?.pipelineId !== DECK_REVISE_PIPELINE_ID) return null;
  return {
    revisionId: head.id,
    beforeRevisionId: before.id,
    ...(head.label ? { label: head.label } : {}),
    ...(before.label ? { beforeLabel: before.label } : {}),
    runId: head.producedBy.runId,
  };
}

/** What the agent is pointed at. */
export type DeckAgentScope =
  | { kind: 'deck' }
  | { kind: 'slide'; slideId: string }
  | { kind: 'element'; slideId: string; target: DeckReviseTarget };

export type DeckAgentRequestKind = 'revise' | 'create-slide' | 'generate-deck';

/** This tab's run while it is in flight. */
export interface DeckAgentPending {
  requestId: string;
  kind: DeckAgentRequestKind;
  scope: DeckAgentScope;
  /** ms since epoch. */
  startedAt: number;
  /** The pipeline run, once the platform has answered the start. */
  runId?: string;
  /** `create-slide`: the id standing in the filmstrip until the real slide arrives. */
  placeholderSlideId?: string;
  /** `generate-deck`: what it is drafted from. */
  sourceTitle?: string;
}

export type DeckAgentErrorKind = 'invalid' | 'bad-edit' | 'model-unavailable' | 'conflict' | 'timeout' | 'signed-out' | 'not-found' | 'failed';

export interface DeckAgentError {
  kind: DeckAgentErrorKind;
  /** A sentence a person can act on — the server's own where it gave one. */
  message: string;
  status?: number;
  requestId?: string;
  runId?: string;
}

export interface DeckAgentResult {
  requestId: string;
  runId: string;
  kind: DeckAgentRequestKind;
  /** What the run was pointed at — the task card says "Revised slide 2 · bullet 2". */
  scope: DeckAgentScope;
  /** The revision the run wrote; null when the edit changed nothing. */
  revisionId: string | null;
  /** The edit was re-applied on top of this newer revision. */
  rebasedOnto?: string;
  summary: string;
  changedSlideIds: string[];
  warnings: string[];
}

export type DeckAgentOutcome = { ok: true; result: DeckAgentResult } | { ok: false; error: DeckAgentError };

export interface UseDeckAgentOptions {
  documentId: string;
  idToken: string | null;
  /** The spec on screen — sent with the run so it edits exactly this. */
  spec: DeckSpec | null;
  /** The revision the editor is showing (null for a deck with none). */
  baseRevisionId: string | null;
  /**
   * The run wrote (or Undo restored) this revision: reload the list and open
   * it. The host's only job; the hook never touches the page's spec.
   */
  onRevisionWritten: (revisionId: string) => void;
  /** The deck's sources, as the revise route names them. */
  sources?: readonly DeckReviseSourceRef[];
  /**
   * The document's revisions, oldest first, as `GET …/revisions` lists them.
   * When given, Undo is derived from them (see "Undo" above).
   */
  revisions?: readonly DeckAgentRevisionRef[];
  /** How long to follow a run's events before reading it once to settle it. Default 120 s. */
  timeoutMs?: number;
  /** Quiet stretch before the run is read once (lost frames). Default DECK_AGENT_SILENCE_MS. */
  silenceMs?: number;
  /** Passed through to `useDeckReviseStatus` (tests inject a fake socket). */
  status?: UseDeckReviseStatusOptions;
  /** Clock and id source, for tests. */
  now?: () => number;
  newRequestId?: () => string;
  /** The editor's display name; the run header reads "by <name>", not the user id. */
  requestedByName?: string;
}

export interface UseDeckAgentResult {
  revise: (instruction: string, scope: DeckAgentScope) => Promise<DeckAgentOutcome>;
  createSlide: (instruction: string, afterSlideId?: string) => Promise<DeckAgentOutcome>;
  generateDeck: (source: DeckGenerateSource) => Promise<DeckAgentOutcome>;
  /** Stops WAITING for this tab's run (the run itself continues; there is no cancel route). */
  cancel: () => void;
  /** Restores the revision from before the last run, as a new revision. */
  undo: () => Promise<boolean>;
  canUndo: boolean;
  /** What Undo would take back and restore; null when there is nothing to undo. */
  undoable: DeckAgentUndoable | null;
  busy: boolean;
  pending: DeckAgentPending | null;
  /** The live events for this tab's run, once the first one arrives. */
  live?: DeckReviseActivity;
  /** "Sending", "Starting", then the pipeline's phase words. Undefined when idle. */
  phaseLabel?: string;
  /** Slides to mark `Generating…`: this tab's run and anyone else's on this document. */
  generatingSlideIds: string[];
  lastResult: DeckAgentResult | null;
  error: DeckAgentError | null;
  clearError: () => void;
  /** Every revise on this document, from any tab. */
  status: UseDeckReviseStatusResult;
}

/** Past the run's worst case: two model attempts (45 s each) plus the render and write. */
export const DECK_AGENT_TIMEOUT_MS = 120_000;
/**
 * How long a run in flight may go without a phase event before the tab reads
 * it once. Phases arrive every few seconds; a silence this long means the
 * frames were lost (a gateway rollout or replica switch — live 2026-09-23 the
 * strip sat on "Checking the edit" for two minutes after the run had finished
 * in 13 s). Re-armed by every event, so a healthy run never reads early.
 */
export const DECK_AGENT_SILENCE_MS = 15_000;

/** Placeholder ids never collide with a real slide id (those are `SLIDE_ID_PATTERN`, no colon). */
export const PLACEHOLDER_SLIDE_PREFIX = 'generating:';

export function isPlaceholderSlideId(id: string): boolean {
  return id.startsWith(PLACEHOLDER_SLIDE_PREFIX);
}

/** Where a deck-revise run is inspected in the app. */
export function deckRunHref(runId: string): string {
  return `/pipelines/deck-revise/runs/${encodeURIComponent(runId)}`;
}

function defaultRequestId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** The instruction a "create a slide" run sends. The pipeline has no separate kind for it. */
export function createSlideInstruction(instruction: string, afterSlideNumber?: number): string {
  const where = afterSlideNumber ? ` Place it directly after slide ${afterSlideNumber}.` : ' Place it where it fits the story.';
  return `Add exactly one new slide — ${instruction.trim().replace(/[.!\s]+$/, '')}.${where} Leave every other slide unchanged.`;
}

/** The instruction a "draft a complete deck" run sends; the run is given only that source. */
export function generateDeckInstruction(sourceTitle: string): string {
  return `Redraft this whole deck from "${sourceTitle}" alone: replace the slides with a complete, grounded deck built from that material, citing only it. Keep the deck's title.`;
}

/** A refusal, classified by what the person can do about it. */
export function deckAgentErrorOf(err: unknown): DeckAgentError {
  if (err instanceof DeckRevisionConflictError) return { kind: 'conflict', status: 409, message: err.message };
  if (err instanceof DeckReviseError) {
    return {
      ...deckAgentErrorFromStatus(err.status, err.message),
      ...(err.requestId ? { requestId: err.requestId } : {}),
    };
  }
  // `fetch` rejects with a bare TypeError ("Failed to fetch", "Load failed",
  // "NetworkError when attempting…") when the server cannot be reached — a pod
  // swap or a dropped port-forward. Shown as-is it reads like a bug in the deck;
  // say what happened instead. The draft is kept for a resend; if the first
  // POST did land, its run shows up in the deck's history and task strip.
  if (err instanceof TypeError) {
    return { kind: 'failed', message: 'The server could not be reached, so the edit may not have started. Your instruction is kept — send it again once the page reconnects.' };
  }
  return { kind: 'failed', message: err instanceof Error && err.message ? err.message : 'The agent could not change the deck.' };
}

/** A failed run or a refused start, by HTTP status (and the run's `code`). */
export function deckAgentErrorFromStatus(status: number | undefined, reason: string, code?: string): DeckAgentError {
  if (code === 'revision-conflict' || status === 409) {
    return { kind: 'conflict', status: 409, message: `${reason || 'A newer revision landed first.'} Nothing was saved — ask again on the newest revision.` };
  }
  const kind: DeckAgentErrorKind = status === 400 ? 'invalid'
    : status === 404 ? 'not-found'
      : status === 502 ? 'bad-edit'
        : status === 503 ? 'model-unavailable'
          : 'failed';
  // The platform's reason usually already says it ("The agent's edit broke the
  // deck's rules, so nothing was changed.") — a lead on top read the same
  // sentence twice (NFR Loop 28).
  const said = /nothing was (saved|changed)/i.test(reason);
  const lead = said ? ''
    : kind === 'bad-edit' ? 'The agent’s edit broke the deck’s rules, so nothing was saved. '
      : kind === 'model-unavailable' ? 'The agent is not available, so nothing was changed. '
        : '';
  return { kind, ...(status !== undefined ? { status } : {}), message: `${lead}${reason || 'The agent could not change the deck.'}` };
}

/** The message a late revision meets when the person edited in the meantime. */
export const DECK_CHANGED_WHILE_WORKING = 'The agent saved its edit as a new revision, but you changed the deck while it worked — your edits are still on screen. Open the new revision from the tabs to compare.';

type Settled = { phase: 'completed'; activity?: DeckReviseActivity; read?: DeckReviseRunOutcome | null }
  | { phase: 'failed'; activity?: DeckReviseActivity; read?: DeckReviseRunOutcome | null }
  | { phase: 'timeout' };

export function useDeckAgent(opts: UseDeckAgentOptions): UseDeckAgentResult {
  const { documentId, idToken, spec, baseRevisionId } = opts;
  const timeoutMs = opts.timeoutMs ?? DECK_AGENT_TIMEOUT_MS;
  const silenceMs = opts.silenceMs ?? DECK_AGENT_SILENCE_MS;
  const status = useDeckReviseStatus(documentId, opts.status ?? {});

  const [pending, setPending] = useState<DeckAgentPending | null>(null);
  const [error, setError] = useState<DeckAgentError | null>(null);
  const [lastResult, setLastResult] = useState<DeckAgentResult | null>(null);
  const [undoState, setUndoState] = useState<{ before: string | null; written: string } | null>(null);
  // Requests this tab has settled. A lost terminal frame must not leave the
  // slide "generating" here until the 60 s stale mark.
  const [settledIds, setSettledIds] = useState<ReadonlySet<string>>(() => new Set());

  const specRef = useRef(spec);
  specRef.current = spec;
  const baseRef = useRef(baseRevisionId);
  baseRef.current = baseRevisionId;
  const writtenRef = useRef(opts.onRevisionWritten);
  writtenRef.current = opts.onRevisionWritten;
  const sourcesRef = useRef(opts.sources);
  const requestedByNameRef = useRef(opts.requestedByName);
  requestedByNameRef.current = opts.requestedByName;
  sourcesRef.current = opts.sources;
  const nowRef = useRef(opts.now ?? Date.now);
  nowRef.current = opts.now ?? Date.now;
  const idRef = useRef(opts.newRequestId ?? defaultRequestId);
  idRef.current = opts.newRequestId ?? defaultRequestId;
  const inFlight = useRef<{ requestId: string; resolve: (s: Settled) => void; timer: ReturnType<typeof setTimeout> } | null>(null);

  // A terminal event for the run this tab is waiting on settles it.
  const watched = inFlight.current ? status.get(inFlight.current.requestId) : undefined;
  useEffect(() => {
    const current = inFlight.current;
    if (!current || !watched || watched.requestId !== current.requestId) return;
    if (watched.phase === 'completed' || watched.phase === 'failed') current.resolve({ phase: watched.phase, activity: watched });
  }, [watched]);

  // Silence watchdog (see DECK_AGENT_SILENCE_MS): one read after each quiet
  // stretch, settling the run if the server says it is over. Not a poll — any
  // event re-arms it, and a read that finds the run still going re-arms once.
  const pendingRunId = pending?.runId;
  const [silenceTick, setSilenceTick] = useState(0);
  useEffect(() => {
    const current = inFlight.current;
    if (!pendingRunId || !current || !idToken) return;
    const timer = setTimeout(() => {
      void fetchDeckReviseRun(pendingRunId, idToken).then((read) => {
        if (inFlight.current !== current) return;
        const s = read?.status;
        if (s === 'completed' || s === 'succeeded') current.resolve({ phase: 'completed', read });
        else if (s === 'failed' || s === 'cancelled') current.resolve({ phase: 'failed', read });
        else setSilenceTick((n) => n + 1);
      }, () => { if (inFlight.current === current) setSilenceTick((n) => n + 1); });
    }, silenceMs);
    return () => clearTimeout(timer);
  }, [pendingRunId, watched, silenceTick, silenceMs, idToken]);

  useEffect(() => () => {
    const current = inFlight.current;
    if (current) clearTimeout(current.timer);
    inFlight.current = null;
  }, []);

  const run = useCallback(async (
    meta: Omit<DeckAgentPending, 'requestId' | 'startedAt' | 'runId'>,
    body: { instruction: string; slideId?: string; target?: DeckReviseTarget; sources?: DeckReviseSourceRef[] },
  ): Promise<DeckAgentOutcome> => {
    const fail = (e: DeckAgentError): DeckAgentOutcome => { setError(e); return { ok: false, error: e }; };
    if (!idToken) return fail({ kind: 'signed-out', message: 'Sign in to ask the agent.' });
    const base = specRef.current;
    if (!base) return fail({ kind: 'failed', message: 'The deck is still opening.' });
    if (inFlight.current) return fail({ kind: 'failed', message: 'The agent is still working on the last request.' });

    const requestId = idRef.current();
    const baseRevision = baseRef.current;
    let resolveSettled!: (s: Settled) => void;
    const settledP = new Promise<Settled>((resolve) => { resolveSettled = resolve; });
    const timer = setTimeout(() => resolveSettled({ phase: 'timeout' }), timeoutMs);
    inFlight.current = { requestId, resolve: resolveSettled, timer };
    setError(null);
    setPending({ ...meta, requestId, startedAt: nowRef.current() });

    const finish = () => {
      clearTimeout(timer);
      setSettledIds((prev) => new Set(prev).add(requestId));
      if (inFlight.current?.requestId === requestId) inFlight.current = null;
      setPending((current) => (current?.requestId === requestId ? null : current));
    };

    let runId: string;
    try {
      const started = await startDeckReviseRun({
        documentId,
        instruction: body.instruction,
        requestId,
        baseRevisionId: baseRevision,
        spec: base,
        ...(body.slideId ? { slideId: body.slideId } : {}),
        ...(body.target ? { target: body.target } : {}),
        sources: body.sources ?? [...(sourcesRef.current ?? [])],
        ...(requestedByNameRef.current ? { requestedByName: requestedByNameRef.current } : {}),
      }, idToken);
      runId = started.runId;
    } catch (err) {
      finish();
      return fail(deckAgentErrorOf(err));
    }
    if (inFlight.current?.requestId !== requestId) return { ok: false, error: { kind: 'failed', message: 'Stopped waiting.' } };
    setPending((current) => (current?.requestId === requestId ? { ...current, runId } : current));

    let settled = await settledP;
    if (inFlight.current?.requestId !== requestId) {
      finish();
      return { ok: false, error: { kind: 'failed', message: 'Stopped waiting.', runId } };
    }
    // The run's own read: the summary for a completed run, the outcome for one
    // whose terminal event never arrived. Once, not polled.
    const read = settled.phase !== 'timeout' && settled.read
      ? settled.read
      : await fetchDeckReviseRun(runId, idToken).catch(() => null);
    if (settled.phase === 'timeout') {
      const s = read?.status;
      settled = s === 'completed' || s === 'succeeded' ? { phase: 'completed', read }
        : s === 'failed' || s === 'cancelled' ? { phase: 'failed', read }
          : { phase: 'timeout' };
    } else {
      settled = { ...settled, read };
    }
    finish();

    if (settled.phase === 'timeout') {
      return fail({ kind: 'timeout', runId, requestId, message: `The run has not finished after ${Math.round(timeoutMs / 1000)} seconds. It is still going — Open run to follow it; the new revision appears in the tabs when it lands.` });
    }
    if (settled.phase === 'failed') {
      const a = settled.activity;
      return fail({
        ...deckAgentErrorFromStatus(a?.status, a?.reason ?? settled.read?.error ?? '', a?.code ?? settled.read?.code),
        runId,
        requestId,
      });
    }

    const a = settled.activity;
    const revisionId = a?.revisionId !== undefined ? a.revisionId : (settled.read?.revisionId ?? null);
    const result: DeckAgentResult = {
      requestId,
      runId,
      kind: meta.kind,
      scope: meta.scope,
      revisionId: revisionId ?? null,
      ...(a?.rebasedOnto ?? settled.read?.rebasedOnto ? { rebasedOnto: (a?.rebasedOnto ?? settled.read?.rebasedOnto)! } : {}),
      summary: settled.read?.summary ?? (revisionId ? 'The agent saved its edit as a new revision.' : 'The agent found nothing to change, so nothing was saved.'),
      changedSlideIds: a?.changedSlideIds ?? settled.read?.changedSlideIds ?? [],
      warnings: settled.read?.warnings ?? [],
    };
    setLastResult(result);
    if (!result.revisionId) return { ok: true, result };
    if (specRef.current !== base) {
      // The person typed while the run worked. Opening the run's revision now
      // would replace what they typed; the revision is safe in the tabs.
      setUndoState(null);
      return fail({ kind: 'conflict', status: 409, message: DECK_CHANGED_WHILE_WORKING, requestId, runId });
    }
    setUndoState({ before: baseRevision, written: result.revisionId });
    writtenRef.current(result.revisionId);
    return { ok: true, result };
  }, [idToken, timeoutMs, documentId]);

  const revise = useCallback((instruction: string, scope: DeckAgentScope) => run(
    { kind: 'revise', scope },
    {
      instruction,
      ...(scope.kind !== 'deck' ? { slideId: scope.slideId } : {}),
      ...(scope.kind === 'element' ? { target: scope.target } : {}),
    },
  ), [run]);

  const createSlide = useCallback((instruction: string, afterSlideId?: string) => {
    const base = specRef.current;
    const after = afterSlideId ? (base?.slides.findIndex((slide) => slide.id === afterSlideId) ?? -1) + 1 : 0;
    return run(
      { kind: 'create-slide', scope: { kind: 'deck' }, placeholderSlideId: `${PLACEHOLDER_SLIDE_PREFIX}${nowRef.current().toString(36)}` },
      { instruction: createSlideInstruction(instruction, after || undefined) },
    );
  }, [run]);

  const generateDeck = useCallback((source: DeckGenerateSource) => run(
    { kind: 'generate-deck', scope: { kind: 'deck' }, sourceTitle: source.title },
    { instruction: generateDeckInstruction(source.title), sources: [generateSourceRef(source)] },
  ), [run]);

  const cancel = useCallback(() => {
    const current = inFlight.current;
    if (!current) return;
    clearTimeout(current.timer);
    inFlight.current = null;
    setPending(null);
  }, []);

  const revisions = opts.revisions;
  const undoable = useMemo<DeckAgentUndoable | null>(() => {
    if (revisions) return undoableFromRevisions(revisions, baseRevisionId);
    return undoState && undoState.before !== null && baseRevisionId === undoState.written
      ? { revisionId: undoState.written, beforeRevisionId: undoState.before }
      : null;
  }, [revisions, baseRevisionId, undoState]);
  const canUndo = !!undoable && !pending;
  const undoing = useRef(false);
  const undo = useCallback(async () => {
    if (!undoable || !idToken || baseRef.current !== undoable.revisionId || undoing.current) return false;
    undoing.current = true;
    try {
      const before = await fetchRevisionSpec(documentId, undoable.beforeRevisionId, idToken);
      if (!before) {
        setError({ kind: 'failed', message: 'The revision from before the agent’s edit cannot be reopened, so it was not restored.' });
        return false;
      }
      // Conditioned on the agent's revision: a second Undo (another tab, a
      // double click) or a save that landed since gets a 409, not a stack.
      const saved = await saveDeckRevision(documentId, before, undefined, idToken, undoable.revisionId);
      setUndoState(null);
      writtenRef.current(saved.id);
      return true;
    } catch (err) {
      // An unreachable server during Undo restored nothing; the offer stays.
      setError(err instanceof TypeError
        ? { kind: 'failed', message: 'The server could not be reached, so nothing was restored. Undo is still offered — try again once the page reconnects.' }
        : deckAgentErrorOf(err));
      return false;
    } finally {
      undoing.current = false;
    }
  }, [undoable, idToken, documentId]);

  const clearError = useCallback(() => setError(null), []);

  const live = pending ? status.get(pending.requestId) : undefined;
  const phaseLabel = pending ? (live?.label ?? (pending.runId ? 'Starting' : 'Sending')) : undefined;

  const generatingSlideIds = useMemo(() => {
    const ids = new Set<string>();
    for (const activity of status.active) {
      if (activity.scope === 'slide' && activity.slideId && !settledIds.has(activity.requestId)) ids.add(activity.slideId);
    }
    if (pending?.scope.kind === 'slide' || pending?.scope.kind === 'element') ids.add(pending.scope.slideId);
    if (pending?.placeholderSlideId) ids.add(pending.placeholderSlideId);
    return [...ids];
  }, [status.active, settledIds, pending]);

  return useMemo(() => ({
    revise,
    createSlide,
    generateDeck,
    cancel,
    undo,
    canUndo,
    undoable,
    busy: !!pending,
    pending,
    ...(live ? { live } : {}),
    ...(phaseLabel ? { phaseLabel } : {}),
    generatingSlideIds,
    lastResult,
    error,
    clearError,
    status,
  }), [revise, createSlide, generateDeck, cancel, undo, canUndo, undoable, pending, live, phaseLabel, generatingSlideIds, lastResult, error, clearError, status]);
}

export default useDeckAgent;
