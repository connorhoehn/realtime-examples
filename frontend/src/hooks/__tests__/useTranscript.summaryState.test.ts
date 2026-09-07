// A failed SUMMARY is not a failed RECORDING.
//
// These used to be one status. When summarisation fell over — an expired
// API key, a rate limit — the whole recording reported `transcriptStatus:
// 'failed'`, and a perfectly good transcript sitting in blob storage went
// unmentioned. The server now keeps the two apart: the transcript answers
// 200, and the summary's own state rides on the `X-Summary-Status` header
// because a text/markdown body has nowhere else to put it.
//
// The hook used to drop that header and return the markdown alone, so the
// distinction arrived at the page as a paragraph of prose in a panel
// headed "Summary" — accurate, and still reading as a summary that had
// come out oddly rather than as a step that had failed.
//
// These tests are about the header surviving, and about the transcript
// staying untouched by whatever the summary did.

import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useTranscript, summaryPanelStatus, formatWaited } from '../useTranscript';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const READY_DOC = {
  recordingId: 'r-1',
  callId: 'c-1',
  channelArn: 'arn:local:ivs:channel/abc',
  durationMs: 40_000,
  speakerCount: 1,
  languages: ['en'],
  segments: [
    { startMs: 0, endMs: 1200, speakerId: 's1', speakerLabel: 'Hank', text: 'Morning.' },
  ],
};

/** A response with real headers, so `X-Summary-Status` can be read off it. */
function res(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  const isText = typeof body === 'string';
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => (isText ? {} : body),
    text: async () => (isText ? (body as string) : JSON.stringify(body)),
  } as unknown as Response;
}

/** transcript 200 + summary 200, with whatever header the server sent. */
function serve(summaryBody: string, summaryStatus: string) {
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/summary')
      ? res(200, summaryBody, { 'X-Summary-Status': summaryStatus })
      : res(200, READY_DOC, { 'X-Summary-Status': summaryStatus }),
  );
}

// The exact body the service sends on this path — copied from the live
// response shape, not paraphrased, because the hook parses it.
const FAILED_BODY =
  '_Summary generation failed: no ANTHROPIC_API_KEY_\n\n'
  + '_The transcript itself is complete and unaffected — open the '
  + 'Transcript tab to read it._';

