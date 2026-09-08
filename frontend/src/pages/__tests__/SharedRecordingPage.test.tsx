// The share path's own matcher, and the page it opens.
//
// `shareTokenFromPath` is tested hardest because it is the piece that has to
// be right before the router exists — App calls it against
// `window.location.pathname` above the auth gate, so a false positive would
// swallow a real route and a false negative reinstates the bug this page was
// written to fix (the API handing out a URL its own app 404s).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within, act } from '@testing-library/react';
import { SharedRecordingPage, shareTokenFromPath } from '../SharedRecordingPage';
import { PROCESSING_POLL_MS } from '../../hooks/useComposedUrlRefresh';

describe('shareTokenFromPath', () => {
  it('matches the URL the mint endpoint actually returns', () => {
    // platform-api: `shareUrl: /recordings/share/${shareToken}`.
    expect(shareTokenFromPath('/recordings/share/abc123_-XY')).toBe('abc123_-XY');
  });

  it('leaves every neighbouring route alone', () => {
    // `/recordings/:recordingId` used to swallow the share URL. These are the
    // routes that must keep working.
    expect(shareTokenFromPath('/recordings')).toBeNull();
    expect(shareTokenFromPath('/recordings/rec-42')).toBeNull();
    expect(shareTokenFromPath('/social/recordings')).toBeNull();
    expect(shareTokenFromPath('/social/recordings/rec-42')).toBeNull();
    expect(shareTokenFromPath('/documents')).toBeNull();
  });

  it('is not a share link without a token', () => {
    expect(shareTokenFromPath('/recordings/share/')).toBeNull();
    expect(shareTokenFromPath('/recordings/share')).toBeNull();
  });

  it('stops at the first segment and decodes it', () => {
    expect(shareTokenFromPath('/recordings/share/tok/extra')).toBe('tok');
    expect(shareTokenFromPath('/recordings/share/a%2Fb')).toBe('a/b');
  });
});

describe('SharedRecordingPage', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends no Authorization header — the endpoint is public on purpose', async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ mediaState: 'ready', playlistUrl: 'https://x/y.mp4' }),
    });
    render(<SharedRecordingPage shareToken="tok" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/api/recordings/share/tok/playback');
    expect(init).toBeUndefined();
  });

  it('says the link does not work, without claiming to know why', async () => {
    // The server returns 404 for "never existed" AND "expired" and does not
    // distinguish them, so neither may the copy.
    fetchMock.mockResolvedValue({ ok: false, status: 404 });
    render(<SharedRecordingPage shareToken="tok" />);
    const gone = await screen.findByTestId('shared-recording-gone');
    expect(gone.textContent).toMatch(/no longer works/i);
    expect(gone.textContent).not.toMatch(/expired on|was deleted/i);
  });

  it('separates an unreachable service from a refused link', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    render(<SharedRecordingPage shareToken="tok" />);
    expect(await screen.findByTestId('shared-recording-error')).toBeTruthy();
    expect(screen.queryByTestId('shared-recording-gone')).toBeNull();
  });

  it('shows the compose notice rather than a player while it is still composing', async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ mediaState: 'processing', composeStatus: 'composing', playlistUrl: null }),
    });
    render(<SharedRecordingPage shareToken="tok" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(document.querySelector('video')).toBeNull();
  });

  it('actually re-requests when the viewer presses Try again', async () => {
    // The retry used to only set `phase: 'loading'`, and the fetch lives in
    // an effect keyed on the token — which had not changed. So the spinner
    // came back and nothing was ever requested again: a recipient with no
    // account, no recordings list and no other route in sat on "Opening the
    // recording…" until they thought to reload the page by hand.
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    fetchMock.mockResolvedValueOnce({
      ok: true, status: 200,
      json: async () => ({ mediaState: 'ready', playlistUrl: 'https://x/y.mp4' }),
    });

    render(<SharedRecordingPage shareToken="tok" />);
    const banner = await screen.findByTestId('shared-recording-error');
    fireEvent.click(within(banner).getByRole('button', { name: /try again/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('shared-recording-error')).toBeNull());
    // And it recovered rather than parking on the spinner.
    expect(screen.queryByTestId('shared-recording-loading')).toBeNull();
  });

  it('keeps checking while compose is still running, and says so', async () => {
    // A link minted the moment a call ends arrives before compose finishes.
    // "Check back in a minute" is not an instruction this audience can act
    // on, so the page re-asks on its own and tells them it is doing it.
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValue({
        ok: true, status: 200,
        json: async () => ({ mediaState: 'processing', composeStatus: 'running', playlistUrl: null }),
      });
      render(<SharedRecordingPage shareToken="tok" />);
      // Flush the in-flight fetch and the render it causes. `waitFor` cannot
      // do this under fake timers — its own retry schedule is faked too, and
      // the poll timer's state update needs `act` to be applied at all.
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('shared-recording-polling')).toBeTruthy();

      await act(async () => { await vi.advanceTimersByTimeAsync(PROCESSING_POLL_MS + 100); });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops polling once a recording is playable', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValue({
        ok: true, status: 200,
        json: async () => ({ mediaState: 'ready', playlistUrl: 'https://x/y.mp4' }),
      });
      render(<SharedRecordingPage shareToken="tok" />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // Playable: the panel is gone, and so is the schedule behind it.
      expect(screen.queryByTestId('shared-recording-polling')).toBeNull();

      await act(async () => { await vi.advanceTimersByTimeAsync(PROCESSING_POLL_MS * 3); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells the viewer when the link stops working', async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({
        mediaState: 'ready', playlistUrl: 'https://x/y.mp4',
        expiresAt: '2026-12-25T00:00:00.000Z',
      }),
    });
    render(<SharedRecordingPage shareToken="tok" />);
    expect(await screen.findByTestId('shared-recording-expiry')).toBeTruthy();
  });
});
