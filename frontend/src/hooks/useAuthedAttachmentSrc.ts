// frontend/src/hooks/useAuthedAttachmentSrc.ts
//
// Turning a gateway attachment URL into something an <img> can actually show.
//
// The gateway serves `/api/uploads/<id>` only to the uploader or a member of
// the channel, and an `<img src>` sends no credential of any kind — so every
// attachment thumbnail came back 403 and rendered as a broken-image glyph.
// ui-components documents this on `ChatAttachment.url` ("an <img src> pointed
// straight at this will 401 — a resolved object URL should be handed in as
// `src` by the integration layer") and the app was handing over the raw URL,
// with a comment claiming there was nothing to resolve.
//
// So this hook is that integration layer: it fetches the bytes with the
// viewer's own bearer and hands back an object URL.
//
// ## Why a cache and a re-render rather than a promise
//
// `ChatPanel.attachmentSrc` is synchronous — it is called during render, once
// per attachment, on every render of the thread. Returning a fresh promise
// (or a fresh object URL) there would refetch the same image on every keystroke
// in the composer. Instead: answer from the cache when it is warm, start one
// fetch when it is not, and force a single re-render when the bytes land. The
// placeholder the sender captured before uploading covers the gap.

import { useCallback, useEffect, useReducer, useRef } from 'react';
import { useGatewayOptional } from '@connorhoehn/realtime-modules/client';

/** Only the gateway's own upload route needs a credential. */
function needsAuth(url: string): boolean {
  return url.startsWith('/api/uploads/');
}

export interface AttachmentLike {
  url?: string;
  preview?: string;
}

export function useAuthedAttachmentSrc(): (a: AttachmentLike) => string | null | undefined {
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

  return useCallback(
    (a: AttachmentLike): string | null | undefined => {
      const url = a.url;
      if (!url) return a.preview;
      if (!needsAuth(url)) return url;

      const hit = cache.current.get(url);
      if (hit) return hit;
      // A URL that already failed is not retried on every render — that turned
      // one 403 into a request per keystroke. `null`, not undefined: the
      // bubble uses the difference to stop saying "Loading image…" about a
      // picture that is never going to arrive.
      if (failed.current.has(url)) return a.preview ?? null;

      if (!inFlight.current.has(url)) {
        inFlight.current.add(url);
        void (async () => {
          try {
            const res = await fetch(url, {
              headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
            });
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
      // The sender's inline placeholder while the real bytes are in flight.
      return a.preview;
    },
    [authToken],
  );
}

export default useAuthedAttachmentSrc;
