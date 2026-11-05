// frontend/src/work-graph/previews.tsx
//
// Turning an authorized preview handle into something a card can show.
//
// The platform serves each revision's preview as viewer-scoped bytes behind
// the same bearer as every other call (`private`: this browser may keep the
// immutable bytes, no shared cache may). That rules out putting a URL in an
// `<img src>`: the request would carry no credential and come back 403, and a
// shareable URL is exactly what a viewer-scoped response says not to make. So
// the bytes are fetched — many per request when the client can batch, one
// authorization pass per batch — held as an object URL for as long as the
// card is on screen, and revoked the moment it is not.
//
// What this deliberately does NOT do is draw anything when a preview is
// missing. A grey rectangle where a deck should be is a claim that the deck
// looks like that; an absent preview should look absent.
//
// It does, however, tell the absences apart, and it tells apart two very
// different REASONS a preview did not arrive. "Not fetched yet" is not an
// absence at all — the bytes are simply not here YET — so it gets a
// skeleton frame, not a sentence: a sentence like "Preview unavailable"
// reads as a verdict on the revision, when the truth is just "ask again in
// a moment". "The server answered, and it has no bytes for this" (a 404) is
// the actual standing fact: a deck's slide images were written to a store
// that did not survive a restart while the revision rows did, and no amount
// of retrying changes that. "The request never reached the server, or it
// answered with a fault" (a network failure, a 5xx, a timeout) is a
// different situation with a different remedy: the same fetch might just
// work on a second try, so that state gets a Retry action instead of a
// verdict about the revision. Collapsing any of these into one sentence —
// which is what happened while the local Tilt forward to the preview
// service was flapping — tells the reader something that is not true.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, InlinePlaceholder, SkeletonCard, Text } from '@connorhoehn/ui-components/shared';
import { ImageThumbnail } from '@connorhoehn/ui-components/shared';
import { WorkGraphApiError, type WorkGraphApiClient } from './api';

export interface PreviewScope {
  personId: string;
  day: string;
  timezone: string;
}

/** Bounded: a day's worth of revisions, not an unbounded image cache. */
export const MAX_CACHED_PREVIEWS = 60;

/** A new object with `key` gone, or the same reference when it was never in it. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/**
 * The first batch is small, so the card on screen (first in the caller's
 * order) is not held behind a whole deck's slides; the rest go in larger
 * batches. Each batch is ONE authorization pass on the server.
 */
export const FIRST_PREVIEW_BATCH = 6;
export const PREVIEW_BATCH = 24;

/** A resolved preview as the pane and cards draw it (also the deck pane's slides). */
export function previewThumbnail(url: string, alt: string): ReactNode {
  return (
    <ImageThumbnail
      src={url}
      alt={alt}
      aspectRatio="video"
      rounded
      // Eager: the bytes are already in memory (a `blob:` URL this hook
      // fetched), so there is nothing to defer. Native lazy-loading
      // never fired inside the pane's scroll container and the canvas's
      // transformed layer — the image sat at complete=false, 0×0, while
      // a valid SVG was in hand, and the pane showed a blank slide.
      loading="eager"
      // No broken-image glyph: an absent preview looks absent.
      fallback={null}
      className="w-full"
      data-testid="work-artifact-preview"
    />
  );
}

/**
 * A handle exists, so bytes ARE coming — this is "not yet", not
 * "unavailable". A skeleton says that; a sentence like "Preview
 * unavailable" would claim a verdict that has not been reached.
 */
export function previewSkeleton(): ReactNode {
  return (
    <div
      role="status"
      aria-label="Loading preview…"
      className="aspect-video w-full overflow-hidden rounded-lg"
      data-testid="work-artifact-preview-loading"
    >
      <SkeletonCard width="100%" height="100%" rounded="lg" />
    </div>
  );
}

export interface UseArtifactPreviewsOptions {
  /** `fetchPreviews`, when the client has it, asks for many handles per request. */
  api: Pick<WorkGraphApiClient, 'fetchPreview'> & Partial<Pick<WorkGraphApiClient, 'fetchPreviews'>>;
  scope: PreviewScope;
  enabled?: boolean;
  /**
   * Whether the source is reachable right now — the graph stream's own
   * status (`ready`/`partial`). A `failed` preview is retried the moment this
   * turns true again (a platform restart, a stream reconnect), besides the
   * bounded backoff below. Omitted: only the backoff and the browser's
   * `online` event.
   */
  reachable?: boolean;
  /** Backoff between automatic retries of a `failed` preview; its length bounds them. Tests shorten it. */
  retryDelaysMs?: readonly number[];
}

/**
 * A `failed` preview (network/5xx/timeout) is retried on its own: 2 s, 5 s,
 * 15 s, 30 s, then it waits for Retry or for the source to come back. After a
 * platform restart a node card used to sit on "Preview could not be loaded"
 * until someone clicked Retry (NFR #86). A 404 (`absent`) is final and is
 * never retried.
 */
export const PREVIEW_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000, 30_000];

