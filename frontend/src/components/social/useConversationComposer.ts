// frontend/src/components/social/useConversationComposer.ts
//
// The app's binding of a conversation's `ContextComposer` to the real
// transports. The composite is transport-free: it hands back a
// ComposedMessage ({ html, text, mentions, documents, files }) and knows
// nothing about gateways, uploads or channels. This hook gives those fields
// somewhere to go, and it is the only place in the app that knows how they map
// onto the wire. It returns props to spread onto
// `<ContextComposer context={{ kind: 'conversation', … }} />`.
//
// ## The destinations, and why they are different
//
//   text/html  → the chat message body (`metadata.html` carries the markup).
//   mentions   → message `metadata.mentions`. The gateway's
//                MentionNotifyingChatStore reads exactly this key and turns
//                each entry into a notification for that user.
//   documents  → message `metadata.documents` — the `#Roadmap` chips, as
//                `[{ id, label }]`. ChatPanel renders them as chips. The
//                candidates come from the documents domain when the page has
//                one; without it `#` is off.
//   files      → NOT the message. They go over HTTP first (the gateway brokers
//                a presigned PUT; see useChatAttachmentUpload), and only once
//                they land does the message get sent, carrying their
//                descriptors in `metadata.attachments`.
//
// ## Why the message waits for the upload
//
// An attachment is part of a message. `onSend` awaits the uploads and then
// sends once, so a failed upload never produces a message promising a file
// that is not there, and one human act is never split into two entries.
//
// ## Leaving the conversation mid-send
//
// A conversation change aborts this channel's lifetime: an upload or send
// still in flight rejects ("draft retained") instead of landing in the
// conversation the person has since opened.

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ComposedMessage,
  ContextComposerProps,
  MentionCandidate,
} from '@connorhoehn/ui-components/social/rich-composer';
import { useChatAttachmentUpload, type ChatAttachmentDescriptor } from '../../hooks/useChatAttachmentUpload';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { useDocumentsDomainOptional } from '../../providers/DocumentsDomainProvider';
import { documentArgumentItem, searchDocuments } from '../../chat/commands/deps';

export type { ChatAttachmentDescriptor } from '../../hooks/useChatAttachmentUpload';

export interface UseConversationComposerOptions {
  /** Chat channel this composer sends into. Also scopes the upload session. */
  channel: string;
  /**
   * Sends the message. `extraMetadata` rides the wire verbatim. `command` is
   * set when the draft addressed a slash command — the trigger, and the row
   * picked from its argument menu when the label is still in the text.
   */
  onSend: (text: string, extraMetadata?: Record<string, unknown>, command?: ComposedMessage['command']) => void | boolean | Promise<void | boolean>;
  onSendingChange?: (sending: boolean) => void;
  /** The host's own "not now" (a disconnected call, a send in flight). */
  disabled?: boolean;
  /** Default true. */
  allowMentions?: boolean;
  /**
   * Who may be @mentioned as a member. `null`/undefined: an open channel,
   * everyone in the directory. Given, people outside it list under "Not in
   * this chat" and picking one calls `onMentionNonMember`.
   */
  memberIds?: ReadonlySet<string> | null;
  onMentionNonMember?: (userId: string) => void;
}

/** The `ContextComposer` props this hook owns. */
export type ConversationComposerProps = Pick<
  ContextComposerProps,
  'onSend' | 'disabled' | 'onSearchPeople' | 'mentionMembers' | 'onMentionNonMember' | 'onSearchDocuments'
>;

export function useConversationComposer({
  channel,
  onSend,
  onSendingChange,
  disabled = false,
  allowMentions = true,
  memberIds,
  onMentionNonMember,
}: UseConversationComposerOptions): ConversationComposerProps {
  const people = usePeopleDirectory();
  const identity = useIdentityContext();
  // Undefined without a provider: an embedded chat-only host has no documents
  // to reference, and the composer takes a missing search as "no `#` here".
  const documents = useDocumentsDomainOptional()?.documents;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    busyRef.current = false;
    setBusy(false);
    return () => controller.abort();
  }, [channel]);

  // Uploads go through the shared hook (the page composer uses the same one):
  // it waits for the sender's own completion, keys by the server's
  // transferId, times out rather than wedging, and drops `preview` from the
  // wire — see useChatAttachmentUpload for why each of those matters.
  const { uploadOne: uploadToChannel } = useChatAttachmentUpload(channel, identity.displayName);

  const searchPeople = useCallback(
    (query: string): MentionCandidate[] => {
      const q = query.trim().toLowerCase();
      return people
        .filter((p) => !q || p.displayName.toLowerCase().includes(q))
        .slice(0, 8)
        .map((p) => ({
          id: p.userId,
          label: p.displayName,
          avatarUrl: p.avatarUrl,
          color: p.color,
          hint: p.online ? 'Online' : p.lastSeenLabel,
        }));
    },
    [people],
  );

  // Same top-k, title-contains, most-recent-first search the `/open` argument
  // menu uses, so `#` and `/open` agree on which "Roadmap" comes first.
  const searchDocs = useCallback(
    (query: string) => searchDocuments(documents ?? [], query).map(documentArgumentItem),
    [documents],
  );

  /** Uploads one file; a conversation change mid-upload keeps the draft instead of sending into the new one. */
  const uploadOne = useCallback(
    async (file: File): Promise<ChatAttachmentDescriptor> => {
      const signal = lifetime.current.signal;
      const attachment = await uploadToChannel(file);
      signal.throwIfAborted();
      return attachment;
    },
    [uploadToChannel],
  );

  const handleSend = useCallback(
    async (msg: ComposedMessage) => {
      if (disabled || busyRef.current) return false;
      const signal = lifetime.current.signal;
      signal.throwIfAborted();
      const metadata: Record<string, unknown> = {};
      if (msg.mentions.length > 0) metadata.mentions = msg.mentions;
      if (msg.documents && msg.documents.length > 0) metadata.documents = msg.documents;
      if (msg.html) metadata.html = msg.html;
      busyRef.current = true;
      setBusy(true);
      onSendingChange?.(true);
      let rejectOnLeave: (() => void) | undefined;
      try {
        const leftConversation = new Promise<never>((_, reject) => {
          rejectOnLeave = () => reject(new Error('Conversation changed; draft retained.'));
          signal.addEventListener('abort', rejectOnLeave, { once: true });
        });
        if (msg.files.length > 0) metadata.attachments = await Promise.race([Promise.all(msg.files.map(uploadOne)), leftConversation]);
        signal.throwIfAborted();
        return await Promise.race([Promise.resolve(onSend(msg.text, Object.keys(metadata).length ? metadata : undefined, msg.command)), leftConversation]);
      } finally {
        if (rejectOnLeave) signal.removeEventListener('abort', rejectOnLeave);
        if (lifetime.current.signal === signal) busyRef.current = false;
        if (!signal.aborted) setBusy(false);
        onSendingChange?.(false);
      }
    },
    [disabled, onSend, uploadOne, onSendingChange],
  );

  return {
    onSend: handleSend,
    disabled: disabled || busy,
    ...(allowMentions ? { onSearchPeople: searchPeople } : {}),
    ...(memberIds ? { mentionMembers: memberIds } : {}),
    ...(onMentionNonMember ? { onMentionNonMember } : {}),
    ...(documents ? { onSearchDocuments: searchDocs } : {}),
  };
}

export default useConversationComposer;
