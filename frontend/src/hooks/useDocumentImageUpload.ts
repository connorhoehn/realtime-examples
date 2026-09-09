// frontend/src/hooks/useDocumentImageUpload.ts
//
// Getting a picture into a document.
//
// The canvas holds an `image` node whose `src` is a URL, and a URL is the one
// thing a file on someone's desktop does not have. This hook is the bridge:
// it puts the bytes through the gateway's file-transfer service — the same
// path chat attachments already use — and resolves with the durable download
// URL the node can point at.
//
// ## Why not a data URI
//
// It would be two lines and it would be wrong. The document body is a Y.Doc
// that syncs to every participant on every keystroke; a 2MB screenshot
// base64-encoded into it is 2.7MB of CRDT payload replicated to each of them
// and stored forever in the update history, which no amount of later deletion
// reclaims. A URL is 60 bytes.
//
// ## Why the resolver map
//
// `upload()` resolves as soon as the bytes are PUT, which is BEFORE the
// gateway has minted the download URL — that arrives later as a broadcast.
// So the caller waits on `onComplete` instead, keyed by transfer id. This is
// the same shape RichChatSurface uses for attachments, deliberately: one
// proven pattern rather than two guesses.

import { useCallback, useRef } from 'react';
import { useFileUpload } from '@connorhoehn/realtime-modules/client';

/** Bytes. Larger than this and the page becomes a download, not a document. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** A transfer that never lands must not leave the caller awaiting forever. */
const UPLOAD_TIMEOUT_MS = 60_000;

/** What an upload of any kind resolves with — enough to write a file card. */
export interface UploadedFile {
  url: string;
  name: string;
  size: number;
  type: string;
}

/** Bytes. The ceiling for a non-image attachment; larger belongs in a share, not a page. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export interface DocumentImageUpload {
  /**
   * Uploads one image and resolves with its URL.
   *
   * Rejects — rather than resolving null — so a caller that inserts on
   * success cannot accidentally insert a node with an empty `src`. The
   * message is the one to show the user.
   */
  uploadImage: (file: File) => Promise<string>;
  /**
   * Uploads any file and resolves with what a `macro:attachment` needs.
   *
   * The same transfer path as a picture — the gateway does not care what the
   * bytes are — with a larger ceiling, because a PDF is routinely bigger than
   * a screenshot and "the page becomes a download" is the point of a file
   * card rather than a failure mode.
   */
  uploadFile: (file: File) => Promise<UploadedFile>;
  /** True for files this hook will accept, so a caller can filter a drop. */
  accepts: (file: File) => boolean;
}

export function acceptsImage(file: File): boolean {
  return file.type.startsWith('image/') && file.size > 0 && file.size <= MAX_IMAGE_BYTES;
}

/**
 * @param documentId the document the picture belongs to. The channel is the
 *   document's own — `doc:<id>` — so a transfer is announced to exactly the
 *   people who have the page open, and to nobody else.
 */
export function useDocumentImageUpload(
  documentId: string | null | undefined,
  displayName: string,
): DocumentImageUpload {
  const pending = useRef(new Map<string, { resolve: (url: string) => void; reject: (e: Error) => void }>());

  const { upload } = useFileUpload(documentId ? `doc:${documentId}` : 'doc:pending', {
    displayName,
    // No inline thumbnail. It exists so a CHAT recipient sees something before
    // the bytes land; a document inserts nothing until the URL is real, so the
    // preview would be generated, broadcast and thrown away.
    previewMaxEdge: 0,
    onComplete: (t) => {
      // Fires on every participant. Only the uploader inserts the node — the
      // Y.Doc carries it to the rest, so acting on someone else's completion
      // would put one copy of the image on the page per person watching.
      if (!t.mine) return;
      const waiter = pending.current.get(t.transferId);
      if (!waiter) return;
      pending.current.delete(t.transferId);
      if (t.downloadUrl) waiter.resolve(t.downloadUrl);
      else waiter.reject(new Error('Upload finished without a download URL'));
    },
  });

  /** The transfer itself, shared by both callers: PUT, then wait for the URL. */
  const transfer = useCallback(
    async (file: File): Promise<string> => {
      if (!documentId) throw new Error('This document is not ready for uploads yet');
      const state = await upload(file);
      if (state.status === 'failed') throw new Error(state.error || `Could not upload ${file.name}`);

      // ONLY the server-minted id. There used to be a `?? state.id` fallback
      // to the local correlation id here, and it was worse than no fallback:
      // `onComplete` is keyed by `transferId`, so a map keyed by the
      // correlation id never matches, and the caller sat through the full
      // 60s timeout with the bytes already stored. Failing here says what is
      // actually wrong, immediately.
      const { transferId } = state;
      if (!transferId) {
        throw new Error('Upload returned no transfer id — the gateway never issued one');
      }

      return new Promise<string>((resolve, reject) => {
        pending.current.set(transferId, { resolve, reject });
        setTimeout(() => {
          const waiter = pending.current.get(transferId);
          if (!waiter) return;
          pending.current.delete(transferId);
          waiter.reject(new Error(`Upload timed out: ${file.name}`));
        }, UPLOAD_TIMEOUT_MS);
      });
    },
    [documentId, upload],
  );

  const uploadImage = useCallback(
    async (file: File): Promise<string> => {
      if (!file.type.startsWith('image/')) throw new Error(`${file.name} is not an image`);
      if (file.size > MAX_IMAGE_BYTES) {
        throw new Error(`${file.name} is larger than ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB`);
      }
      return transfer(file);
    },
    [transfer],
  );

  const uploadFile = useCallback(
    async (file: File): Promise<UploadedFile> => {
      if (file.size === 0) throw new Error(`${file.name} is empty`);
      if (file.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`${file.name} is larger than ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB`);
      }
      const url = await transfer(file);
      // `type` may be '' for an extension the browser does not know; the card
      // shows it as an unmarked file, which is honest.
      return { url, name: file.name, size: file.size, type: file.type };
    },
    [transfer],
  );

  return { uploadImage, uploadFile, accepts: acceptsImage };
}

export default useDocumentImageUpload;
