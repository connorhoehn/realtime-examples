/**
 * The "watch it later" path, as someone who missed the call.
 *
 * The live half of broadcasting is well covered. This is the half after it:
 * a recording is only useful if it can be FOUND, and both of these bit the
 * one view built for finding it.
 *
 *  - The room-scoped list arrives in DDB Scan order. `listByLobbyName` is a
 *    Scan with a lobbyName filter and its own docblock says so ("callers that
 *    need recency-ordering should sort client-side"); nobody sorted. So the
 *    view whose entire purpose is "I missed the broadcast in #lounge" put the
 *    newest recording in an arbitrary position and auto-selected an arbitrary
 *    one.
 *
 *  - Clicking a row navigated to the pre-consolidation `/recordings/:id`,
 *    which App.tsx answers with a redirect that carries no query string. So
 *    the first click dropped `?room=` and the list silently became the
 *    caller's own recordings under the heading "Past Calls".
 */
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: 'tok' }),
}));

// The detail-pane hooks. Not under test here, and each one otherwise fires
// its own fetch against the mocked global.
vi.mock('../../hooks/useTranscript', async () => {
  const actual = await vi.importActual<typeof import('../../hooks/useTranscript')>(
    '../../hooks/useTranscript',
  );
  return {
    ...actual,
    useTranscript: () => ({
      status: 'idle' as const,
      segments: null,
      summaryMarkdown: null,
      summaryStatus: null,
      summaryFailed: false,
      summaryError: null,
      errorMessage: null,
      refresh: vi.fn(),
      stoppedPolling: false,
      stalled: false,
      waitedFrom: null,
    }),
  };
});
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

/** Rows as the room-scoped Scan hands them over: not in time order. */
const SCAN_ORDER = [
  { recordingId: 'rec-middle', callId: 'c2', startedAt: '2026-09-05T10:00:00.000Z', endedAt: '2026-09-05T10:05:00.000Z', durationMs: 300_000, channelArn: 'arn:2', lobbyName: 'room:lounge' },
  { recordingId: 'rec-oldest', callId: 'c3', startedAt: '2026-09-01T10:00:00.000Z', endedAt: '2026-09-01T10:05:00.000Z', durationMs: 300_000, channelArn: 'arn:3', lobbyName: 'room:lounge' },
  { recordingId: 'rec-newest', callId: 'c1', startedAt: '2026-09-07T18:00:00.000Z', endedAt: '2026-09-07T18:30:00.000Z', durationMs: 1_800_000, channelArn: 'arn:1', lobbyName: 'room:lounge' },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Shows the live URL so a navigation can be asserted on. */
function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="probe-url">{`${loc.pathname}${loc.search}`}</div>;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <LocationProbe />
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
    if (url.includes('/api/recordings?')) {
      return jsonResponse({ items: SCAN_ORDER, cursor: null });
    }
    return jsonResponse({}, 404);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('RecordingsPage — finding the one you missed', () => {
  it('puts the newest recording first, whatever order the API returned', async () => {
    renderAt('/social/recordings?room=lounge');

    await waitFor(() => expect(screen.getAllByTestId('recording-row')).toHaveLength(3));
    const ids = screen
      .getAllByTestId('recording-row')
      .map((el) => el.getAttribute('data-recording-id'));
    expect(ids).toEqual(['rec-newest', 'rec-middle', 'rec-oldest']);
  });

  it('auto-selects the newest, not whichever row the Scan happened to yield first', async () => {
    renderAt('/social/recordings?room=lounge');

    await waitFor(() => expect(screen.getAllByTestId('recording-row')).toHaveLength(3));
    const selected = screen
      .getAllByTestId('recording-row')
      .find((el) => el.getAttribute('aria-pressed') === 'true');
    expect(selected?.getAttribute('data-recording-id')).toBe('rec-newest');
  });

  it('keeps the room filter when a row is clicked', async () => {
    const { container } = renderAt('/social/recordings?room=lounge');

    await waitFor(() => expect(screen.getAllByTestId('recording-row')).toHaveLength(3));
    const row = screen
      .getAllByTestId('recording-row')
      .find((el) => el.getAttribute('data-recording-id') === 'rec-oldest')!;
    fireEvent.click(row);

    await waitFor(() =>
      expect(screen.getByTestId('probe-url').textContent).toBe(
        '/social/recordings/rec-oldest?room=lounge',
      ),
    );
    // And the heading still names the room, rather than reverting to the
    // account-wide list.
    expect(container.textContent).toContain('#lounge');
  });

  it('does not send a click through the legacy /recordings redirect', async () => {
    renderAt('/social/recordings?room=lounge');

    await waitFor(() => expect(screen.getAllByTestId('recording-row')).toHaveLength(3));
    fireEvent.click(screen.getAllByTestId('recording-row')[0]!);

    await waitFor(() =>
      expect(screen.getByTestId('probe-url').textContent).toMatch(/^\/social\/recordings\//),
    );
  });
});

describe('RecordingsPage — an empty list says which empty it is', () => {
  it('names the room rule only in the room-scoped view', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ items: [], cursor: null }));
    renderAt('/social/recordings?room=lounge');

    await waitFor(() =>
      expect(screen.getByTestId('recordings-empty-room')).toBeInTheDocument(),
    );
    expect(screen.getByTestId('recordings-empty-room').textContent).toMatch(/recording switched on/i);
  });

  it('does not blame room settings for an empty account-wide list', async () => {
    // Room settings are the wrong explanation there: DM and ad-hoc calls
    // default to recording ON, so someone whose calls were all DMs was sent
    // to check a toggle that had nothing to do with their empty list.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ items: [], cursor: null }));
    renderAt('/social/recordings');

    await waitFor(() =>
      expect(screen.getByTestId('recordings-empty-all')).toBeInTheDocument(),
    );
    const text = screen.getByTestId('recordings-empty-all').textContent ?? '';
    expect(text).toMatch(/only holds calls you were in/i);
    expect(text).toMatch(/recorded by default/i);
  });
});
