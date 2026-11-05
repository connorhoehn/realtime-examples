// frontend/src/components/conversation-docs/channelDocuments.ts
//
// The two ways a document belongs to a conversation, reconciled into one list.
//
// Until now the Documents tab answered only one of them: `d.channel ===
// activeChannel`, i.e. documents CREATED from this thread. But a document also
// belongs to a conversation when somebody PUT it there — the share card sitting
// in the transcript is the thread saying "look at this". Those documents were
// visible for exactly as long as it took the transcript to scroll past them,
// and the tab whose entire job is "the documents of this conversation" claimed
// they did not exist.
//
// Both facts are already on the client: the document list is broadcast to every
// client (useDocuments), and a share card is an ordinary chat message whose
// metadata the library can read (`documentRefFromMetadata`). So this is a merge
// over data the page already has — no second subscription, no new endpoint, and
// nothing for the server to backfill.
//
// Pure on purpose. Everything here is exercised without a socket, a provider or
// a rendered page, which is what makes the merge rules testable at all.

import { documentRefFromMetadata } from '@connorhoehn/ui-components/social';
import type { ChannelDocumentItem } from '@connorhoehn/ui-components/social';

// ---------------------------------------------------------------------------
// Wire limits — mirrored from the gateway's config/constants.ts, the same way
// useShareToRoom mirrors them. Over the cap the gateway rejects the send, which
// from the composer looks exactly like a share that did nothing.
// ---------------------------------------------------------------------------

const MAX_MESSAGE_LENGTH = 1000;

/** The slice of a document this module needs. Structural, so both the app's
 *  `DocumentInfo` and a test fixture satisfy it without importing the hook. */
export interface ConversationDocument {
  id: string;
  title: string;
  icon?: string;
  createdBy?: string;
  updatedAt?: string;
  /** The chat channel this document was created from, when it was. */
  channel?: string;
}

/** The slice of a chat message this module reads. */
export interface ConversationMessageLike {
  metadata?: Record<string, unknown> | undefined;
  content?: string;
  timestamp?: string;
}

export interface MergeChannelDocumentsInput {
  /** The conversation being looked at. Null selects nothing — an unopened
   *  thread has no documents, as opposed to every document. */
  channel: string | null;
  /** Every document this client can see. */
  documents: readonly ConversationDocument[];
  /** The transcript, for the shares posted into it. */
  messages: readonly ConversationMessageLike[];
  /** documentId → people with it open right now (useDocuments presence). */
  presence?: Record<string, readonly unknown[]> | undefined;
  /** userId → the name a reader would recognise. Ids never reach the panel. */
  resolveCreator?: (userId: string) => string;
}

/**
 * Every document reference posted into this transcript, newest last.
 *
 * Read through the library's own reader rather than a local shape check: a
 * document CREATED in the channel is announced by the gateway as
 * `metadata.kind === 'document'`, and one shared from the doc editor arrives as
 * `metadata.share`. A hand-rolled check for one of them silently drops the
 * other — MessagesPage already had that bug once, in the stream ticker.
 */
export function sharedDocumentRefs(
  messages: readonly ConversationMessageLike[],
): Array<{ documentId: string; title: string; icon?: string; at?: string }> {
  const out: Array<{ documentId: string; title: string; icon?: string; at?: string }> = [];
  for (const m of messages) {
    const ref = documentRefFromMetadata(m.metadata);
    if (!ref) continue;
    out.push({
      documentId: ref.documentId,
      // The card falls back to the message body for a title, and so do we:
      // a share whose title was clamped off is still better named by its
      // sentence than by "Untitled".
      title: ref.title || (m.content ?? '').replace(/^📄\s*/, '').split('\n')[0] || '',
      ...(ref.icon ? { icon: ref.icon } : {}),
      ...(m.timestamp ? { at: m.timestamp } : {}),
    });
  }
  return out;
}

/**
 * The conversation's documents: written here, or put here.
 *
 * A document known to the client wins on metadata — its live title, icon and
 * last edit beat whatever the share card froze at post time. A document NOT
 * known to the client still gets a row: the thread is evidence it exists, the
 * row opens it, and the server decides whether the reader may have it. Dropping
 * it instead would make a card in the transcript and the tab beside it disagree
 * about the same document.
 */
