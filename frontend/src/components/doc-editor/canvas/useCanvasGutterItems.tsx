// frontend/src/components/doc-editor/canvas/useCanvasGutterItems.tsx
//
// The app's comment threads, positioned in the canvas margin.
//
// ## Where the position comes from, and what it is NOT
//
// The right answer is `anchors.ts` in realtime-modules: a Y.js relative
// position that survives a collaborator typing above the comment. This app's
// `CommentData` has no anchor field — there is nowhere to persist one — so that
// path is unreachable today and is deliberately NOT faked here.
//
// What IS real is the section id. Every existing comment is keyed by the
// section it was left on, and `migrateLegacyDocument` writes that same id onto
// the heading the section became (`{ type: 'heading', level: 2, id: sectionId }`),
// which `HeadingAnchor` renders as the element's `id`. So a thread is placed
// beside its own heading, measured from the live DOM. That is section-grained
// rather than sentence-grained, and it is honest about being so.
//
// A thread whose section has no heading on the page — a comment on a document
// authored as a canvas from the start, or on a section deleted since — is an
// ORPHAN. It is stacked below the last positioned thread rather than pinned to
// the top: `0` would read as a confident claim that the comment is about the
// first paragraph, which is the worst available lie.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CommentThreadNode, type GutterItem } from '@connorhoehn/ui-components/doc-editor';
import { useMentionUsers } from '@connorhoehn/ui-components/hooks';
import type { Editor } from '@tiptap/react';
import type { CommentThread, Participant } from '../../../types/document';

/**
 * The live editor from `onEditorReady`.
 *
 * Named as the real Tiptap type rather than a structural stand-in: the import
 * is type-only, so it is erased at build time and cannot put a second
 * prosemirror-model in the runtime graph.
 */
export type CanvasEditorHandle = Editor;

export interface UseCanvasGutterItemsOptions {
  /** `sectionId -> threads`, straight from useDocumentComments. */
  comments: Record<string, CommentThread[]>;
  /** The live editor from `onEditorReady`. Null until it exists. */
  editor: Editor | null;
  participants: readonly Participant[];
  focusedId: string | null;
  onReply: (sectionId: string, text: string, parentCommentId?: string | null) => void;
  onResolveThread: (sectionId: string, commentId: string) => void;
  onUnresolveThread: (sectionId: string, commentId: string) => void;
}

/** Where an orphaned thread lands when nothing on the page matches its section. */
const ORPHAN_TOP = 24;

/**
 * Reads every heading's offset from the top of the sheet.
 *
 * Measured against `.doc-page` — the sheet element CanvasDocumentView renders —
 * because that is what the gutter column is a flex sibling of, so the two share
 * a top edge. Measuring against the editor's own DOM instead would be short by
 * the sheet's page margin.
 */
function readHeadingOffsets(editor: Editor | null): Map<string, number> {
  const out = new Map<string, number>();
  const dom = editor?.view?.dom;
  if (!dom) return out;
  const page = dom.closest('.doc-page');
  if (!page) return out;
  const pageTop = page.getBoundingClientRect().top;
  // Iterated rather than selected by id: a section id is a UUID and a UUID
  // starting with a digit is not a valid CSS identifier, so `#<id>` throws.
  for (const el of Array.from(dom.querySelectorAll('h1,h2,h3,h4,h5,h6'))) {
    const id = el.id;
    if (!id) continue;
    out.set(id, Math.max(0, Math.round(el.getBoundingClientRect().top - pageTop)));
  }
  return out;
}

/**
 * Comment threads as `GutterItem[]`, re-measured whenever the page changes
 * shape.
 */
export function useCanvasGutterItems({
  comments,
  editor,
  participants,
  focusedId,
  onReply,
  onResolveThread,
  onUnresolveThread,
}: UseCanvasGutterItemsOptions): readonly GutterItem[] {
  const [offsets, setOffsets] = useState<Map<string, number>>(() => new Map());

  const measure = useCallback(() => {
    setOffsets((prev) => {
      const next = readHeadingOffsets(editor);
      if (next.size === prev.size) {
        let same = true;
        for (const [id, top] of next) if (prev.get(id) !== top) { same = false; break; }
        if (same) return prev;
      }
      return next;
    });
  }, [editor]);

  // Three triggers, because three different things move a heading: the user
  // types (editor update), the window resizes (reflow), and fonts/images land
  // after first paint (ResizeObserver on the sheet).
  useEffect(() => {
    const dom = editor?.view?.dom;
    if (!dom) return;
    measure();
    editor.on('update', measure);
    window.addEventListener('resize', measure);
    const page = dom.closest('.doc-page');
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && page) ro.observe(page);
    // The collaborative body arrives after the editor exists, so one deferred
    // pass catches the first sync without polling.
    const raf = requestAnimationFrame(measure);
    return () => {
      editor.off('update', measure);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [editor, measure]);

  // The library's own hook, not a hand-rolled map: it dedupes by user id,
  // orders online participants first and adds the group entries, which is what
  // the @-menu inside a thread expects.
  const mentionUsers = useMentionUsers(participants as Parameters<typeof useMentionUsers>[0]);

  return useMemo(() => {
    // The bottom of the positioned threads, so orphans queue below them
    // instead of colliding with the first paragraph.
    let orphanTop = ORPHAN_TOP;
    for (const top of offsets.values()) orphanTop = Math.max(orphanTop, top);

    const items: GutterItem[] = [];
    for (const [sectionId, threads] of Object.entries(comments)) {
      const top = offsets.get(sectionId);
      for (const thread of threads) {
        items.push({
          id: thread.id,
          top: top ?? orphanTop,
          active: focusedId === thread.id,
          content: (
            <CommentThreadNode
              comment={thread}
              depth={0}
              mentionUsers={mentionUsers}
              onReply={(parentId, text) => onReply(sectionId, text, parentId)}
              onResolveThread={(commentId) => onResolveThread(sectionId, commentId)}
              onUnresolveThread={(commentId) => onUnresolveThread(sectionId, commentId)}
            />
          ),
        });
      }
    }
    return items;
  }, [comments, offsets, focusedId, mentionUsers, onReply, onResolveThread, onUnresolveThread]);
}
