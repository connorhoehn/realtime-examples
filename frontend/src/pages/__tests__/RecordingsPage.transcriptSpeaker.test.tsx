/**
 * `/social/recordings` crashed for any transcript that had a segment with no
 * `speakerId` — a real shape the transcription service sends (an
 * unattributed stretch, or a source that only carried the human label).
 * `TranscriptPanel` color-codes each row by hashing `speakerId`, reading its
 * `.length` unconditionally, so `undefined.length` threw and the whole page
 * went down behind `ErrorBoundary:Recordings` on the very first such row.
 *
 * `useTranscript` (`../../hooks/useTranscript.ts`) now backfills a missing
 * `speakerId` from the segment's own `speakerLabel` — real, per-segment data
 * that already arrived on the row — before handing segments to the panel.
 * This test renders the real page against a transcript response shaped
 * exactly like that: it must render the segment, not throw.
 */
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: 'tok' }),
}));

vi.mock('../../hooks/usePlaybackReactions', () => ({
  usePlaybackReactions: () => [],
}));
vi.mock('../../hooks/useComposedUrlRefresh', () => ({
  useComposedUrlRefresh: () => ({
    resolvedUrl: null,
    isRefreshing: false,
    refreshError: null,
    refresh: vi.fn(),
    mediaState: 'processing' as const,
    composeStatus: 'queued' as const,
    expiresAt: null,
    gaveUpWaiting: false,
    notePlaybackFailure: vi.fn(),
    isRetryingPlayback: false,
    playbackFailed: false,
    accessDenied: false,
  }),
}));

import { RecordingsPage } from '../RecordingsPage';

const ITEMS = [{
  recordingId: 'rec-1',
  callId: 'c1',
  startedAt: '2026-09-07T18:00:00.000Z',
  endedAt: '2026-09-07T18:30:00.000Z',
  durationMs: 1_800_000,
  channelArn: 'arn:1',
  lobbyName: 'room:lounge',
}];

/** No `speakerId` — the real shape a diarization gap sends. */
const UNATTRIBUTED_SEGMENT = {
  startMs: 0,
  endMs: 4000,
  speakerLabel: 'Connor Hoehn',
  text: 'Let us walk through the release plan.',
};

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/social/recordings" element={<RecordingsPage />} />
        <Route path="/social/recordings/:recordingId" element={<RecordingsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/recordings?')) return jsonResponse({ items: ITEMS, cursor: null });
    if (url.includes('/transcript')) {
      return jsonResponse({
        recordingId: 'rec-1',
        callId: 'c1',
        channelArn: 'arn:1',
        durationMs: 1_800_000,
        speakerCount: 1,
        languages: ['en'],
        segments: [UNATTRIBUTED_SEGMENT],
      }, 200, { 'X-Summary-Status': 'none' });
    }
    if (url.includes('/summary')) return jsonResponse({}, 404, { 'X-Summary-Status': 'none' });
    return jsonResponse({}, 404);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('RecordingsPage — a transcript segment with no speakerId', () => {
  it('renders the segment instead of crashing behind ErrorBoundary:Recordings', async () => {
    renderAt('/social/recordings?room=lounge');

    await waitFor(() =>
      expect(screen.getByText(UNATTRIBUTED_SEGMENT.text)).toBeInTheDocument(),
    );
    // The label the row DID carry still renders — the fix stands the missing
    // id in for coloring only, it does not invent a displayed name.
    expect(screen.getByText(UNATTRIBUTED_SEGMENT.speakerLabel)).toBeInTheDocument();
  });
});