export function mergeChannelDocuments({
  channel,
  documents,
  messages,
  presence,
  resolveCreator,
}: MergeChannelDocumentsInput): ChannelDocumentItem[] {
  if (!channel) return [];

  const byId = new Map<string, ConversationDocument>();
  for (const d of documents) byId.set(d.id, d);

  const rows = new Map<string, ChannelDocumentItem>();
  const editorsFor = (id: string) => (presence?.[id] ?? []).length;

  // The glyph a card in the thread carries, for a row whose list entry has
  // none (the list's icon is lost on a gateway restart).
  const cardIcon = new Map<string, string>();
  for (const ref of sharedDocumentRefs(messages)) if (ref.icon) cardIcon.set(ref.documentId, ref.icon);

  // Created here.
  for (const d of documents) {
    if (!d.channel || d.channel !== channel) continue;
    const icon = d.icon || cardIcon.get(d.id);
    rows.set(d.id, {
      documentId: d.id,
      title: d.title,
      ...(icon ? { icon } : {}),
      ...(d.createdBy
        ? { createdBy: resolveCreator ? resolveCreator(d.createdBy) : d.createdBy }
        : {}),
      ...(d.updatedAt ? { updatedAt: d.updatedAt } : {}),
      // Presence is the reason to open a document NOW rather than later, and
      // the panel has rendered it since v2.x — the page simply never supplied
      // it, so the list said "3 days ago" about a page two people were typing
      // in at that moment.
      ...(editorsFor(d.id) ? { activeEditors: editorsFor(d.id) } : {}),
    });
  }

  // Put here. Later shares overwrite earlier ones only in `updatedAt`, so a
  // document shared twice does not appear twice.
  for (const ref of sharedDocumentRefs(messages)) {
    const known = byId.get(ref.documentId);
    const existing = rows.get(ref.documentId);
    if (existing) {
      // Already listed as created-here; a re-share adds nothing but recency,
      // and recency belongs to the document's own updatedAt, not to the post.
      continue;
    }
    rows.set(ref.documentId, {
      documentId: ref.documentId,
      title: known?.title || ref.title || 'Untitled',
      ...(known?.icon || ref.icon ? { icon: known?.icon ?? ref.icon } : {}),
      ...(known?.createdBy
        ? { createdBy: resolveCreator ? resolveCreator(known.createdBy) : known.createdBy }
        : {}),
      // A document we can see reports its real last edit; one we cannot is
      // dated by the share, which is the only timestamp that exists for it.
      ...(known?.updatedAt || ref.at ? { updatedAt: known?.updatedAt ?? ref.at } : {}),
      ...(editorsFor(ref.documentId)
        ? { activeEditors: editorsFor(ref.documentId) }
        : {}),
    });
  }

  // Newest first — the list people scan by. Undated rows sort last rather than
  // to the top, where an unknown date would otherwise read as "just now".
  return [...rows.values()].sort((a, b) => {
    const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    return tb - ta;
  });
}

// ---------------------------------------------------------------------------
// Composing the share
// ---------------------------------------------------------------------------

export interface ShareableConversationDocument {
  id: string;
  title: string;
  icon?: string;
  /** Display name of whoever wrote it — NOT whoever is sharing it. */
  createdBy?: string;
}

/**
 * The chat message that IS a document reference.
 *
 * Deliberately byte-compatible with useShareToRoom's card — same body shape,
 * same `metadata.share` — so the two producers land in one renderer. The doc
 * editor's share does a join/echo handshake because it posts into a channel it
 * has not joined; the conversation is already joined and already has a send
 * path with a receipt (the transcript), so this composes the frame and lets the
 * page's own `send` carry it.
 */
export function composeDocumentShare(
  doc: ShareableConversationDocument,
  url: string,
): { content: string; metadata: Record<string, unknown> } {
  const label = (doc.title ?? '').trim() || 'Untitled document';
  const lead = '📄 ';
  const suffix = `\n${url}`;
  // `lead.length`, not the literal 2 useShareToRoom uses: "📄" is a surrogate
  // pair, so the lead is THREE UTF-16 units, and the hand-counted 2 lets a
  // long-titled share come out at 1001 characters — one over the gateway's
  // limit, i.e. rejected, i.e. a share that silently did nothing.
  const room = MAX_MESSAGE_LENGTH - suffix.length - lead.length;
  const clamped =
    label.length > room ? `${label.slice(0, Math.max(room - 1, 1))}…` : label;
  return {
    content: `${lead}${clamped}${suffix}`,
    metadata: {
      share: {
        kind: 'document',
        id: doc.id,
        // The FULL title travels in metadata even when the body was clamped:
        // the card renders from here, and the clamp exists for the wire limit
        // on `message`, not for the reader.
        title: label,
        url,
        ...(doc.icon ? { icon: doc.icon } : {}),
        // Who WROTE it. The card's label is "Created by", and without this it
        // falls back to the message sender — so sharing a colleague's document
        // credited the sharer with writing it.
        ...(doc.createdBy ? { createdBy: doc.createdBy } : {}),
      },
    },
  };
}

/**
 * The absolute link a card must carry.
 *
 * Relative hrefs are resolved at share time, against the SHARER's origin: the
 * card is read from other tabs, other machines and notification surfaces, where
 * "/documents/42" resolves against the wrong origin or against nothing.
 */
export function documentUrl(documentId: string, origin?: string): string {
  const path = `/documents/${documentId}`;
  const base = origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  if (!base) return path;
  try {
    return new URL(path, base).toString();
  } catch {
    return path;
  }
}
