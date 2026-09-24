// frontend/src/components/doc-editor/canvas/commentAgentHandoff.ts
//
// WS-J lane B: a margin comment handed to the page's docked agent composer.
//
// The margin cards (CanvasDocumentPane → useCanvasGutterItems) and the dock
// (DocumentEditorPage → DocumentComposerDock) are siblings several layers
// apart, so the hand-off is a tiny per-document store rather than a prop
// threaded through both trees: the card publishes, the dock subscribes. It
// carries what the dock needs to show and send — nothing is sent from here.

import { useSyncExternalStore } from 'react';

export interface CommentAgentHandoff {
  documentId: string;
  commentId: string;
  author: string;
  /** The comment's words. */
  text: string;
  /** The anchored text (lane A's `anchor.quote`, live when measured). */
  quote?: string;
  /** An explicit instruction (`/agent <what>` in the reply box); else derived. */
  instruction?: string;
  /** Distinguishes two hand-offs of the same comment, so the dock re-applies. */
  nonce: number;
}

type Listener = () => void;
const current = new Map<string, CommentAgentHandoff>();
const listeners = new Set<Listener>();
let nonce = 0;

function emit() { for (const l of listeners) l(); }

export function handOffComment(input: Omit<CommentAgentHandoff, 'nonce'>): CommentAgentHandoff {
  const next = { ...input, nonce: ++nonce };
  current.set(input.documentId, next);
  emit();
  return next;
}

export function clearCommentHandoff(documentId: string, commentId?: string): void {
  const now = current.get(documentId);
  if (!now || (commentId && now.commentId !== commentId)) return;
  current.delete(documentId);
  emit();
}

export function commentHandoffFor(documentId: string): CommentAgentHandoff | null {
  return current.get(documentId) ?? null;
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCommentHandoff(documentId: string): CommentAgentHandoff | null {
  return useSyncExternalStore(subscribe, () => commentHandoffFor(documentId), () => null);
}

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** "carol@local.dev" → "carol"; "Carol Diaz" stays. */
export function shortAuthor(author: string): string {
  const at = author.indexOf('@');
  return at > 0 ? author.slice(0, at) : author;
}

/** The composer's prefilled instruction. Pure. */
export function handoffInstruction(h: Pick<CommentAgentHandoff, 'author' | 'text' | 'instruction'>): string {
  if (h.instruction?.trim()) return h.instruction.trim();
  return `Address ${shortAuthor(h.author)}’s comment: ${clip(h.text, 240)}`;
}

/** The context chip's label. Pure. */
export function handoffChipLabel(h: Pick<CommentAgentHandoff, 'author' | 'quote' | 'text'>): string {
  const about = h.quote?.trim() ? `“${clip(h.quote, 36)}”` : `“${clip(h.text, 36)}”`;
  return `${shortAuthor(h.author)} on ${about}`;
}

/** Chip id prefix, so the dock tells the comment chip from the document chip. */
export const COMMENT_CHIP_PREFIX = 'comment:';
