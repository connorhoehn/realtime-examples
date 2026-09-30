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
//
// The summary is a SECOND job over the transcript, and it can fail on its
// own. It used to share `transcriptStatus`, so an LLM outage reported the
// TRANSCRIPTION as failed and the perfectly readable transcript went
// unmentioned. Both routes now carry `X-Summary-Status` — 'ready' |
// 'failed' | 'pending' | 'processing' | 'none' — because the summary
// response body is markdown and has nowhere else to put it, and the failed
// case answers 200 with an explanatory body rather than a status code an
// older client would turn into `null` and an empty panel.
//
// Verified against the running service (2026-09-07): the 202 body is
//   { status, recordingId, terminal, retryAfterMs, waitedMs, waitedFrom,
//     error, generatedAt, summaryStatus, summaryError }
// where `waitedFrom` is the ISO instant the stall clock runs from —
// `transcriptStatusAt` when the row has one, `endedAt` for older rows.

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

/**
 * `TranscriptSegment.speakerId` is typed required, but the transcription
 * service has sent rows without one (an unattributed stretch, or a source
 * that only carried the human label) — and `TranscriptPanel` reads
 * `speakerId.length` unconditionally to pick the speaker's color, which
 * crashed the whole Recordings page on the first such row
 * (`Cannot read properties of undefined (reading 'length')`, ui-components
 * video bundle).
 *
 * `speakerLabel` is the same real, per-segment fact — whose speech this is —
 * that already arrived with the row, so it stands in for a missing
 * `speakerId` here: segments from the same speaker still land on one color,
 * and this is the API's own data, not an invented placeholder. Only when
 * neither is present does this fall back to the segment's own start time,
 * which is likewise real per-segment data and, being distinct per row, still
 * avoids the same crash for two speakerless segments.
 */
function withSpeakerId(segments: TranscriptSegment[]): TranscriptSegment[] {
  return segments.map((segment) => (
    segment.speakerId
      ? segment
      : { ...segment, speakerId: segment.speakerLabel || String(segment.startMs) }
  ));
}

/**
 * The summary's own state, straight off `X-Summary-Status`.
 *
 * 'none' is not a failure — it is the server saying no summary was ever
 * produced for this recording (the "no audible legs" placeholder branch,
 * and rows from before summarisation existed).
 */
export type SummaryStatus = 'ready' | 'failed' | 'pending' | 'processing' | 'none';

export interface UseTranscriptResult {
  status: TranscriptStatus;
  segments: TranscriptSegment[] | null;
  summaryMarkdown: string | null;
  /**
   * The summary job's state, independent of `status` above. Null until a
   * response has carried the header — which is only once the transcript is
   * ready, since neither route sends it before then.
   */
  summaryStatus: SummaryStatus | null;
  /** Convenience for the one case the panels have to render differently. */
  summaryFailed: boolean;
  /**
   * Why the summary failed, when the server named a reason. The reason
   * only exists inside the markdown body — a 200 text/markdown response
   * has no JSON field to put it in — so it is lifted out here rather than
   * being re-parsed at every call site.
   */
  summaryError: string | null;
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
  /**
   * ISO instant the server's own stall clock runs from — i.e. when it last
   * saw this job move, not when the call ended.
   *
   * The page used to have no number at all and so could only say "we have
   * stopped waiting". Anything it invented instead would have been wrong
   * for exactly the case that matters: a job re-queued against a month-old
   * recording waited thirty seconds, not a month. Use the server's clock
   * or say nothing.
   */
  waitedFrom: string | null;
}

const PLATFORM_API_URL =
  (import.meta.env as Record<string, string | undefined>).VITE_PLATFORM_API_URL ?? '/api';

/** Fallback wait when the server sends no `retryAfterMs`. */
const DEFAULT_POLL_MS = 5_000;

/**
 * Our own ceiling on attempts, independent of the server's `terminal` flag.
 * Belt and braces: the server deciding when to stop is the right design, but
 * this page should not be capable of an unbounded poll even if that flag
 * goes missing.
 */
const MAX_POLLS = 20;

const SUMMARY_STATUSES: readonly string[] = ['ready', 'failed', 'pending', 'processing', 'none'];

/** `X-Summary-Status`, if the response carried a value we understand. */
function readSummaryStatus(r: Response): SummaryStatus | null {
  const raw = r.headers?.get?.('X-Summary-Status');
  return raw && SUMMARY_STATUSES.includes(raw) ? (raw as SummaryStatus) : null;
}

