// frontend/src/hooks/useChatAttachmentUpload.ts
//
// Files a composer stages for a conversation, uploaded through the gateway's
// file-upload module and turned into the `metadata.attachments` entries a
// chat message carries. The DM composer (useConversationComposer) and the page's
// docked composer share it, so there is one place that knows the rules:
//
//   - `upload(file)` returns once the bytes are on their way; the message may
//     only cite the file once the gateway says it LANDED, which arrives as an
//     `onComplete` transfer. Completions fire on every participant's client;
//     `mine` marks the sender's own, and only those are resolved here.
//   - The pending map is keyed by the server-minted `transferId` — never the
//     local correlation id — because that is what `onComplete` is keyed by. A
//     map keyed by anything else never matches and the composer sat wedged
//     for the full timeout with the file already safely stored.
//   - A transfer that never completes must not trap the person's text: each
//     waits at most `timeoutMs`, and every waiter is rejected when the
//     conversation changes.
//   - `preview` (a base64 thumbnail) is deliberately NOT carried into the
//     message: chat metadata has a 4096-byte budget, three screenshots blew
//     it on previews alone and the whole envelope was discarded with the send
//     still reporting success. `url` renders the same pixels.

import { useCallback, useEffect, useRef } from 'react';
import { useFileUpload } from '@connorhoehn/realtime-modules/client';
import { ComposerSendError } from '@connorhoehn/ui-components/social';

/** What one uploaded file looks like inside `metadata.attachments`. */
export interface ChatAttachmentDescriptor {
  id: string;
  name: string;
  size: number;
  contentType: string;
  url: string;
  width?: number;
  height?: number;
  /**
   * Only ever present on messages sent BEFORE previews were dropped from the
   * wire — see above. Read it if it is there; do not start writing it again.
   */
  preview?: string;
}

interface Waiter {
  resolve: (attachment: ChatAttachmentDescriptor) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export const CONVERSATION_CHANGED = 'Conversation changed; draft retained.';

/** "Upload failed: <reason>" — the library's own HTTP errors already carry the prefix. */
export function uploadFailure(reason: string | undefined): ComposerSendError {
  const detail = (reason ?? '').replace(/^upload failed:?\s*/i, '').trim() || 'unknown error';
  return new ComposerSendError(`Upload failed: ${detail}`);
}

/**
 * `channel` null means there is nowhere for a file to land (a page with no
 * conversation): the hook still mounts — hooks cannot be conditional — but
 * `uploadOne` refuses with a reason instead of sending bytes to a placeholder.
 */
export function useChatAttachmentUpload(
  channel: string | null,
  displayName: string,
  timeoutMs = 60_000,
): { uploadOne: (file: File) => Promise<ChatAttachmentDescriptor>; uploadAll: (files: readonly File[]) => Promise<ChatAttachmentDescriptor[]> } {
  const pending = useRef(new Map<string, Waiter>());
  const channelRef = useRef(channel);
  channelRef.current = channel;

  useEffect(() => () => {
    for (const waiter of pending.current.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(CONVERSATION_CHANGED)); }
    pending.current.clear();
  }, [channel]);

  const { upload } = useFileUpload(channel ?? 'chat:no-conversation', {
    displayName,
    onComplete: (t) => {
      if (!t.mine) return;
      const waiter = pending.current.get(t.transferId);
      if (!waiter) return;
      pending.current.delete(t.transferId);
      clearTimeout(waiter.timer);
      waiter.resolve({
        id: t.transferId,
        name: t.filename,
        size: t.size,
        contentType: t.contentType,
        url: t.downloadUrl,
        ...(t.width ? { width: t.width } : {}),
        ...(t.height ? { height: t.height } : {}),
      });
    },
  });

  /** Uploads one file and resolves once the gateway confirms it landed. */
  const uploadOne = useCallback(async (file: File): Promise<ChatAttachmentDescriptor> => {
    const target = channelRef.current;
    if (!target) throw new ComposerSendError('This document has no conversation to send files to yet.');
    let state: Awaited<ReturnType<typeof upload>>;
    try {
      state = await upload(file);
    } catch (err) {
      throw uploadFailure(err instanceof Error ? err.message : String(err));
    }
    if (channelRef.current !== target) throw new Error(CONVERSATION_CHANGED);
    // upload() reports a failed byte transfer (a 4xx/5xx from PUT
    // /api/uploads/:id, an unusable upload URL) as a failed state, not a throw.
    if (state.status === 'failed') throw uploadFailure(state.error);
    const { transferId } = state;
    if (!transferId) throw uploadFailure(`no transfer id for ${file.name}`);
    return new Promise<ChatAttachmentDescriptor>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.current.delete(transferId)) reject(uploadFailure(`timed out (${file.name})`));
      }, timeoutMs);
      pending.current.set(transferId, { resolve, reject, timer });
    });
  }, [upload, timeoutMs]);

  const uploadAll = useCallback((files: readonly File[]) => Promise.all(files.map(uploadOne)), [uploadOne]);

  return { uploadOne, uploadAll };
}

export default useChatAttachmentUpload;
