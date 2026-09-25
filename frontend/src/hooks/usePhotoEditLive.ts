// frontend/src/hooks/usePhotoEditLive.ts
//
// "Someone kept an edit of this photo" — live, from the gateway.
//
// platform-api publishes `photo:edit_kept` on `photo:<base64url fileId>` after
// a Keep or Restore lands (any replica: the signal goes through the shared
// Redis route to whichever gateway replica holds the socket). The gateway
// admits the subscribe only for readers of the photo (platform's rule,
// asked once and cached). The frame is a nudge to re-read the edit head —
// never state — so a missed frame costs freshness, not correctness.

import { useEffect, useRef } from 'react';
import { useGateway } from '@connorhoehn/realtime-modules/client';

/** The gateway channel for a catalog photo (64-hex fileId → 43-char base64url, under the 50-char cap). */
export function photoChannelOf(fileId: string): string | null {
  if (!/^[0-9a-f]{64}$/.test(fileId)) return null;
  let bin = '';
  for (let i = 0; i < 64; i += 2) bin += String.fromCharCode(parseInt(fileId.slice(i, i + 2), 16));
  return `photo:${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export interface PhotoEditKept {
  fileId: string;
  version: number;
  parentVersion: number | null;
  source: string;
  suggestionId: string | null;
  createdBy: string;
  at: string;
}

/** Calls `onKept` for every `photo:edit_kept` about `fileId` while mounted. */
export function usePhotoEditLive(fileId: string | null | undefined, onKept: (e: PhotoEditKept) => void): void {
  const gateway = useGateway();
  const cb = useRef(onKept);
  cb.current = onKept;
  const channel = fileId ? photoChannelOf(fileId) : null;
  const connected = gateway.connectionState === 'connected';
  const { subscribe, unsubscribe, onMessage } = gateway as unknown as {
    subscribe?: (c: string) => void;
    unsubscribe?: (c: string) => void;
    onMessage?: (fn: (m: unknown) => void) => () => void;
  };

  useEffect(() => {
    if (!channel || !connected || !subscribe || !unsubscribe || !onMessage) return undefined;
    subscribe(channel);
    const off = onMessage((raw) => {
      const m = raw as { type?: string; channel?: string; payload?: PhotoEditKept };
      if (m?.type === 'photo:edit_kept' && m.channel === channel && m.payload) cb.current(m.payload);
    });
    return () => { off(); unsubscribe(channel); };
  }, [channel, connected, subscribe, unsubscribe, onMessage]);
}