/**
 * Fallback for when the header does not reach us — which, today, is
 * always in a browser.
 *
 * platform-api sets `X-Summary-Status` but sends no
 * `Access-Control-Expose-Headers`, and this page is cross-origin
 * (localhost:5173 → localhost:13001, per VITE_PLATFORM_API_URL). The
 * fetch spec hides every non-safelisted response header in that case, so
 * `headers.get('X-Summary-Status')` is null in the app even though curl
 * shows the header plainly. Verified against the running service on
 * 2026-09-07: the response carries Allow-Origin / Allow-Credentials /
 * Allow-Methods / Allow-Headers and no Expose-Headers.
 *
 * The one-line fix belongs in platform-api's CORS block, which this agent
 * does not own — so until it lands, read the state back out of the body,
 * whose failure and placeholder shapes are fixed strings. The header is
 * still preferred whenever it is present; delete this the day it arrives.
 *
 * What the body CANNOT distinguish: a summary still running from one that
 * was never produced. Both answer the same "_No summary available for
 * this recording._" placeholder, so both are reported as 'none' rather
 * than one of them being guessed at.
 */
function inferSummaryStatusFromBody(markdown: string | null): SummaryStatus | null {
  const plain = (markdown ?? '').replace(/^[_*\s]+/, '').trim();
  if (!plain) return null;
  if (/^summary generation failed/i.test(plain)) return 'failed';
  if (/^no summary available for this recording/i.test(plain)) return 'none';
  return 'ready';
}

/**
 * Pull the reason out of the failed-summary markdown body, which reads
 *   _Summary generation failed: <reason>_
 *   _The transcript itself is complete and unaffected — …_
 *
 * The second paragraph is the server reassuring the user about the
 * transcript; this page renders its own version of that next to the
 * transcript it can actually see, so only the first is lifted. An
 * unrecognised body is passed through verbatim rather than dropped —
 * being wrong about the shape must not cost the user the reason.
 */
function parseSummaryFailure(markdown: string | null): string | null {
  if (!markdown) return null;
  const firstPara = markdown.split(/\n\s*\n/)[0] ?? '';
  const plain = firstPara.replace(/^[_*\s]+|[_*\s]+$/g, '').trim();
  if (!plain) return null;
  const named = /^summary generation failed(?::\s*(.+?))?\.?$/i.exec(plain);
  if (named) return named[1]?.trim() || null;
  return plain;
}

async function fetchTranscript(
  recordingId: string,
  token: string,
): Promise<
  | { kind: 'ready'; doc: TranscriptDoc; summaryStatus: SummaryStatus | null }
  | {
      kind: 'inflight';
      status: TranscriptStatus;
      error: string | null;
      terminal: boolean;
      retryAfterMs: number;
      /** The server said 'stalled': queued, never picked up. */
      stalled: boolean;
      /** Which clock the server's wait is measured from. */
      waitedFrom: string | null;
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
      waitedFrom: typeof body.waitedFrom === 'string' ? body.waitedFrom : null,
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
  // The transcript response carries the summary's state too, so the page
  // knows which summary panel to draw before the summary body has landed.
  return {
    kind: 'ready',
    doc: (await r.json()) as TranscriptDoc,
    summaryStatus: readSummaryStatus(r),
  };
}

/**
 * The summary body plus the state that explains it.
 *
 * This used to return the markdown alone. A failed summary therefore
 * arrived as a paragraph of prose in a panel headed "Summary" — the
 * server's explanation, rendered where a summary should have been. The
 * text was accurate and the panel still read as a summary that had come
 * out oddly, rather than as a step that had failed. The header is the
 * whole difference between prose and state, so it travels with the body.
 */
