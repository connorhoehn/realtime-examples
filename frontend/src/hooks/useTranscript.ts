// useTranscript — fetches transcript JSON + summary markdown for a
// recording, polling while the worker is still processing.
//
// This used to poll forever. The 202 said `status: 'pending'` and nothing
// else, so the only move available was to ask again — and since a job that
// nothing ever picked up stays 'pending' indefinitely, "ask again" ran until
// the tab closed. Six identical requests were observed for one recording
// whose transcript does not exist and never will.
//
// The server now answers the question that was missing: `terminal` (will
// this answer ever change?) and `retryAfterMs` (how long to wait). The
// schedule lives with the service that knows the job's timing rather than
// being guessed at here. This hook also keeps its own ceiling on attempts,
// so a server that forgets to set `terminal` still can't produce an
// unbounded poll from this page.
//
// API contract:
//   GET /api/recordings/:id/transcript
//     200 application/json — TranscriptDoc (when ready)
//     202 application/json — { status, terminal, retryAfterMs, error, … }
//     404                  — not opted into / not authorized
//
//   GET /api/recordings/:id/summary
//     200 text/markdown    — summary text (when ready)
//     202 application/json — status payload (in flight)
//     404                  — not opted into

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  TranscriptSegment,
  TranscriptStatus,
} from '@connorhoehn/ui-components/video';

interface TranscriptDoc {
  recordingId: string;
  callId: string;
  channelArn: string;
  durationMs: number;
  speakerCount: number;
  languages: string[];
  segments: TranscriptSegment[];
}

export interface UseTranscriptResult {
  status: TranscriptStatus;
  segments: TranscriptSegment[] | null;
  summaryMarkdown: string | null;
  errorMessage: string | null;
  refresh: () => void;
  /** True once we have stopped asking. `refresh` still works. */
  stoppedPolling: boolean;
  /**
   * The server told us nothing ever picked the job up — as distinct from
   * `status: 'failed'`, where a worker ran and could not finish.
   *
   * This has to be its own field because `status` cannot carry it. The
   * panels only understand idle/pending/processing/ready/failed, so a
   * stalled job is reported to them as 'failed' (below) — and a page that
   * tried to recognise the stall by looking for a still-pending status
   * therefore never saw one. Keeping the distinction here means the page
   * can say "nothing picked this up" without the panels needing a sixth
   * status.
   */
  stalled: boolean;
}

const PLATFORM_API_URL =
  (import.meta as any).env?.VITE_PLATFORM_API_URL ?? '/api';

/** Fallback wait when the server sends no `retryAfterMs`. */
const DEFAULT_POLL_MS = 5_000;

/**
 * Our own ceiling on attempts, independent of the server's `terminal` flag.
 * Belt and braces: the server deciding when to stop is the right design, but
 * this page should not be capable of an unbounded poll even if that flag
 * goes missing.
 */
const MAX_POLLS = 20;

async function fetchTranscript(
  recordingId: string,
  token: string,
): Promise<
  | { kind: 'ready'; doc: TranscriptDoc }
  | {
      kind: 'inflight';
      status: TranscriptStatus;
      error: string | null;
      terminal: boolean;
      retryAfterMs: number;
      /** The server said 'stalled': queued, never picked up. */
      stalled: boolean;
    }
  | { kind: 'idle' }
