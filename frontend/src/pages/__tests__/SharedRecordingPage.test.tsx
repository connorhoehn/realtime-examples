// The share path's own matcher, and the page it opens.
//
// `shareTokenFromPath` is tested hardest because it is the piece that has to
// be right before the router exists — App calls it against
// `window.location.pathname` above the auth gate, so a false positive would
// swallow a real route and a false negative reinstates the bug this page was
// written to fix (the API handing out a URL its own app 404s).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { SharedRecordingPage, shareTokenFromPath } from '../SharedRecordingPage';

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
