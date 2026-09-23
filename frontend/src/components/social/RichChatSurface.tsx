// frontend/src/components/social/RichChatSurface.tsx
//
// The app's binding of ui-components' RichChatComposer to the real transports.
//
// The composer is deliberately transport-free: it hands back a ComposedMessage
// ({ html, text, mentions, files }) and knows nothing about gateways, uploads
// or channels. This is the piece that gives those four fields somewhere to go,
// and it is the only place in the app that knows how they map onto the wire.
//
// ## The three destinations, and why they are different
//
//   text/html  → the chat message body.
//   mentions   → message `metadata.mentions`. The gateway's
//                MentionNotifyingChatStore reads exactly this key and turns
//                each entry into a notification for that user.
//   documents  → message `metadata.documents` — the `#Roadmap` chips, as
//                `[{ id, label }]`. ChatPanel renders them as chips and opens
//                one through its `onOpenDocument`. The candidates come from the
//                documents domain when the page has one; without it `#` is off.
//   files      → NOT the message. They go over HTTP first (the gateway brokers
//                a presigned PUT; see useFileUpload), and only once they land
//                does the message get sent, carrying their descriptors in
//                `metadata.attachments`.
//
// ## Why the message waits for the upload
//
// The alternative — send the text immediately and let attachments arrive as
// their own later messages — is what the old drop-to-send behaviour did, and it
// splits one human act into two conversation entries that can arrive out of
// order. An attachment is part of a message. So `onSend` awaits the uploads and
// then sends once, which also means a failed upload never produces a message
// promising a file that is not there.
//
// ## Why metadata rather than new wire fields
//
// `metadata` is already persisted and replayed verbatim by DdbChatStore, so
// attachments and mentions inherit ordering, history and retention from the
// text they belong to — no second store to reconcile, and no gateway change.

import { useCallback, useEffect, useMemo, useRef, useState , type ReactNode } from 'react';
import {
  RichChatComposer,
  type ComposedMessage,
  type ComposerHint,
  type ComposerMode,
  type ComposerProcess,
  type ComposerReference,
  type ComposerSendOption,
} from '@connorhoehn/ui-components/social/rich-composer';
import type { ComponentProps } from 'react';

/** The composer's own command shape; the subpath does not re-export the type. */
type ComposerCommand = NonNullable<ComponentProps<typeof RichChatComposer>['commands']>[number];
type ComposerArgumentItem = NonNullable<ComposedMessage['command']>['argument'];
import { useFileUpload } from '@connorhoehn/realtime-modules/client';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { useDocumentsDomainOptional } from '../../providers/DocumentsDomainProvider';
import { documentArgumentItem, searchDocuments } from '../../chat/commands/deps';

export interface RichChatSurfaceProps {
  /** Chat channel this composer sends into. Also scopes the upload session. */
  channel: string;
  /**
   * Sends the message. `extraMetadata` rides the wire verbatim. `command` is
   * set when the draft addressed a slash command — the trigger, and the row
   * picked from its argument menu when the label is still in the text.
   */
  onSend: (text: string, extraMetadata?: Record<string, unknown>, command?: ComposedMessage['command']) => void | boolean | Promise<void | boolean>;
  draft?: ComponentProps<typeof RichChatComposer>['draft'];
  onDraftChange?: ComponentProps<typeof RichChatComposer>['onDraftChange'];
  onSendingChange?: (sending: boolean) => void;
  /**
   * An argument pick that IS the message (`onPick → 'execute'`): the composer
   * has already cleared the draft and nothing goes through `onSend`.
   */
  onCommand?: (command: ComposerCommand, argument: NonNullable<ComposerArgumentItem>) => void;
  disabled?: boolean;
  placeholder?: string;
  /**
   * Capability switches, so a host can ship chat-only. Defaults follow the
   * conservative rule used across this stack: files and emoji are opted INTO.
   */
  allowAttachments?: boolean;
  allowEmoji?: boolean;
  /** Controls the host adds to the composer's own toolbar — a document picker, say — rather than loose beneath it. */
  toolbarExtras?: ReactNode;
  /**
   * What this draft points at, as a full-width chip row above the editor.
   * Labels only — the reference itself rides `extraMetadata` on send.
   */
  references?: readonly ComposerReference[];
  onRemoveReference?: (id: string) => void;
  /**
   * Who may see the message. Passing `onPrivacyChange` is what puts the
   * eye/eye-off toggle in the toolbar at all; `hidden` is the host's own
   * private-card path, not a wire concept.
   */
  privacy?: 'visible' | 'hidden';
  onPrivacyChange?: (next: 'visible' | 'hidden') => void;
  allowMentions?: boolean;
  /**
   * Who may be @mentioned as a member. `null`/undefined: an open channel,
   * everyone in the directory. Given, people outside it list under "Not in
   * this chat" and picking one calls `onMentionNonMember` — the Teams
   * "add to chat" step — instead of inserting a mention.
   */
  memberIds?: ReadonlySet<string> | null;
  onMentionNonMember?: (userId: string) => void;
  /** Slash commands the host understands — the composer names one while it is being typed. */
  commands?: ComposerCommand[];
  /**
   * What this composer is for right now — Chat, Agent or Terminal.
   *
   * Every one of these is a pass-through, and `onModeChange` is the whole
   * opt-in: without it the composer renders exactly what it rendered before —
   * no switch, no process line, no hints row. Agent mode needs nothing else
   * from the host, because the composer rewrites the text to `/agent <what was
   * typed>` and it arrives through `onSend` like any other slash command.
   */
  processes?: readonly ComposerProcess[];
  mode?: ComposerMode;
  onModeChange?: (mode: ComposerMode) => void;
  modePlaceholders?: Partial<Record<ComposerMode, string>>;
  hints?: readonly ComposerHint[];
  onQuickOpen?: () => void;
  sendOptions?: readonly ComposerSendOption[];
  onSendOption?: (id: string) => void;
  /** Where a line typed at the terminal prompt goes. */
  onShellCommand?: (command: string) => void;
  className?: string;
  'data-testid'?: string;
}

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
   * wire — see the note in `onComplete`. Read it if it is there; do not start
   * writing it again, it costs ~1.3KB of a 4096-byte metadata budget and
   * `url` renders the same pixels.
   */
  preview?: string;
}