> {
  const r = await fetch(
    `${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(recordingId)}/transcript`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (r.status === 404) return { kind: 'idle' };
  if (r.status === 202) {
    const body = await r.json().catch(() => ({}));
    // 'stalled' means nothing ever picked the job up — as opposed to
    // 'failed', where a worker ran and gave up. The panels only know
    // 'failed', so both land there, but the message below keeps them apart
    // for whoever has to go and look.
    const stalled = body.status === 'stalled';
    return {
      kind: 'inflight',
      stalled,
      status: (stalled ? 'failed' : body.status ?? 'processing') as TranscriptStatus,
      error: stalled
        ? 'No transcript ever arrived for this recording. The job was queued '
          + 'but nothing picked it up, so it is not on its way — the '
          + 'transcription worker was most likely not running.'
        : body.error ?? null,
      terminal: body.terminal === true,
      retryAfterMs:
        typeof body.retryAfterMs === 'number' && body.retryAfterMs > 0
          ? body.retryAfterMs
          : DEFAULT_POLL_MS,
    };
  }
  if (!r.ok) throw new Error(`transcript fetch ${r.status}`);
  return { kind: 'ready', doc: (await r.json()) as TranscriptDoc };
}

async function fetchSummary(recordingId: string, token: string): Promise<string | null> {
  const r = await fetch(
    `${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(recordingId)}/summary`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (r.status === 404 || r.status === 202) return null;
  if (!r.ok) throw new Error(`summary fetch ${r.status}`);
  return await r.text();
}

export function useTranscript(
  recordingId: string | null | undefined,
  token: string | null | undefined,
): UseTranscriptResult {
  const [status, setStatus] = useState<TranscriptStatus>('idle');
  const [segments, setSegments] = useState<TranscriptSegment[] | null>(null);
  const [summaryMarkdown, setSummaryMarkdown] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const pollHandleRef = useRef<number | null>(null);
  const [pulse, setPulse] = useState(0);
  const [polls, setPolls] = useState(0);
  const [stoppedPolling, setStoppedPolling] = useState(false);
  const [stalled, setStalled] = useState(false);
  // Read inside the effect without making the effect depend on it — the
  // count must not itself trigger a fetch, or it becomes the loop.
  const pollsRef = useRef(polls);
  pollsRef.current = polls;

  const refresh = useCallback(() => {
    setPolls(0);
    setStoppedPolling(false);
    setStalled(false);
    setPulse((n) => n + 1);
  }, []);

  // A new recording is a fresh budget.
  useEffect(() => {
    setPolls(0);
    setStoppedPolling(false);
    setStalled(false);
  }, [recordingId]);

  useEffect(() => {
    if (!recordingId || !token) {
      setStatus('idle');
      setSegments(null);
      setSummaryMarkdown(null);
      setErrorMessage(null);
      return;
    }

    let cancelled = false;
    const run = async () => {
      try {
        const t = await fetchTranscript(recordingId, token);
        if (cancelled) return;
        if (t.kind === 'idle') {
          setStatus('idle');
          setSegments(null);
          setSummaryMarkdown(null);
          setErrorMessage(null);
          setStalled(false);
          return;
        }
        if (t.kind === 'inflight') {
          setStatus(t.status);
          setErrorMessage(t.error);
          setStalled(t.stalled);
          if (pollHandleRef.current != null) {
            clearTimeout(pollHandleRef.current);
            pollHandleRef.current = null;
          }
          // Stop when the server says the answer will not change, or when
          // we have asked enough times. Either way we stop — the previous
          // version had neither condition and so had no way to stop at all.
          if (t.terminal || pollsRef.current + 1 >= MAX_POLLS) {
            setStoppedPolling(true);
            return;
          }
          // Not `refresh` — that resets the budget, which would make the
          // schedule below its own perpetual-motion machine.
          pollHandleRef.current = window.setTimeout(() => {
            setPolls((n) => n + 1);
            setPulse((n) => n + 1);
          }, t.retryAfterMs);
          return;
        }
        // Ready — load both transcript + summary in parallel.
        setStatus('ready');
        setSegments(t.doc.segments);
        setErrorMessage(null);
        setStalled(false);
        const md = await fetchSummary(recordingId, token);
        if (cancelled) return;
        setSummaryMarkdown(md);
      } catch (err) {
        if (cancelled) return;
        setStatus('failed');
        setErrorMessage(err instanceof Error ? err.message : String(err));
        setStalled(false);
      }
    };

    run();
    return () => {
      cancelled = true;
      if (pollHandleRef.current != null) {
        clearTimeout(pollHandleRef.current);
        pollHandleRef.current = null;
      }
    };
  }, [recordingId, token, pulse, refresh]);

  return { status, segments, summaryMarkdown, errorMessage, refresh, stoppedPolling, stalled };
}