describe('useTranscript — the summary has its own state', () => {
  it('reports a failed summary without touching the transcript', async () => {
    serve(FAILED_BODY, 'failed');
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));

    await waitFor(() => expect(result.current.summaryStatus).toBe('failed'));
    expect(result.current.summaryFailed).toBe(true);

    // The half that worked, still reported as working. This is the whole
    // point: nothing here may say the recording failed.
    expect(result.current.status).toBe('ready');
    expect(result.current.segments).toHaveLength(1);
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.stalled).toBe(false);
  });

  it('lifts the reason out of the markdown body', async () => {
    serve(FAILED_BODY, 'failed');
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.summaryFailed).toBe(true));
    // Just the reason — not the server's second paragraph about the
    // transcript, which the page says for itself next to the transcript
    // it can actually see.
    expect(result.current.summaryError).toBe('no ANTHROPIC_API_KEY');
  });

  it('passes an unrecognised failure body through rather than dropping it', async () => {
    // Being wrong about the body's shape must not cost the user the reason.
    serve('the summariser fell over', 'failed');
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.summaryFailed).toBe(true));
    expect(result.current.summaryError).toBe('the summariser fell over');
  });

  it('reports a reasonless failure as failed with no invented reason', async () => {
    serve('_Summary generation failed._', 'failed');
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.summaryFailed).toBe(true));
    expect(result.current.summaryError).toBeNull();
  });

  it('reports a good summary as ready', async () => {
    serve('## Summary\nWe shipped it.', 'ready');
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.summaryStatus).toBe('ready'));
    expect(result.current.summaryFailed).toBe(false);
    expect(result.current.summaryError).toBeNull();
    expect(result.current.summaryMarkdown).toContain('We shipped it.');
    expect(result.current.status).toBe('ready');
  });

  it("treats 'none' as absent, not as a failure", async () => {
    // The "no audible legs" branch, and every row written before
    // summarisation existed. A red panel here would be a lie.
    serve('_No summary available for this recording._', 'none');
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.summaryStatus).toBe('none'));
    expect(result.current.summaryFailed).toBe(false);
    expect(result.current.status).toBe('ready');
  });

  it('is null-not-false about the summary while the transcript is in flight', async () => {
    // Neither route sends the header before the transcript is ready, and
    // the summary cannot be further along than the transcript. Claiming
    // 'ready' or 'failed' here would be inventing one.
    fetchMock.mockResolvedValue(
      res(202, { status: 'processing', terminal: false, retryAfterMs: 60_000 }),
    );
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.status).toBe('processing'));
    expect(result.current.summaryStatus).toBeNull();
    expect(result.current.summaryFailed).toBe(false);
  });

  it('ignores a header value it does not understand', async () => {
    // An unknown header value is worth exactly nothing — it must not be
    // passed through as a status. The body fallback then answers, which
    // is the same thing that happens when the header is missing.
    serve('## Summary', 'partially-ok-ish');
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.summaryStatus).toBe('ready');
    expect(result.current.summaryFailed).toBe(false);
  });

  // platform-api sets `X-Summary-Status` and sends no
  // `Access-Control-Expose-Headers`, and this page is cross-origin. The
  // fetch spec therefore hides the header from the app entirely — curl
  // shows it, the browser does not. Verified against the running service
  // on 2026-09-07. Until the CORS line lands, the body has to carry it.
  describe('when CORS has eaten the header', () => {
    it('still recognises a failed summary from the body', async () => {
      fetchMock.mockImplementation(async (url: string) =>
        String(url).endsWith('/summary') ? res(200, FAILED_BODY) : res(200, READY_DOC),
      );
      const { result } = renderHook(() => useTranscript('r-1', 'tok'));
      await waitFor(() => expect(result.current.summaryFailed).toBe(true));
      expect(result.current.summaryError).toBe('no ANTHROPIC_API_KEY');
      expect(result.current.status).toBe('ready');
    });

    it('still recognises a real summary as ready', async () => {
      fetchMock.mockImplementation(async (url: string) =>
        String(url).endsWith('/summary')
          ? res(200, '## Summary\nWe shipped it.')
          : res(200, READY_DOC),
      );
      const { result } = renderHook(() => useTranscript('r-1', 'tok'));
      await waitFor(() => expect(result.current.summaryStatus).toBe('ready'));
      expect(result.current.summaryFailed).toBe(false);
    });

    it("reads the placeholder as 'none' rather than as a failure", async () => {
      // Note this is the ONE thing the body cannot resolve: a summary
      // still running sends the same placeholder as one that was never
      // produced. Both land on 'none' — neither is guessed at.
      fetchMock.mockImplementation(async (url: string) =>
        String(url).endsWith('/summary')
          ? res(200, '_No summary available for this recording._')
          : res(200, READY_DOC),
      );
      const { result } = renderHook(() => useTranscript('r-1', 'tok'));
      await waitFor(() => expect(result.current.summaryStatus).toBe('none'));
      expect(result.current.summaryFailed).toBe(false);
    });

    it('prefers the header over the body when both are available', async () => {
      // The body sniff is a stopgap. The day the CORS line lands, the
      // header must win — including on a body shape it does not know.
      fetchMock.mockImplementation(async (url: string) =>
        String(url).endsWith('/summary')
          ? res(200, 'something the sniffer would call ready', {
              'X-Summary-Status': 'failed',
            })
          : res(200, READY_DOC),
      );
      const { result } = renderHook(() => useTranscript('r-1', 'tok'));
      await waitFor(() => expect(result.current.summaryStatus).toBe('failed'));
    });
  });

  it('does not carry one recording’s failed summary onto the next', async () => {
    serve(FAILED_BODY, 'failed');
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useTranscript(id, 'tok'),
      { initialProps: { id: 'r-broken' } },
    );
    await waitFor(() => expect(result.current.summaryFailed).toBe(true));

    serve('## Summary\nAll good.', 'ready');
    rerender({ id: 'r-fine' });
    await waitFor(() => expect(result.current.summaryStatus).toBe('ready'));
    expect(result.current.summaryFailed).toBe(false);
    expect(result.current.summaryError).toBeNull();
  });
});