async function fetchSummary(
  recordingId: string,
  token: string,
): Promise<{ markdown: string | null; summaryStatus: SummaryStatus | null }> {
  const r = await fetch(
    `${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(recordingId)}/summary`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (r.status === 404 || r.status === 202) {
    return { markdown: null, summaryStatus: readSummaryStatus(r) };
  }
  if (!r.ok) throw new Error(`summary fetch ${r.status}`);
  const markdown = await r.text();
  return {
    markdown,
    // Header first; body only when CORS has eaten the header.
    summaryStatus: readSummaryStatus(r) ?? inferSummaryStatusFromBody(markdown),
  };
}

/**
 * Which status the SUMMARY panel should render, given both jobs' states.
 *
 * Lives here rather than in the page because it is derived state, not
 * markup, and because it is the one place the two axes are collapsed into
 * the five statuses the panels understand. Getting it wrong is how a good
 * transcript ends up under a failure heading.
 *
 * Before the transcript is ready there is only one job to report, so the
 * summary panel simply mirrors the transcript. After it is ready the two
 * are independent.
 */
export function summaryPanelStatus(
  transcriptStatus: TranscriptStatus,
  summaryStatus: SummaryStatus | null,
): TranscriptStatus {
  if (transcriptStatus !== 'ready') return transcriptStatus;
  switch (summaryStatus) {
    case 'failed':
      return 'failed';
    case 'pending':
    case 'processing':
      return 'processing';
    // Not a failure: no summary was ever produced. A red panel here would
    // be a lie about a recording whose transcript is perfectly good.
    case 'none':
      return 'idle';
    default:
      return 'ready';
  }
}

/**
 * How long a job has been waiting, from the server's `waitedFrom` instant.
 *
 * Returns null — not "a while", not a guess — when there is no instant to
 * measure from or it does not parse. A banner that tells someone their job
 * has been waiting twenty minutes has to be right about the twenty
 * minutes, and the only way to be right is to have been given the clock.
 * The tempting local substitute, `endedAt`, is wrong in exactly the case
 * worth reporting: a job re-queued today against a month-old recording has
 * been waiting minutes, not a month.
 */
export function formatWaited(waitedFrom: string | null): string | null {
  if (!waitedFrom) return null;
  const fromMs = Date.parse(waitedFrom);
  if (!Number.isFinite(fromMs)) return null;
  const sec = Math.round((Date.now() - fromMs) / 1000);
  // Clock skew that puts the queue time in the future is not something to
  // render as "waiting -3 seconds".
  if (sec < 0) return null;
  if (sec < 90) return `${Math.max(sec, 1)} second${sec === 1 ? '' : 's'}`;
  const min = Math.round(sec / 60);
  if (min < 90) return `${min} minute${min === 1 ? '' : 's'}`;
  const hr = Math.round(min / 60);
  if (hr < 36) return `${hr} hour${hr === 1 ? '' : 's'}`;
  const days = Math.round(hr / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
}

export function useTranscript(
  recordingId: string | null | undefined,
  token: string | null | undefined,
): UseTranscriptResult {
  const [status, setStatus] = useState<TranscriptStatus>('idle');
  const [segments, setSegments] = useState<TranscriptSegment[] | null>(null);
  const [summaryMarkdown, setSummaryMarkdown] = useState<string | null>(null);
  const [summaryStatus, setSummaryStatus] = useState<SummaryStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [waitedFrom, setWaitedFrom] = useState<string | null>(null);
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
    // Another recording's summary state must not survive the switch — a
    // stale 'failed' here would put a red panel on a recording whose
    // summary is fine.
    setSummaryStatus(null);
    setWaitedFrom(null);
  }, [recordingId]);

  useEffect(() => {
    if (!recordingId || !token) {
      setStatus('idle');
      setSegments(null);
      setSummaryMarkdown(null);
      setSummaryStatus(null);
      setErrorMessage(null);
      setWaitedFrom(null);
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
          setSummaryStatus(null);
          setErrorMessage(null);
          setStalled(false);
          setWaitedFrom(null);
          return;
        }
        if (t.kind === 'inflight') {
          setStatus(t.status);
          setErrorMessage(t.error);
          setStalled(t.stalled);
          setWaitedFrom(t.waitedFrom);
          // Neither route sends the header before the transcript is ready,
          // and the summary cannot be further along than the transcript.
          setSummaryStatus(null);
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
        // Ready. The transcript stands on its own from here: whatever the
        // summary turns out to be, `status` stays 'ready' and
        // `errorMessage` stays null, so the transcript panel renders
        // normally. A failed summary is reported on its own fields.
        setStatus('ready');
        setSegments(withSpeakerId(t.doc.segments));
        setErrorMessage(null);
        setStalled(false);
        setWaitedFrom(null);
        setSummaryStatus(t.summaryStatus);
        const summary = await fetchSummary(recordingId, token);
        if (cancelled) return;
        setSummaryMarkdown(summary.markdown);
        if (summary.summaryStatus) setSummaryStatus(summary.summaryStatus);
      } catch (err) {
        if (cancelled) return;
        setStatus('failed');
        setErrorMessage(err instanceof Error ? err.message : String(err));
        setStalled(false);
        setWaitedFrom(null);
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

  const summaryFailed = summaryStatus === 'failed';
  return {
    status,
    segments,
    summaryMarkdown,
    summaryStatus,
    summaryFailed,
    summaryError: summaryFailed ? parseSummaryFailure(summaryMarkdown) : null,
    errorMessage,
    refresh,
    stoppedPolling,
    stalled,
    waitedFrom,
  };
}
