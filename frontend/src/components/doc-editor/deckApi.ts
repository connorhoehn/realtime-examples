// frontend/src/components/doc-editor/deckApi.ts
//
// The platform calls the presentation editor is built on.
//
//   POST /api/deck/preview            → the slides, as SVG. Writes nothing.
//   POST /api/deck/fixture            → a DeckSpec drafted from real material.
//   POST /api/deck/revise             → the spec with the agent's edit (a slide, one
//                                       field of it, or the deck). Writes nothing.
//   POST /api/documents/:id/revisions → the only call that persists anything.
//   GET  /api/documents/:id/revisions/:rev/spec → what a revision was rendered from.
//
// Preview and save are deliberately separate routes on the server, and they
// stay separate here: editing is previewing until someone saves, and a preview
// that quietly filed a revision would leave a trail of versions nobody asked
// for.
//
// Every call carries the same bearer as the rest of the app. The server
// answers `private, no-store`, so nothing here is ever turned into a bare URL.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeckSpec, NewDocumentModalProps, PresentationPreview, PresentationPreviewSlide } from '@connorhoehn/ui-components/doc-editor';
import type { DeckReviseTargetRef } from '@connorhoehn/realtime-modules/client';

/**
 * One row the "Start from" picker can offer.
 *
 * Reached through the modal's own prop type rather than imported by name:
 * 2.345.0 declares `NewPresentationSource` but does not export it from the
 * `doc-editor` barrel, and a local re-declaration would drift the first time
 * the library adds a field. (A one-line barrel fix belongs in the library.)
 */
export type DeckSourceOption = NonNullable<NewDocumentModalProps['recordings']>[number];
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { recordingPickerLabel, toRecordingPickerRow } from '../../lib/recordingLabel';

/** One rendered slide, as `POST /api/deck/preview` returns it. */
export interface DeckPreviewSlide {
  id: string;
  index: number;
  title: string;
  svg: string;
}

export interface DeckPreviewResult {
  title: string;
  slideCount: number;
  slides: DeckPreviewSlide[];
  warnings: string[];
}

/** What `POST /api/deck/fixture` derived, and whether the model wrote it. */
export interface DeckFixtureResult {
  spec: DeckSpec;
  source: 'model' | 'fixture';
  /** Why the model did not write it. Present only when `source` is `fixture`. */
  reason?: string;
}

/** What the deck was drafted from. One of the two ids is required. */
export interface DeckFixtureFrom {
  documentId?: string;
  recordingId?: string;
  personId?: string;
}

export interface SavedDeckRevision {
  id: string;
  label: string;
  createdAt: string;
  slideCount: number;
  slides: Array<{ id: string; index: number; title: string; previewHandle?: string }>;
}

/** How long the editor sits still before asking the server to draw again. */
export const PREVIEW_DEBOUNCE_MS = 400;
/** Renders `useDeckPreview` keeps for a revisit (a revision tab, an undone edit). */
export const PREVIEW_CACHE_LIMIT = 12;

function authorized(idToken: string): HeadersInit {
  return { authorization: `Bearer ${idToken}`, 'content-type': 'application/json' };
}

/**
 * The server's own words when it refuses.
 *
 * A deck is refused for reasons a person can act on — an uncited slide, a
 * chart with no series — and those sentences are written on the server beside
 * the rule that produced them. Replacing them with "Save failed" here would
 * throw away the only part of the answer that says what to change.
 */
async function failure(res: Response, fallback: string): Promise<Error> {
  try {
    const body = await res.json() as { error?: unknown; message?: unknown };
    const said = typeof body.error === 'string' ? body.error
      : typeof body.message === 'string' ? body.message : '';
    if (said) return new Error(said);
  } catch {
    // Not JSON. The status is all there is.
  }
  return new Error(`${fallback} (${res.status})`);
}