export interface ArtifactPreviews {
  /**
   * A card-sized thumbnail; a skeleton frame while it is still resolving; a
   * sentence when the server answered that it has no bytes for this one; a
   * different sentence with a Retry action when the fetch itself failed.
   */
  render(handle: string | undefined, alt: string): ReactNode;
  /** `pending` until an answer, then `ready`, `absent` (404) or `failed` (network/5xx/timeout). */
  status(handle: string | undefined): 'pending' | 'ready' | 'absent' | 'failed';
  /**
   * The resolved object URL, for a viewer that needs the bytes rather than a
   * thumbnail — the larger-preview lightbox. Undefined while it is still
   * resolving, and after the scope it was authorized for has gone.
   */
  url(handle: string | undefined): string | undefined;
  /**
   * Re-attempts one handle that landed in `failed`. A no-op for any other
   * status — there is nothing a retry changes about `absent`, and `pending`
   * is already in flight.
   */
  retry(handle: string | undefined): void;
}

/**
 * Resolves each handle once and hands back a renderer for it.
 *
 * Every fetch is fenced by the scope it started in: leaving the person, the
 * day or the timezone aborts what is in flight and revokes what landed, so a
 * previous viewer's deck can never appear beside a new one's.
 */
export function useArtifactPreviews(
  handles: readonly string[],
  { api, scope, enabled = true, reachable, retryDelaysMs = PREVIEW_RETRY_DELAYS_MS }: UseArtifactPreviewsOptions,
): ArtifactPreviews {
  const scopeKey = `${scope.personId}\u0000${scope.day}\u0000${scope.timezone}`;
  // Capped in the CALLER's order — the caller lists what is on screen first —
  // and only then sorted, so an unchanged set does not restart the fetches
  // just because the snapshot re-ordered its revisions. Sorting before the
  // cap dropped whichever handles sorted last: on a day with many decks the
  // newest revision of a deck (the one its card shows) was cut, and the card
  // sat on a loading skeleton for a preview that was never requested.
  const prioritized = useMemo(
    () => [...new Set(handles)].filter(Boolean).slice(0, MAX_CACHED_PREVIEWS),
    [handles],
  );
  const wantedKey = useMemo(() => [...prioritized].sort().join('\u0000'), [prioritized]);
  // The fetch effect keys on the SORTED set but asks in priority order.
  const prioritizedRef = useRef(prioritized);
  prioritizedRef.current = prioritized;

  const [urls, setUrls] = useState<Record<string, string>>({});
  // Handles the server answered about and had nothing for (404). Kept apart
  // from `urls` because "asked and refused" and "not asked yet" are
  // different things to show.
  const [absent, setAbsent] = useState<Record<string, true>>({});
  // Handles whose fetch never got an answer at all — the request failed at
  // the network level, or the server answered with a fault. Kept apart from
  // `absent` because this one is worth a Retry button and `absent` is not:
  // a 404 is a settled fact about the revision, this is a fact about the one
  // attempt that just failed.
  const [failed, setFailed] = useState<Record<string, true>>({});
  const [failures, setFailures] = useState(0);
  const cache = useRef(new Map<string, string>());
  // Scope and api change identity on nearly every render (see the
  // eslint-disable notes below); `retry` needs the CURRENT one without
  // forcing the fetch effect to re-run just because a render happened.
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const apiRef = useRef(api);
  apiRef.current = api;

  useEffect(() => {
    // A scope change invalidates everything: these bytes were authorized for
    // the previous person/day, and nothing about them carries over.
    for (const url of cache.current.values()) URL.revokeObjectURL(url);
    cache.current.clear();
    setUrls({});
    setAbsent({});
    setFailed({});
  }, [scopeKey, api]);

  // One attempt at one handle, shared by the batch effect below and by
  // `retry`. A 404 is `absent`; anything else that is not an abort — a
  // network failure, a 5xx, a timeout — is `failed`.
  // Records one handle's outcome, whichever request produced it.
  const settle = useCallback((handle: string, outcome: Blob | 'absent' | 'failed') => {
    if (outcome === 'absent') {
      setAbsent((current) => ({ ...current, [handle]: true }));
      setFailed((current) => without(current, handle));
      return;
    }
    if (outcome === 'failed') {
      setFailed((current) => ({ ...current, [handle]: true }));
      // Counted, so a retry that fails again schedules the next round even
      // though the set of failed handles did not change.
      setFailures((count) => count + 1);
      return;
    }
    const url = URL.createObjectURL(outcome);
    cache.current.set(handle, url);
    setUrls((current) => ({ ...current, [handle]: url }));
    setAbsent((current) => without(current, handle));
    setFailed((current) => without(current, handle));
  }, []);

  const resolveOne = useCallback(async (handle: string, signal: AbortSignal | undefined, live: () => boolean) => {
    try {
      const blob = await apiRef.current.fetchPreview(handle, scopeRef.current, signal);
      if (!live()) return;
      settle(handle, blob);
    } catch (error) {
      // An abort is NOT an unavailable preview: the scope simply moved, or a
      // newer retry superseded this one.
      if (!live() || signal?.aborted) return;
      settle(handle, error instanceof WorkGraphApiError && error.status === 404 ? 'absent' : 'failed');
    }
  }, [settle]);

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    let live = true;
    const pending = prioritizedRef.current.filter((handle) => !cache.current.has(handle));
    const batch = apiRef.current.fetchPreviews;

    if (!batch) {
      void Promise.all(pending.map((handle) => resolveOne(handle, controller.signal, () => live)));
    } else {
      const chunks: string[][] = [];
      for (let index = 0; index < pending.length;) {
        const size = index === 0 ? FIRST_PREVIEW_BATCH : PREVIEW_BATCH;
        chunks.push(pending.slice(index, index + size));
        index += size;
      }
      void Promise.all(chunks.map(async (chunk) => {
        try {
          const answers = await batch(chunk, scopeRef.current, controller.signal);
          if (!live) return;
          for (const answer of answers) settle(answer.handle, answer.status === 'ready' ? answer.blob : answer.status);
        } catch {
          // The request as a whole failed (network, 5xx, refused): every
          // handle in it is worth a Retry. An abort is not a failure.
          if (!live || controller.signal.aborted) return;
          for (const handle of chunk) settle(handle, 'failed');
        }
      }));
    }

    return () => {
      live = false;
      controller.abort();
    };
    // `scope` is re-created each render; `scopeKey` is the value that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey, scopeKey, enabled, api, resolveOne, settle]);

  useEffect(() => {
    const held = cache.current;
    return () => {
      for (const url of held.values()) URL.revokeObjectURL(url);
      held.clear();
    };
  }, []);

  const retry = useCallback((handle: string | undefined) => {
    if (!handle) return;
    // Not cached (a `failed` handle never reached the cache), so this is a
    // fresh attempt rather than a re-read of something already resolved.
    void resolveOne(handle, undefined, () => true);
  }, [resolveOne]);

  // Automatic retries of `failed` handles. One timer for the whole set: the
  // failures after an outage arrive together, and one round asks for all of
  // them (bounded by `retryDelaysMs.length` rounds until something resets it).
  const failedKey = useMemo(() => Object.keys(failed).sort().join('\u0000'), [failed]);
  const autoRound = useRef(0);
  const retryFailed = useCallback(() => {
    for (const handle of failedKey ? failedKey.split('\u0000') : []) retry(handle);
  }, [failedKey, retry]);
  const retryFailedRef = useRef(retryFailed);
  retryFailedRef.current = retryFailed;
  useEffect(() => {
    if (!enabled || !failedKey) { if (!failedKey) autoRound.current = 0; return undefined; }
    const delay = retryDelaysMs[autoRound.current];
    if (delay === undefined) return undefined;
    const timer = setTimeout(() => {
      autoRound.current += 1;
      retryFailedRef.current();
    }, delay);
    return () => clearTimeout(timer);
  }, [failedKey, failures, enabled, retryDelaysMs]);
  // The source came back (stream reconnected, platform answered again, the
  // browser went online): ask again now and restart the backoff.
  const wasReachable = useRef(reachable);
  useEffect(() => {
    const before = wasReachable.current;
    wasReachable.current = reachable;
    if (reachable && before === false) { autoRound.current = 0; retryFailedRef.current(); }
  }, [reachable]);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onOnline = () => { autoRound.current = 0; retryFailedRef.current(); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  return useMemo(() => ({
    url: (handle: string | undefined) => (handle ? urls[handle] : undefined),
    status: (handle: string | undefined) => {
      if (!handle) return 'pending' as const;
      if (urls[handle]) return 'ready' as const;
      if (absent[handle]) return 'absent' as const;
      return failed[handle] ? ('failed' as const) : ('pending' as const);
    },
    retry,
    render: (handle: string | undefined, alt: string) => {
      const url = handle ? urls[handle] : undefined;
      if (url) return previewThumbnail(url, alt);
      if (handle && failed[handle]) {
        return (
          <InlinePlaceholder
            size="sm"
            align="center"
            className="h-full"
            data-testid="work-artifact-preview-failed"
            action={(
              <Button size="sm" variant="ghost" onClick={() => retry(handle)} data-testid="work-artifact-preview-retry">
                Retry
              </Button>
            )}
          >
            Preview could not be loaded.
          </InlinePlaceholder>
        );
      }
      if (handle && absent[handle]) {
        return (
          <Text className="flex h-full items-center justify-center px-4 text-center text-[13px] text-text-secondary" data-testid="work-artifact-preview-absent">
            This image is no longer stored. The revision itself is intact — reopen the deck to render it again.
          </Text>
        );
      }
      // A handle exists, so bytes ARE coming — this is "not yet", not
      // "unavailable". A skeleton says that; a sentence like "Preview
      // unavailable" would claim a verdict that has not been reached.
      if (handle) return previewSkeleton();
      return undefined;
    },
  }), [urls, absent, failed, retry]);
}
