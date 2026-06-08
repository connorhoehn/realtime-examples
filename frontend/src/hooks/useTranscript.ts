// useTranscript — fetches transcript JSON + summary markdown for a
// recording, polling while the worker is still processing.
//
// API contract:
//   GET /api/recordings/:id/transcript
//     200 application/json — TranscriptDoc (when ready)
//     202 application/json — { status, error, generatedAt } (in flight)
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
}

const PLATFORM_API_URL =
  (import.meta as any).env?.VITE_PLATFORM_API_URL ?? '/api';

const POLL_MS = 5_000;

async function fetchTranscript(
  recordingId: string,
  token: string,
): Promise<
  | { kind: 'ready'; doc: TranscriptDoc }
  | { kind: 'inflight'; status: TranscriptStatus; error: string | null }
  | { kind: 'idle' }
> {
  const r = await fetch(
    `${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(recordingId)}/transcript`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (r.status === 404) return { kind: 'idle' };
  if (r.status === 202) {
    const body = await r.json().catch(() => ({}));
    return {
      kind: 'inflight',
      status: (body.status ?? 'processing') as TranscriptStatus,
      error: body.error ?? null,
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

  const refresh = useCallback(() => setPulse((n) => n + 1), []);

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
          return;
        }
        if (t.kind === 'inflight') {
          setStatus(t.status);
          setErrorMessage(t.error);
          // Schedule the next poll. While in flight we don't have a
          // transcript yet, but the summary call would 404/202 too so
          // we skip it.
          if (pollHandleRef.current != null) {
            clearTimeout(pollHandleRef.current);
          }
          pollHandleRef.current = window.setTimeout(refresh, POLL_MS);
          return;
        }
        // Ready — load both transcript + summary in parallel.
        setStatus('ready');
        setSegments(t.doc.segments);
        setErrorMessage(null);
        const md = await fetchSummary(recordingId, token);
        if (cancelled) return;
        setSummaryMarkdown(md);
      } catch (err) {
        if (cancelled) return;
        setStatus('failed');
        setErrorMessage(err instanceof Error ? err.message : String(err));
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

  return { status, segments, summaryMarkdown, errorMessage, refresh };
}