/** Renders a spec without keeping it. */
export async function previewDeck(spec: DeckSpec, idToken: string, signal?: AbortSignal): Promise<DeckPreviewResult> {
  const res = await fetch(`${PLATFORM_API_URL}/api/deck/preview`, {
    method: 'POST',
    headers: authorized(idToken),
    body: JSON.stringify({ spec }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw await failure(res, 'The preview could not be rendered');
  return await res.json() as DeckPreviewResult;
}

/** A DeckSpec drafted from a real document and/or a real transcript. */
export async function fetchDeckFixture(
  from: DeckFixtureFrom,
  title: string | undefined,
  idToken: string,
  signal?: AbortSignal,
): Promise<DeckFixtureResult> {
  const res = await fetch(`${PLATFORM_API_URL}/api/deck/fixture`, {
    method: 'POST',
    headers: authorized(idToken),
    body: JSON.stringify({ from, ...(title ? { title } : {}) }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw await failure(res, 'The deck could not be drafted');
  return await res.json() as DeckFixtureResult;
}

/** A source the agent may read and cite, as `/api/deck/revise` names it. */
export interface DeckReviseSourceRef {
  kind: 'document' | 'transcript' | 'recording';
  id: string;
}

/** What `POST /api/deck/revise` answers. `source` is always the model's. */
export interface DeckReviseResult {
  spec: DeckSpec;
  summary: string;
  changedSlideIds: string[];
  warnings: string[];
  source: 'model';
  /** Names this revise in the `pipeline.deck.revise.*` events. Echoed from the request, or minted by the server. */
  requestId?: string;
}

/**
 * The part of a slide a revise is pointed at — "the third bullet" without
 * inventing element ids the DeckSpec does not have. The platform's
 * `DeckReviseTarget` (`validateReviseTarget`): `subtitle` is the deck's own
 * field and needs no slide; everything else needs `slideId`; `index` is a
 * bullet (0-based) or a column (0|1) and nothing else.
 */
export type DeckReviseTarget = DeckReviseTargetRef;

/** What a revise may carry besides the spec and the instruction. */
export interface DeckReviseOptions {
  slideId?: string;
  target?: DeckReviseTarget;
  sources?: DeckReviseSourceRef[];
  /** Turns on the live `pipeline.deck.revise.*` events on `pipeline:run:deck-revise:<documentId>`. */
  documentId?: string;
  /** Letters, digits, `-` and `_`, at most 64. The server mints one when absent. */
  requestId?: string;
}

/**
 * A revise the server refused, with what it said.
 *
 * `status` is the part a person can act on differently: 400 is the request
 * (a target that slide does not have), 502 is an edit the model made that
 * broke the deck's rules, 503 is the model not answering at all. `reason` is
 * the model-side detail the server keeps apart from the plain sentence.
 */
export class DeckReviseError extends Error {
  readonly status: number;
  readonly reason?: string;
  readonly requestId?: string;

  constructor(message: string, status: number, reason?: string, requestId?: string) {
    super(message);
    this.name = 'DeckReviseError';
    this.status = status;
    if (reason) this.reason = reason;
    if (requestId) this.requestId = requestId;
  }
}

/**
 * The deck's sources as the revise route names them. A picker option with no
 * kind is a document; the server tries a transcript too when a "document"
 * reads empty (older revisions recorded transcripts that way).
 */
export function reviseSourceRefs(
  options: ReadonlyArray<{ documentId: string; kind?: 'document' | 'transcript' }>,
): DeckReviseSourceRef[] {
  const seen = new Set<string>();
  return options
    .filter((option) => !seen.has(option.documentId) && !!seen.add(option.documentId))
    .map((option) => ({ kind: option.kind ?? 'document', id: option.documentId }));
}

/**
 * PREVIEW ONLY — the platform marks this route internal and deprecated
 * (`Link: </api/deck/revise-run>; rel="successor-version"`). Composer edits
 * go through `startDeckReviseRun`; nothing here may be applied and saved.
 *
 * Asks the agent to change one slide (`slideId`), one part of it (`target`)
 * or the whole deck. Nothing is saved: the caller applies the returned spec
 * and Save stays the explicit step. A refusal (the model is down, or its edit
 * broke the deck's rules) throws a `DeckReviseError` carrying the server's
 * sentence and status — the deck is never edited on its behalf.
 */
export async function reviseDeck(
  spec: DeckSpec,
  instruction: string,
  opts: DeckReviseOptions,
  idToken: string,
  signal?: AbortSignal,
): Promise<DeckReviseResult> {
  const res = await fetch(`${PLATFORM_API_URL}/api/deck/revise`, {
    method: 'POST',
    headers: authorized(idToken),
    body: JSON.stringify({
      spec,
      instruction,
      ...(opts.slideId ? { slideId: opts.slideId } : {}),
      ...(opts.target ? { target: opts.target } : {}),
      ...(opts.sources?.length ? { sources: opts.sources } : {}),
      ...(opts.documentId ? { documentId: opts.documentId } : {}),
      ...(opts.requestId ? { requestId: opts.requestId } : {}),
    }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    type RefusalBody = { error?: unknown; message?: unknown; reason?: unknown; requestId?: unknown };
    const body: RefusalBody | null = await res.json().then((parsed: unknown) => parsed as RefusalBody, () => null);
    const said = typeof body?.error === 'string' && body.error ? body.error
      : typeof body?.message === 'string' && body.message ? body.message
        : `The agent could not change the deck (${res.status})`;
    throw new DeckReviseError(
      said,
      res.status,
      typeof body?.reason === 'string' ? body.reason : undefined,
      typeof body?.requestId === 'string' ? body.requestId : opts.requestId,
    );
  }
  return await res.json() as DeckReviseResult;
}

/**
 * A composer edit as a pipeline run — `POST /api/deck/revise-run` (REVIEW.md
 * "Composer edits run as pipelines"). The run reads the deck, asks the model,
 * validates, and WRITES the next revision itself (conditioned on
 * `baseRevisionId`). The browser never applies the model's answer: it follows
 * the run and then opens the revision the run wrote.
 */
export interface DeckReviseRunRequest {
  documentId: string;
  instruction: string;
  slideId?: string;
  target?: DeckReviseTarget;
  sources?: DeckReviseSourceRef[];
  /** Idempotency key — a retried POST with the same one answers the same run. */
  requestId: string;
  /** The revision the editor is showing; null when the deck has none yet. */
  baseRevisionId: string | null;
  /** The editor's spec when it has unsaved edits; the run edits it and writes on top of `baseRevisionId`. */
  spec?: DeckSpec;
  /** The requester's display name, for the run's "by …" (the route falls back to the user id). */
  requestedByName?: string;
}

export interface DeckReviseRunStarted {
  runId: string;
  pipelineId: string;
  documentId: string;
  requestId: string;
  /** The same `requestId` already started this run; nothing new was started. */
  replay: boolean;
  channels?: { document: string; run: string };
}

/** Starts the run. 202 answers at once; the edit's outcome arrives as events. */
export async function startDeckReviseRun(
  req: DeckReviseRunRequest,
  idToken: string,
  signal?: AbortSignal,
): Promise<DeckReviseRunStarted> {
  const res = await fetch(`${PLATFORM_API_URL}/api/deck/revise-run`, {
    method: 'POST',
    headers: authorized(idToken),
    body: JSON.stringify({
      documentId: req.documentId,
      instruction: req.instruction,
      requestId: req.requestId,
      baseRevisionId: req.baseRevisionId,
      ...(req.slideId ? { slideId: req.slideId } : {}),
      ...(req.target ? { target: req.target } : {}),
      ...(req.sources?.length ? { sources: req.sources } : {}),
      ...(req.spec ? { spec: req.spec } : {}),
      ...(req.requestedByName?.trim() ? { requestedByName: req.requestedByName.trim() } : {}),
    }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    type RefusalBody = { error?: unknown; message?: unknown; reason?: unknown };
    const body: RefusalBody | null = await res.json().then((parsed: unknown) => parsed as RefusalBody, () => null);
    const said = typeof body?.error === 'string' && body.error ? body.error
      : typeof body?.message === 'string' && body.message ? body.message
        : `The agent could not start (${res.status})`;
    throw new DeckReviseError(said, res.status, typeof body?.reason === 'string' ? body.reason : undefined, req.requestId);
  }
  return await res.json() as DeckReviseRunStarted;
}

/** What a finished `deck-revise` run says about itself (its `write` step's output). */
export interface DeckReviseRunOutcome {
  status: string;
  revisionId?: string | null;
  summary?: string;
  warnings: string[];
  changedSlideIds: string[];
  rebasedOnto?: string;
  error?: string;
  code?: string;
}

/**
 * One read of a run — `GET /api/pipelines/deck-revise/runs/<runId>` — for its
 * summary and warnings (the events carry ids only), or to settle a run whose
 * terminal event never arrived. Read once, never polled. The step outputs are
 * searched rather than addressed by path: the fields are the contract, the
 * nesting is the engine's.
 */
export async function fetchDeckReviseRun(
  runId: string,
  idToken: string,
  signal?: AbortSignal,
): Promise<DeckReviseRunOutcome | null> {
  const res = await fetch(`${PLATFORM_API_URL}/api/pipelines/deck-revise/runs/${encodeURIComponent(runId)}`, {
    headers: { authorization: `Bearer ${idToken}` },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) return null;
  const body = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return null;
  return deckReviseRunOutcomeOf(body);
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Pulls the contract's fields out of a run read, wherever the engine nests them. Pure. */
export function deckReviseRunOutcomeOf(body: Record<string, unknown>): DeckReviseRunOutcome {
  const run = (body.run && typeof body.run === 'object' ? body.run : body) as Record<string, unknown>;
  const found: Record<string, unknown> = {};
  const seen = new Set<unknown>();
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || seen.has(node) || depth > 6) return;
    seen.add(node);
    const obj = node as Record<string, unknown>;
    for (const key of ['revisionId', 'summary', 'warnings', 'changedSlideIds', 'rebasedOnto', 'code']) {
      if (key in obj && !(key in found)) found[key] = obj[key];
    }
    for (const value of Object.values(obj)) walk(value, depth + 1);
  };
  // The write step's output first (its summary carries the check's measured
  // facts; propose's is the model's own claim), then whatever else is there.
  const steps = run.steps ?? run.outputs ?? run;
  const stepList = Array.isArray(steps) ? steps : isRecord(steps) ? Object.entries(steps).map(([nodeId, value]) => (isRecord(value) ? { nodeId, ...value } : value)) : [];
  for (const wanted of ['write', 'check']) {
    const own = stepList.find((entry) => isRecord(entry) && (entry.nodeId === wanted || entry.stepId === wanted || entry.id === wanted));
    if (own) walk(own, 0);
  }
  walk(steps, 0);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const error = typeof run.error === 'string' ? run.error
    : run.error && typeof (run.error as { message?: unknown }).message === 'string' ? (run.error as { message: string }).message : undefined;
  return {
    status: typeof run.status === 'string' ? run.status : 'unknown',
    ...(found.revisionId === null ? { revisionId: null } : typeof found.revisionId === 'string' ? { revisionId: found.revisionId } : {}),
    ...(typeof found.summary === 'string' ? { summary: found.summary } : {}),
    warnings: strings(found.warnings),
    changedSlideIds: strings(found.changedSlideIds),
    ...(typeof found.rebasedOnto === 'string' ? { rebasedOnto: found.rebasedOnto } : {}),
    ...(typeof found.code === 'string' ? { code: found.code } : {}),
    ...(error ? { error } : {}),
  };
}

/** The source a whole-deck draft is grounded in, as the revise route names it. */
export function generateSourceRef(source: DeckGenerateSource): DeckReviseSourceRef {
  return source.from.recordingId
    ? { kind: 'recording', id: source.from.recordingId }
    : { kind: 'document', id: source.from.documentId ?? '' };
}

/** What a whole deck can be drafted from — a grounded file the person can open. */
export interface DeckGenerateSource {
  /** A page document, or a recording whose transcript is ready. */
  from: DeckFixtureFrom;
  /** As the person knows it: "Release plan", "Call with Connor & Frank". */
  title: string;
}

/**
 * What a whole deck can be drafted from, for the composer's "Draft a complete
 * deck from" menu: the page documents the deck already cites or was offered,
 * and the recordings whose transcripts are ready. A transcript cited by the
 * deck is left to the recordings list, which names it by recording — the
 * fixture route takes a `recordingId`, not a transcript id.
 */
export function deckGenerateSources(
  options: ReadonlyArray<{ documentId: string; title: string; kind?: 'document' | 'transcript' }>,
  recordings: ReadonlyArray<{ id: string; title: string }>,
): DeckGenerateSource[] {
  const seen = new Set<string>();
  const out: DeckGenerateSource[] = [];
  for (const option of options) {
    if ((option.kind ?? 'document') !== 'document' || seen.has(option.documentId)) continue;
    seen.add(option.documentId);
    out.push({ from: { documentId: option.documentId }, title: option.title });
  }
  for (const recording of recordings) {
    if (seen.has(recording.id)) continue;
    seen.add(recording.id);
    out.push({ from: { recordingId: recording.id }, title: recording.title });
  }
  return out;
}

/**
 * A complete deck drafted from grounded material — the same
 * `POST /api/deck/fixture` path `/deck` and "New presentation → From a
 * transcript" use. Nothing is saved; the caller applies the spec and Save is
 * still the step that files a revision. `source: 'fixture'` means the model
 * did not write it and `reason` says why — the caller must say so rather than
 * present the fallback as the agent's draft.
 */
export async function generateDeck(
  source: DeckGenerateSource,
  idToken: string,
  opts: { title?: string; signal?: AbortSignal } = {},
): Promise<DeckFixtureResult> {
  return fetchDeckFixture(source.from, opts.title, idToken, opts.signal);
}

/** The revision that landed while this one was being edited. */
export interface DeckRevisionHead {
  id: string;
  label: string;
  createdAt?: string;
  createdBy?: string;
}

/**
 * Someone else saved first. The server refused to file this spec on top of a
 * revision the person never saw; nothing was written.
 */
export class DeckRevisionConflictError extends Error {
  readonly head: DeckRevisionHead | null;

  constructor(head: DeckRevisionHead | null) {
    super(head
      ? `${head.label || head.id} was saved while you were editing, so this was not saved.`
      : 'The presentation changed while you were editing, so this was not saved.');
    this.head = head;
    this.name = 'DeckRevisionConflictError';
  }
}

/**
 * Files the spec as the next revision. The one write in the deck path.
 *
 * `baseRevisionId` is the newest revision the caller knew about (`null` for a
 * deck with none). Given, a save that would land on top of a revision saved
 * since answers `DeckRevisionConflictError` instead of quietly becoming the
 * head. Left out, the save appends wherever the head is now.
 */
export async function saveDeckRevision(
  documentId: string,
  spec: DeckSpec,
  label: string | undefined,
  idToken: string,
  baseRevisionId?: string | null,
): Promise<SavedDeckRevision> {
  const res = await fetch(`${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions`, {
    method: 'POST',
    headers: authorized(idToken),
    body: JSON.stringify({
      spec,
      ...(label ? { label } : {}),
      ...(baseRevisionId !== undefined ? { baseRevisionId } : {}),
    }),
  });
  if (res.status === 409) {
    const body = await res.json().catch(() => null) as { code?: unknown; head?: DeckRevisionHead | null } | null;
    if (body?.code === 'revision-conflict') throw new DeckRevisionConflictError(body.head ?? null);
  }
  if (!res.ok) throw await failure(res, 'The revision could not be saved');
  const body = await res.json() as { revision: SavedDeckRevision };
  return body.revision;
}

/**
 * The spec a revision was rendered from.
 *
 * Null when the revision predates specs being kept — the editor then says so
 * rather than reopening a spec reconstructed from the revision's pictures,
 * which would be a different deck wearing the same label.
 */
export async function fetchRevisionSpec(
  documentId: string,
  revisionId: string,
  idToken: string,
  signal?: AbortSignal,
): Promise<DeckSpec | null> {
  const res = await fetch(
    `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions/${encodeURIComponent(revisionId)}/spec`,
    { headers: { authorization: `Bearer ${idToken}` }, ...(signal ? { signal } : {}) },
  );
  if (res.status === 404 || res.status === 409) return null;
  if (!res.ok) throw await failure(res, 'The revision could not be read');
  const body = await res.json() as { spec?: DeckSpec } | DeckSpec;
  const spec = (body as { spec?: DeckSpec }).spec ?? (body as DeckSpec);
  return spec && Array.isArray((spec as DeckSpec).slides) ? spec as DeckSpec : null;
}

/**
 * The preview for whatever spec was last requested, debounced.
 *
 * Request-driven rather than spec-driven, because the library's editor calls
 * `onRequestPreview` for two different reasons — the spec changed, and the
 * person pressed Retry on a failed render — and only a request can express the
 * second. Keying on the spec instead would make Retry a no-op.
 *
 * The three states are the library's: 'loading' until the first render lands,
 * `{ error }` when the server refused, `{ slides }` when it drew. The previous
 * slides stay on screen while a new render is in flight — the editor asks on
 * every keystroke, and a stage that blanks each time is unusable — so
 * 'loading' is reported only while there is nothing yet.
 */
/**
 * The preview's slides as the editor takes them. The renderer answers the
 * spec's slides in order and then the slides it APPENDS — the Sources slide
 * (`previewSlideIdentity` on the platform: index past the spec is `sources`).
 * Those are marked `generated`: the editor shows and counts them as slides of
 * the deck (they are in the revision's `slideCount` and the `.pptx`) but
 * offers no form for them. Marked by position against the spec that was sent,
 * so a stale render never promotes a deleted slide to a locked one.
 */
export function previewSlidesOf(result: Pick<DeckPreviewResult, 'slides'>, spec: Pick<DeckSpec, 'slides'>): PresentationPreviewSlide[] {
  const own = spec.slides.length;
  return result.slides.map((slide, position) => {
    const generated = (typeof slide.index === 'number' ? slide.index : position + 1) > own;
    return {
      id: slide.id,
      svg: slide.svg,
      ...(slide.title ? { title: slide.title } : {}),
      ...(generated ? { generated: true } : {}),
    };
  });
}

export function useDeckPreview(
  idToken: string | null,
  warn?: (warnings: string[]) => void,
): { preview: PresentationPreview; request: (spec: DeckSpec, cacheKey?: string) => void } {
  const [preview, setPreview] = useState<PresentationPreview>('loading');
  // Renders by `cacheKey` (the caller's key for what the slides SHOW): the
  // same content draws the same SVGs, so a revision tab visited again shows
  // its slides at once and asks the renderer nothing. Bounded, per mount.
  const drawn = useRef<Map<string, { slides: PresentationPreviewSlide[]; warnings: string[] }>>(new Map());
  const warnRef = useRef(warn);
  warnRef.current = warn;
  const tokenRef = useRef(idToken);
  tokenRef.current = idToken;
  const timer = useRef<number | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const drew = useRef(false);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    inFlight.current?.abort();
  }, []);

  const request = useCallback((spec: DeckSpec, cacheKey?: string) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    const hit = cacheKey !== undefined ? drawn.current.get(cacheKey) : undefined;
    if (hit) {
      inFlight.current?.abort();
      drew.current = true;
      setPreview({ slides: hit.slides });
      warnRef.current?.(hit.warnings);
      return;
    }
    timer.current = window.setTimeout(() => {
      const token = tokenRef.current;
      if (!token) return;
      // One render at a time: a keystroke that outruns the debounce would
      // otherwise land out of order and show an older spec's slides.
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      if (!drew.current) setPreview('loading');
      void (async () => {
        try {
          const result = await previewDeck(spec, token, controller.signal);
          if (controller.signal.aborted) return;
          drew.current = true;
          const slides = previewSlidesOf(result, spec);
          setPreview({ slides });
          warnRef.current?.(result.warnings ?? []);
          if (cacheKey !== undefined) {
            drawn.current.delete(cacheKey);
            drawn.current.set(cacheKey, { slides, warnings: result.warnings ?? [] });
            if (drawn.current.size > PREVIEW_CACHE_LIMIT) drawn.current.delete(drawn.current.keys().next().value as string);
          }
        } catch (err) {
          if (controller.signal.aborted) return;
          setPreview({ error: err instanceof Error ? err.message : 'The preview could not be rendered' });
        }
      })();
    }, PREVIEW_DEBOUNCE_MS);
  }, []);

  return { preview, request };
}

/**
 * The transcripts this person can build a deck from.
 *
 * `GET /api/recordings` scoped to the caller — the same list the Recordings
 * page shows them — filtered to the ones whose transcript is actually ready.
 * A recording still transcribing has nothing for the generator to read, and
 * offering it would produce a deck about an empty meeting.
 *
 * An empty answer is an empty picker, not a fabricated one: what this list
 * does NOT contain is a recording the person cannot open.
 */
export function useDeckRecordings(idToken: string | null, enabled = true, personId?: string): DeckSourceOption[] {
  const [recordings, setRecordings] = useState<DeckSourceOption[]>([]);

  useEffect(() => {
    if (!idToken || !enabled) return undefined;
    const controller = new AbortController();
    let live = true;
    void (async () => {
      try {
        const res = await fetch(`${PLATFORM_API_URL}/api/recordings?limit=50`, {
          headers: { authorization: `Bearer ${idToken}` },
          signal: controller.signal,
        });
        if (!res.ok) return;
        const body = await res.json() as { items?: Array<Record<string, unknown>> };
        if (!live) return;
        setRecordings((body.items ?? [])
          .filter((item) => item.transcriptStatus === undefined || item.transcriptStatus === 'ready')
          .map((item) => ({
            id: String(item.recordingId ?? ''),
            title: recordingPickerLabel(toRecordingPickerRow(item), personId),
            kind: 'transcript' as const,
          }))
          .filter((item) => !!item.id));
      } catch {
        // No recordings to offer is a real answer; the picker says so itself.
      }
    })();
    return () => { live = false; controller.abort(); };
  }, [idToken, enabled, personId]);

  return recordings;
}

/** What a presentation row says beyond its title: `v2 · 7 slides`. */
export interface DeckRowSummary {
  revisionLabel: string;
  slideCount: number;
}

/** How many presentation rows one page of the list will ask about. */
export const MAX_DECK_ROW_SUMMARIES = 12;

/**
 * The newest revision label and slide count for each presentation on screen.
 *
 * One capped read (`GET /api/deck/row-summaries?ids=…`) for the rows the list
 * is actually showing. The list is org-wide but a deck's revisions answer only
 * its readers (platform NFR #135), so the per-row `/revisions` reads this used
 * to make logged a 404 for every deck the viewer may not open; the batch leaves
 * those out instead. A deck that answers nothing gets no chip rather than
 * "0 slides", which would be a claim about an empty deck.
 */
export function useDeckRowSummaries(
  documentIds: readonly string[],
  idToken: string | null,
): Record<string, DeckRowSummary> {
  const [summaries, setSummaries] = useState<Record<string, DeckRowSummary>>({});
  const key = documentIds.slice(0, MAX_DECK_ROW_SUMMARIES).join(',');

  useEffect(() => {
    if (!idToken || !key) return undefined;
    const controller = new AbortController();
    let live = true;
    void (async () => {
      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/deck/row-summaries?ids=${key.split(',').map(encodeURIComponent).join(',')}`,
          { headers: { authorization: `Bearer ${idToken}` }, signal: controller.signal },
        );
        if (!res.ok) return;
        const body = await res.json() as { summaries?: Record<string, { revisionLabel?: string; slideCount?: number }> };
        if (!live) return;
        const next: Record<string, DeckRowSummary> = {};
        for (const [documentId, summary] of Object.entries(body.summaries ?? {})) {
          if (summary?.revisionLabel) next[documentId] = { revisionLabel: summary.revisionLabel, slideCount: Number(summary.slideCount ?? 0) };
        }
        setSummaries((current) => ({ ...current, ...next }));
      } catch {
        // Decks that cannot be read keep their titles and say nothing more.
      }
    })();
    return () => { live = false; controller.abort(); };
  }, [key, idToken]);

  return summaries;
}