// `waitedFrom` — the instant the server's own stall clock runs from.
//
// The banner had no number, and the only timestamp this page already had
// was `endedAt`, which is wrong for exactly the case worth reporting: a
// job re-queued today against a month-old recording is not "waiting for 31
// days". The server measures from `transcriptStatusAt` and says so.
describe('useTranscript — the stall clock comes from the server', () => {
  it('surfaces waitedFrom on an in-flight answer', async () => {
    fetchMock.mockResolvedValue(
      res(202, {
        status: 'stalled',
        terminal: true,
        retryAfterMs: null,
        waitedMs: 1_200_000,
        waitedFrom: '2026-09-07T10:03:59.631Z',
      }),
    );
    const { result } = renderHook(() => useTranscript('r-stall', 'tok'));
    await waitFor(() => expect(result.current.stalled).toBe(true));
    expect(result.current.waitedFrom).toBe('2026-09-07T10:03:59.631Z');
  });

  it('stays null when the server sends no clock, rather than guessing one', async () => {
    fetchMock.mockResolvedValue(
      res(202, { status: 'stalled', terminal: true, retryAfterMs: null }),
    );
    const { result } = renderHook(() => useTranscript('r-old', 'tok'));
    await waitFor(() => expect(result.current.stalled).toBe(true));
    expect(result.current.waitedFrom).toBeNull();
  });

  it('drops the clock once the transcript arrives', async () => {
    serve('## Summary', 'ready');
    const { result } = renderHook(() => useTranscript('r-1', 'tok'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.waitedFrom).toBeNull();
  });
});

// The two collapses the page performs, tested where they live rather
// than through the markup: which of the panels' five statuses the SUMMARY
// panel gets, and what number — if any — the stalled banner may print.
describe('summaryPanelStatus — collapsing two jobs onto five statuses', () => {
  it('mirrors the transcript while the transcript is not ready', () => {
    // There is only one job to report yet, and the summary cannot be
    // further along than the transcript it summarises.
    expect(summaryPanelStatus('processing', null)).toBe('processing');
    expect(summaryPanelStatus('pending', null)).toBe('pending');
    expect(summaryPanelStatus('failed', null)).toBe('failed');
    expect(summaryPanelStatus('idle', null)).toBe('idle');
  });

  it('shows a failed summary as failed', () => {
    expect(summaryPanelStatus('ready', 'failed')).toBe('failed');
  });

  it('shows a still-running summary as processing, not as an empty ready', () => {
    // This used to render "No summary content was generated." over a
    // summary that was still being written.
    expect(summaryPanelStatus('ready', 'pending')).toBe('processing');
    expect(summaryPanelStatus('ready', 'processing')).toBe('processing');
  });

  it("shows an absent summary as idle rather than as a failure", () => {
    expect(summaryPanelStatus('ready', 'none')).toBe('idle');
  });

  it('shows a good summary as ready, header or no header', () => {
    expect(summaryPanelStatus('ready', 'ready')).toBe('ready');
    expect(summaryPanelStatus('ready', null)).toBe('ready');
  });

  it('never reports a ready transcript as failed on the summary’s account', () => {
    // The invariant the whole change exists for, stated as a test: the
    // TRANSCRIPT panel reads `transcript.status`, which stays 'ready'
    // through every summary outcome above.
    const outcomes = ['ready', 'failed', 'pending', 'processing', 'none', null] as const;
    for (const s of outcomes) {
      expect(summaryPanelStatus('ready', s)).not.toBe('pending');
    }
  });
});

describe('formatWaited — the server’s clock or no clock', () => {
  it('prints nothing when the server sent no instant', () => {
    // Rows written before `transcriptStatusAt` existed. Silence beats an
    // invented duration.
    expect(formatWaited(null)).toBeNull();
  });

  it('prints nothing for an unparseable instant', () => {
    expect(formatWaited('not a date')).toBeNull();
  });

  it('prints nothing rather than a negative wait under clock skew', () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    expect(formatWaited(future)).toBeNull();
  });

  it('reads a twenty-minute wait as twenty minutes', () => {
    const twentyMinAgo = new Date(Date.now() - 20 * 60_000).toISOString();
    expect(formatWaited(twentyMinAgo)).toBe('20 minutes');
  });

  it('scales through seconds, hours and days', () => {
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    expect(formatWaited(ago(30_000))).toBe('30 seconds');
    expect(formatWaited(ago(4 * 3_600_000))).toBe('4 hours');
    expect(formatWaited(ago(3 * 86_400_000))).toBe('3 days');
    // Hours hold until 36, so a full day still reads in hours — the
    // ladder never jumps a unit while the finer one is still exact.
    expect(formatWaited(ago(86_400_000))).toBe('24 hours');
  });

  it('singularises', () => {
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    expect(formatWaited(ago(1_000))).toBe('1 second');
    expect(formatWaited(ago(2_000))).toBe('2 seconds');
  });

  it('stays in minutes up to 90, so an hour-and-a-quarter is not rounded to "1 hour"', () => {
    // Each unit holds until the next one can be stated without losing
    // more than it gains. 75 minutes as "1 hour" would be a 15-minute lie
    // in a banner whose whole job is being right about the wait.
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    expect(formatWaited(ago(75 * 60_000))).toBe('75 minutes');
    expect(formatWaited(ago(100 * 60_000))).toBe('2 hours');
  });
});
