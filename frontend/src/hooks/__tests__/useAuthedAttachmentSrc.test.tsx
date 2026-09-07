// frontend/src/hooks/__tests__/useAuthedAttachmentSrc.test.tsx
//
// The bug this guards: the gateway serves `/api/uploads/<id>` and platform-api
// serves `/api/images/<id>` only to a caller carrying a bearer, and a browser
// sends none for `<img src>` or `<a download>`. Every regression here looks
// the same on screen — a broken-image glyph, or a saved file containing a JSON
// 403 — with the upload itself perfectly intact, so it is worth pinning:
//
//   * an authenticated URL is fetched WITH the bearer and swapped for an
//     object URL;
//   * a URL that is not authenticated is passed through untouched (an LVS
//     recording playlist must keep its range requests);
//   * one failure is not retried on every render;
//   * `download()` fetches rather than navigating.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import {
  needsAuth,
  useAuthedAttachmentSrc,
  useAuthedDownload,
  useAuthedImageUrl,
  TRANSPARENT_PIXEL,
} from '../useAuthedAttachmentSrc';
import { GatewayContext } from '@connorhoehn/realtime-modules/client';
import { PLATFORM_API_URL } from '../../utils/platformApi';

const TOKEN = 'test-id-token';

// The credential comes off the gateway context, which GatewayBridgeContext
// populates with the Cognito idToken — the same token platform-api verifies.
function wrapper({ children }: { children: React.ReactNode }) {
  return React.createElement(
    GatewayContext.Provider,
    { value: { authToken: TOKEN } as never },
    children,
  );
}

let fetchMock: ReturnType<typeof vi.fn>;
let created: string[];

beforeEach(() => {
  created = [];
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(['x']) }));
  vi.stubGlobal('fetch', fetchMock);
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const u = `blob:mock/${++n}`;
    created.push(u);
    return u;
  }) as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('needsAuth', () => {
  it('claims the two bearer-protected byte routes', () => {
    expect(needsAuth('/api/uploads/u_123')).toBe(true);
    expect(needsAuth('/api/images/img_123')).toBe(true);
  });

  it('leaves unauthenticated media alone', () => {
    // LVS recordings + thumbnails: no bearer, and an object URL would break
    // HLS range requests.
    expect(needsAuth('http://lvs.local/api/channels/arn/recordings/r1/thumbnail.jpg')).toBe(false);
    expect(needsAuth('https://cdn.example.com/logo.png')).toBe(false);
    expect(needsAuth('data:image/gif;base64,AAAA')).toBe(false);
    expect(needsAuth('')).toBe(false);
  });
});

describe('useAuthedAttachmentSrc', () => {
  it('fetches with the bearer and returns an object URL', async () => {
    const { result } = renderHook(() => useAuthedAttachmentSrc(), { wrapper });

    // First render: nothing cached, so the sender's inline placeholder shows.
    let src: string | null | undefined;
    act(() => {
      src = result.current({ url: '/api/uploads/u_1', preview: 'data:image/gif;base64,AA' });
    });
    expect(src).toBe('data:image/gif;base64,AA');

    await waitFor(() => expect(created.length).toBe(1));
    expect(fetchMock).toHaveBeenCalledWith('/api/uploads/u_1', {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(result.current({ url: '/api/uploads/u_1' })).toBe(created[0]);
  });

  it('passes an unauthenticated URL straight through', () => {
    const { result } = renderHook(() => useAuthedAttachmentSrc(), { wrapper });
    expect(result.current({ url: 'https://cdn.example.com/a.png' })).toBe(
      'https://cdn.example.com/a.png',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not retry a 403 on every render', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403, blob: async () => new Blob() });
    const { result } = renderHook(() => useAuthedAttachmentSrc(), { wrapper });

    act(() => {
      result.current({ url: '/api/uploads/denied' });
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // `null`, not undefined — the bubble must stop saying "Loading image…".
    expect(result.current({ url: '/api/uploads/denied' })).toBeNull();
    expect(result.current({ url: '/api/uploads/denied' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('useAuthedImageUrl', () => {
  it('renders nothing until the bytes land, then the object URL', async () => {
    const { result } = renderHook(() => useAuthedImageUrl(), { wrapper });

    act(() => {
      expect(result.current('img_1')).toBe(TRANSPARENT_PIXEL);
    });
    await waitFor(() => expect(created.length).toBe(1));
    expect(fetchMock).toHaveBeenCalledWith(`${PLATFORM_API_URL}/api/images/img_1`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(result.current('img_1')).toBe(created[0]);
  });
});

describe('useAuthedDownload', () => {
  it('fetches the bytes rather than navigating an anchor at the raw URL', async () => {
    const clicked: HTMLAnchorElement[] = [];
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patched(this: HTMLAnchorElement) {
      clicked.push(this);
    };

    try {
      const { result } = renderHook(() => useAuthedDownload(), { wrapper });
      await act(async () => {
        await result.current('/api/uploads/u_7', 'report.pdf');
      });

      expect(fetchMock).toHaveBeenCalledWith('/api/uploads/u_7', {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(clicked).toHaveLength(1);
      // The anchor must point at the blob, never at the authenticated route —
      // the whole point is that the browser cannot fetch that one itself.
      expect(clicked[0].getAttribute('href')).toBe(created[0]);
      expect(clicked[0].getAttribute('download')).toBe('report.pdf');
    } finally {
      HTMLAnchorElement.prototype.click = realClick;
    }
  });

  it('reports the status when the download is refused', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403, blob: async () => new Blob() });
    const { result } = renderHook(() => useAuthedDownload(), { wrapper });
    await expect(result.current('/api/uploads/nope', 'x.bin')).rejects.toThrow(/403/);
  });
});
