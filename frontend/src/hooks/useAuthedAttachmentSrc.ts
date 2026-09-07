// frontend/src/hooks/useAuthedAttachmentSrc.ts
//
// Turning an authenticated media URL into something a browser can actually
// show — or save.
//
// Two services in this stack serve bytes behind a bearer token:
//
//   * the gateway's `/api/uploads/<id>` — the uploader or a member of the
//     upload's channel, nobody else (403);
//   * platform-api's `/api/images/<id>` — every route under `app.use(requireAuth)`
//     (401). It only LOOKS fine locally because dev runs with SKIP_AUTH=true.
//
// A browser sends no credential of any kind for `<img src>`, `<video src>`,
// `<a href>`, `<a download>`, CSS `url()` or `window.open`. So every one of
// those pointed at either route is a broken image or a failed download, while
// the upload itself worked perfectly. ui-components documents this on
// `ChatAttachment.url` ("an <img src> pointed straight at this will 401 — a
// resolved object URL should be handed in as `src` by the integration layer").
//
// This module is that integration layer. It fetches the bytes with the
// viewer's own bearer and hands back an object URL.
//
// ## Why a cache and a re-render rather than a promise
//
// Every consumer seam here is SYNCHRONOUS — `ChatPanel.attachmentSrc`, the
// pipeline editor's `getImageUrl` service — because they are called during
// render, once per image, on every render. Returning a fresh promise (or a
// fresh object URL) there would refetch the same image on every keystroke in
// the composer. Instead: answer from the cache when it is warm, start one
// fetch when it is not, and force a single re-render when the bytes land.
//
// ## Why one token covers both services
//
// `GatewayBridgeContext` passes the Cognito idToken straight through as the
// gateway's `authToken`, so the credential platform-api wants and the one the
// gateway wants are the same string. `GatewayBridgeProvider` wraps the whole
// route table in App.tsx, so reading it from the gateway context alone is
// enough on every page — including the pipeline editor, which talks only to
// platform-api.

import { useCallback, useEffect, useReducer, useRef } from 'react';
import { useGatewayOptional } from '@connorhoehn/realtime-modules/client';
import { PLATFORM_API_URL } from '../utils/platformApi';

/**
 * A 1x1 transparent GIF.
 *
 * `getImageUrl`-shaped seams are typed `(id) => string` and feed an `<img
 * src>` directly, so there is no "nothing yet" value to return: `''` makes
 * the browser re-request the PAGE as an image, and `undefined` stringifies.
 * This renders nothing and costs one data URI.
 */
export const TRANSPARENT_PIXEL =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * Does this URL need a credential the browser will not send on its own?
 *
 * Deliberately a whitelist of the two authenticated byte routes rather than
 * "anything same-origin": LVS recording playlists and thumbnails
 * (VITE_VIDEO_ENDPOINT) are served without auth and must keep going straight
 * into a `<video src>`, where range requests and HLS matter and an object URL
 * would break seeking.
 */
export function needsAuth(url: string): boolean {
  if (!url) return false;
  // Gateway file transfer — relative in every deployment (same origin as the
  // socket's HTTP surface).
  if (url.startsWith('/api/uploads/')) return true;
  // platform-api images. `PLATFORM_API_URL` is '' when the dev proxy serves
  // platform-api on the same origin, so match the bare path too.
  if (url.startsWith('/api/images/')) return true;
  if (PLATFORM_API_URL && url.startsWith(`${PLATFORM_API_URL}/api/images/`)) return true;
  return false;
}

export interface AttachmentLike {
  url?: string;
  preview?: string;
}

/**
 * The primitive the rest of this file is built from: a synchronous resolver
 * over a fetch-with-bearer cache.
 */
interface AuthedUrlCache {
  /**
   * `undefined` — not fetched yet (a fetch has been started);
   * `null`      — fetched and failed, and will not be retried;
   * `string`    — an object URL for the bytes.
   */
  resolve(url: string): string | null | undefined;
  /** Fetch with the bearer and hand the bytes to the browser as a download. */
  download(url: string, filename?: string): Promise<void>;
}