export function RichChatSurface({
  channel,
  onSend,
  draft,
  onDraftChange,
  onSendingChange,
  disabled = false,
  placeholder,
  allowAttachments = true,
  allowEmoji = true,
  toolbarExtras,
  references,
  onRemoveReference,
  privacy,
  onPrivacyChange,
  allowMentions = true,
  memberIds,
  onMentionNonMember,
  commands,
  onCommand,
  processes,
  mode,
  onModeChange,
  modePlaceholders,
  hints,
  onQuickOpen,
  sendOptions,
  onSendOption,
  onShellCommand,
  className,
  'data-testid': testId = 'rich-chat-surface',
}: RichChatSurfaceProps) {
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

  // Completions arrive on EVERY participant's client. The sender's own are the
  // only ones this surface may turn into a message, and `mine` is the hook's
  // answer to which those are — see CompletedTransfer.mine.
  const pending = useRef(new Map<string, { resolve: (a: ChatAttachmentDescriptor) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>());
  useEffect(() => () => {
    for (const waiter of pending.current.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('Conversation changed; draft retained.')); }
    pending.current.clear();
  }, [channel]);

  const { upload } = useFileUpload(channel, {
    displayName: identity.displayName,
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
        // `preview` is deliberately NOT carried into the message.
        //
        // It is a base64 data URI — `canvas.toDataURL('image/jpeg', 0.5)` of a
        // 32px thumbnail — which measures 1124-1376 characters for real
        // images. Chat metadata has a 4096-byte budget, so three screenshots
        // blew it on previews alone and the whole metadata envelope was
        // discarded: attachments, @mentions and the reply, all gone, with the
        // send still reporting success.
        //
        // Nothing renders it anyway. `attachmentSrc` below resolves
        // `url ?? preview`, and `url` is always present on a completed
        // transfer, so the preview was ~85% of the payload and 0% of the
        // pixels. It stays where it is useful — in the composer, before the
        // upload finishes.
      });
    },
  });

  const searchPeople = useCallback(
    (query: string) => {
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
  // menu uses, so `#` and `/open` agree on which "Roadmap" comes first. The
  // composer reads this through a ref, so a new identity per document change
  // costs nothing.
  const searchDocs = useCallback(
    (query: string) => searchDocuments(documents ?? [], query).map(documentArgumentItem),
    [documents],
  );

  /** Uploads one file and resolves once the gateway confirms it landed. */
  const uploadOne = useCallback(
    async (file: File): Promise<ChatAttachmentDescriptor> => {
      const signal = lifetime.current.signal;
      const state = await upload(file);
      signal.throwIfAborted();
      // ONLY the server-minted id — never a fallback to `state.id`, the local
      // correlation id. `onComplete` is keyed by `transferId`, so a pending
      // map keyed by anything else never matches and the composer sat wedged
      // for the full 60s timeout with the file already safely stored.
      const { transferId } = state;
      if (!transferId) {
        throw new Error(`upload returned no transfer id: ${file.name}`);
      }
      return new Promise<ChatAttachmentDescriptor>((resolve, reject) => {
        // A transfer that never completes must not wedge the composer with the
        // user's text trapped inside it.
        const timer = setTimeout(() => {
          if (pending.current.delete(transferId)) reject(new Error(`upload timed out: ${file.name}`));
        }, 60_000);
        pending.current.set(transferId, { resolve, reject, timer });
      });
    },
    [upload],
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

  const composer = useMemo(
    () => (
      <RichChatComposer
        key={channel}
        onSend={handleSend}
        // One row while idle; the toolbar returns with the caret (ui-components 2.373.0).
        collapseWhenIdle
        draft={draft}
        onDraftChange={onDraftChange}
        onSearchPeople={allowMentions ? searchPeople : undefined}
        mentionMembers={memberIds ?? undefined}
        onMentionNonMember={onMentionNonMember}
        onSearchDocuments={documents ? searchDocs : undefined}
        allowAttachments={allowAttachments}
        allowEmoji={allowEmoji}
        toolbarExtras={toolbarExtras}
        references={references}
        onRemoveReference={onRemoveReference}
        privacy={privacy}
        onPrivacyChange={onPrivacyChange}
        disabled={disabled || busy}
        placeholder={placeholder}
        commands={commands}
        onCommand={onCommand}
        processes={processes}
        mode={mode}
        onModeChange={onModeChange}
        modePlaceholders={modePlaceholders}
        hints={hints}
        onQuickOpen={onQuickOpen}
        sendOptions={sendOptions}
        onSendOption={onSendOption}
        onShellCommand={onShellCommand}
        data-testid={testId}
      />
    ),
    [channel, draft, onDraftChange, handleSend, searchPeople, searchDocs, documents, allowMentions, memberIds, onMentionNonMember, allowAttachments, allowEmoji, toolbarExtras, references, onRemoveReference, privacy, onPrivacyChange, disabled, busy, placeholder, testId, commands, onCommand, processes, mode, onModeChange, modePlaceholders, hints, onQuickOpen, sendOptions, onSendOption, onShellCommand],
  );

  return <div className={className}>{composer}</div>;
}

export default RichChatSurface;