function useAuthedUrlCache(): AuthedUrlCache {
  // The gateway's token IS the Cognito idToken (GatewayBridgeContext), which
  // is also what platform-api's requireAuth verifies.
  const authToken = useGatewayOptional()?.authToken;

  const cache = useRef(new Map<string, string>());
  const inFlight = useRef(new Set<string>());
  const failed = useRef(new Set<string>());
  const [, bump] = useReducer((n: number) => n + 1, 0);

  // Object URLs are process-global until revoked; a long thread would leak one
  // per image on every navigation away.
  useEffect(() => {
    const urls = cache.current;
    return () => {
      for (const objectUrl of urls.values()) URL.revokeObjectURL(objectUrl);
      urls.clear();
    };
  }, []);

  const authHeaders = useCallback(
    (): Record<string, string> => (authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    [authToken],
  );

  const resolve = useCallback(
    (url: string): string | null | undefined => {
      const hit = cache.current.get(url);
      if (hit) return hit;
      // A URL that already failed is not retried on every render — that turned
      // one 403 into a request per keystroke. `null`, not undefined: callers
      // use the difference to stop saying "Loading image…" about a picture
      // that is never going to arrive.
      if (failed.current.has(url)) return null;

      if (!inFlight.current.has(url)) {
        inFlight.current.add(url);
        void (async () => {
          try {
            const res = await fetch(url, { headers: authHeaders() });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            cache.current.set(url, URL.createObjectURL(await res.blob()));
          } catch {
            failed.current.add(url);
          } finally {
            inFlight.current.delete(url);
            bump();
          }
        })();
      }
      return undefined;
    },
    [authHeaders],
  );

  /**
   * An anchor cannot carry a bearer.
   *
   * `<a href="/api/uploads/x" download>` is a plain navigation: no
   * Authorization header, so the gateway answers 403 and the browser saves
   * the JSON error under the file's name. The only way to save an
   * authenticated byte stream is to fetch it yourself and hand the browser a
   * blob URL, which is what this does. The anchor is synthetic and never
   * enters the DOM for longer than the click.
   */
  const download = useCallback(
    async (url: string, filename?: string): Promise<void> => {
      let href = url;
      let revoke = false;
      if (needsAuth(url)) {
        const cached = cache.current.get(url);
        if (cached) {
          href = cached;
        } else {
          const res = await fetch(url, { headers: authHeaders() });
          if (!res.ok) throw new Error(`Could not download this file (HTTP ${res.status})`);
          href = URL.createObjectURL(await res.blob());
          revoke = true;
        }
      }
      const a = document.createElement('a');
      a.href = href;
      // A cross-origin href silently ignores `download`; same-origin blob URLs
      // honour it, which is the case every authenticated route lands in.
      if (filename) a.download = filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoking synchronously races the browser's own read of the blob in
      // Safari; one turn of the event loop is enough and the page is not
      // holding the URL for anything else.
      if (revoke) setTimeout(() => URL.revokeObjectURL(href), 0);
    },
    [authHeaders],
  );

  return { resolve, download };
}

/**
 * `ChatPanel.attachmentSrc` / `ChannelFilesPanel.thumbnailSrc`.
 *
 * Falls back to the sender's inline placeholder while the real bytes are in
 * flight, and to `preview ?? null` once they are known not to be coming.
 */
export function useAuthedAttachmentSrc(): (a: AttachmentLike) => string | null | undefined {
  const { resolve } = useAuthedUrlCache();

  return useCallback(
    (a: AttachmentLike): string | null | undefined => {
      const url = a.url;
      if (!url) return a.preview;
      if (!needsAuth(url)) return url;

      const resolved = resolve(url);
      if (typeof resolved === 'string') return resolved;
      if (resolved === null) return a.preview ?? null;
      // The sender's inline placeholder while the real bytes are in flight.
      return a.preview;
    },
    [resolve],
  );
}

/**
 * The generic form: any authenticated media URL to something renderable.
 *
 * Returns the URL unchanged when it needs no credential, so a caller can pass
 * every URL it has through this without classifying them first.
 */
export function useAuthedMediaSrc(): (url: string | null | undefined) => string | null | undefined {
  const { resolve } = useAuthedUrlCache();

  return useCallback(
    (url: string | null | undefined): string | null | undefined => {
      if (!url) return undefined;
      if (!needsAuth(url)) return url;
      return resolve(url);
    },
    [resolve],
  );
}

/**
 * The pipeline editor's `getImageUrl` service, authenticated.
 *
 * Same resolver, `(imageId) => string` shape, because that is what
 * `PipelineEditorServicesProvider` and ~15 uic node components consume. Handing
 * this in fixes every one of them at once without touching the library — the
 * host has always owned where images live, this just makes it own the
 * credential too.
 */
export function useAuthedImageUrl(): (imageId: string) => string {
  const src = useAuthedMediaSrc();

  return useCallback(
    (imageId: string): string => {
      if (!imageId) return TRANSPARENT_PIXEL;
      const resolved = src(`${PLATFORM_API_URL}/api/images/${encodeURIComponent(imageId)}`);
      // Both "in flight" and "will never load" render as nothing: the node
      // already labels itself with the imageId, so a broken-image glyph adds
      // only noise.
      return typeof resolved === 'string' ? resolved : TRANSPARENT_PIXEL;
    },
    [src],
  );
}

/**
 * Save an authenticated file to disk.
 *
 * Hand this to any affordance that reads as a download — `AttachmentBubble`'s
 * `onOpen` on a non-image attachment is labelled "Download <name>" and is
 * inert without it.
 */
export function useAuthedDownload(): (url: string, filename?: string) => Promise<void> {
  const { download } = useAuthedUrlCache();
  return download;
}

export default useAuthedAttachmentSrc;
