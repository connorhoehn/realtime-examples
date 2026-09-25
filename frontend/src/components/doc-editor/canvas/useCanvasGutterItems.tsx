// frontend/src/components/doc-editor/canvas/useCanvasGutterItems.tsx
//
// The canvas's comment view model: every thread, reduced to the three things
// the page needs to render it — a card in the margin, a painted range in the
// prose, and a ghost to open when the margin is hidden. One hook because all
// three answer the same question, "where is this comment?", and three
// independent answers would be three chances to disagree about it.
//
// ## Where the position comes from
//
// Preferred: the thread's ANCHOR. `anchors.ts` in realtime-modules stores a
// Y.js relative position — a position named by the identity of the character it
// sits beside, not by counting from the start of the document — so it rebases
// itself when a collaborator types above the comment. `resolveAnchor` turns it
// back into a plain-text range against the CURRENT document, `pmRangesFromPlain`
// converts that to a ProseMirror position, and `coordsAtPos` turns that into a
// pixel offset. Sentence-grained, and it stays on its sentence.
//
// The reason this is not a character offset, restated because it is the whole
// point: an integer offset does not fail loudly when someone types above it. It
// keeps pointing at the same NUMBER, which is now different words. The comment
// still renders, still looks confident, and is about the wrong thing.
//
// Fallback: the SECTION id, exactly as before. Every comment written before
// anchors existed is keyed by the section it was left on, and
// `migrateLegacyDocument` writes that id onto the heading the section became
// (`{ type: 'heading', level: 2, id: sectionId }`), which `HeadingAnchor`
// renders as the element's `id`. Section-grained rather than sentence-grained,
// and honest about being so. Those comments are not a missing migration — they
// genuinely never referred to a span of text, and inventing an anchor for them
// would be fabricating a claim about which sentence someone meant.
//
// ## Three ways to have no position, and only one of them is a failure
//
//   ANCHORED   the anchor resolved. Card beside the sentence, range painted.
//   SECTIONED  no anchor, but its heading is on the page. Card beside that.
//   UNPLACED   no anchor and no heading — a pre-anchor comment on a document
//              authored as a canvas from the start. Nothing is broken; there
//              simply never was a position. Stacked below everything that has
//              one.
//   ORPHANED   an anchor that no longer resolves: the text it pointed at was
//              deleted. This IS a failure, and it is the one the reader has to
//              be told about, because the thread now discusses prose that is
//              not in the document. It is stacked with the unplaced ones and
//              carries a quote header naming what it used to be about — see
//              `threadContext`.
//
// Nothing here ever positions a thread at 0 to mean "I don't know". A 0 reads
// as a confident claim that the comment is about the first paragraph, which is
// the worst available lie.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CommentThreadNode,
  type CommentContext,
  type CommentGhostThread,
  type GutterItem,
} from '@connorhoehn/ui-components/doc-editor';
import { useMentionUsers } from '@connorhoehn/ui-components/hooks';
import {
  isCanvasAnchor,
  pmRangesFromPlain,
  resolveAnchor,
  type CanvasAnchor,
  type CommentHighlightRef,
} from '@connorhoehn/realtime-modules/adapters/tiptap';
import type { Editor } from '@tiptap/react';
import type * as Y from 'yjs';
import type { CommentThread, Participant } from '../../../types/document';
import { viewDom } from './editorLifecycle';
import { CommentReplyField, type MentionUser } from './CommentReplyField';
import { UNSECTIONED } from '../../../hooks/useDocumentComments';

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
  /**
   * The document's Y.Doc — the SAME one the editor is bound to, not a copy.
   * An anchor is a relative position into this doc's structure, so a different
   * doc (even one synced from it moments ago) resolves it to stale offsets.
   */
  ydoc: Y.Doc | null;
  /** The Y root the page renders (`CANVAS_BODY_KEY`). */
  fragmentKey: string;
  participants: readonly Participant[];
  focusedId: string | null;
  /**
   * The card under the pointer (WS-J). Its range is painted as strongly as the
   * focused one, so the reader sees WHERE a comment points before clicking.
   */
  hoveredId?: string | null;
  onReply: (sectionId: string, text: string, parentCommentId?: string | null) => void;
  onResolveThread: (sectionId: string, commentId: string) => void;
  onUnresolveThread: (sectionId: string, commentId: string) => void;
  /**
   * WS-J lane B: hand a thread to the page's agent composer ("Ask agent", ⌥2,
   * `/agent <what>` in the reply box). Absent: no agent can edit this page.
   */
  onAskAgent?: (ask: CommentAsk, instruction?: string) => void;
  /**
   * Reply goes to the page's docked composer (its Reply mode) instead of a box
   * in the card. Absent: the card keeps its own reply box (no dock mounted).
   */
  onReplyRequest?: (request: CommentReplyRequest) => void;
  /** The comment whose reply the dock is writing — its card is highlighted. */
  replyingTo?: { threadId: string; commentId: string } | null;
}

/** What a card's Reply hands the dock: whose comment, and the card's send paths. */
export interface CommentReplyRequest {
  commentId: string;
  threadId: string;
  author: string;
  quote?: string;
  mentionUsers: MentionUser[];
  submit: (text: string) => void;
  resolve?: () => void;
  askAgent?: (instruction: string) => void;
  assign: (user: MentionUser) => void;
}

/** What "Ask agent" hands over — the thread as the composer shows it. */
export interface CommentAsk {
  commentId: string;
  sectionId: string;
  author: string;
  text: string;
  quote?: string;
}

export interface CanvasCommentView {
  /** Thread cards for the margin. */
  items: readonly GutterItem[];
  /**
   * The ranges to paint, for `CommentHighlight`. Only anchored threads appear:
   * a comment with no anchor has no range to mark, and marking its whole
   * section instead would claim a precision it does not have.
   */
  highlights: readonly CommentHighlightRef[];
  /**
   * The cards a painted mark opens into — the only way a discussion is
   * discoverable once the gutter is switched off.
   */
  ghosts: readonly CommentGhostThread[];
  /**
   * WS-J lane B: hand the thread with this id to the agent (⌥2 on a focused
   * card). False when it is not an open comment thread or no agent is wired.
   */
  askAgent: (threadId: string) => boolean;
}

/** Where the stack of unplaced threads starts when nothing else is positioned. */
const ORPHAN_TOP = 24;

/** How a single thread is placed on the page. */
type Placement =
  | { kind: 'anchored'; top: number }
  | { kind: 'sectioned'; top: number }
  | { kind: 'orphaned' }
  | { kind: 'unplaced' };

/** A thread paired with the position machinery it needs. */
interface CanvasThread {
  thread: CommentThread;
  /** The bucket it arrived in — a real section id, or the unsectioned key. */
  sectionId: string;
  /** Its anchor, once it has passed the shape check. Null when it has none. */
  anchor: CanvasAnchor | null;
}

/** Flattens the section→threads map, validating anchors once. */
function canvasThreads(comments: Record<string, CommentThread[]>): CanvasThread[] {
  const out: CanvasThread[] = [];
  for (const [sectionId, threads] of Object.entries(comments)) {
    for (const thread of threads) {
      // Shape-checked here rather than trusted: a comment row comes back from
      // storage, and one malformed anchor must cost one thread its position,
      // not take down the placement of every other thread on the page.
      const anchor = isCanvasAnchor(thread.anchor) ? thread.anchor : null;
      out.push({ thread, sectionId, anchor });
    }
  }
  return out;
}

/**
 * The sheet element the gutter column shares a top edge with.
 *
 * Everything is measured against `.doc-page` rather than against the editor's
 * own DOM, which sits a page margin (96px) lower — measure against the wrong
 * one and every thread is short by exactly that margin.
 */
function pageOf(editor: Editor | null): HTMLElement | null {
  const dom = viewDom(editor);
  if (!dom) return null;
  return dom.closest('.doc-page') as HTMLElement | null;
}

/**
 * Reads every heading's offset from the top of the sheet — the pre-anchor
 * positioning path, unchanged.
 */
function readHeadingOffsets(editor: Editor | null, page: HTMLElement | null): Map<string, number> {
  const out = new Map<string, number>();
  const dom = viewDom(editor);
  if (!dom || !page) return out;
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
 * An anchor's offset from the top of the sheet.
 *
 * Three outcomes, deliberately distinct:
 *   a number  the anchor resolved and we measured it
 *   'orphan'  the anchor resolved to nothing — its text is gone
 *   null      we could not measure THIS pass; try again next frame
 *
 * The third exists because `coordsAtPos` can be momentarily out of step with
 * the Y.Doc: y-prosemirror flushes a ProseMirror change into the CRDT from its
 * plugin view, after the transaction has already been applied, so for one frame
 * the two can disagree about the document's length. Reporting that as an orphan
 * would flash "this text was deleted" at the user every time they typed.
 */
function measureAnchor(
  editor: Editor,
  ydoc: Y.Doc,
  fragmentKey: string,
  anchor: CanvasAnchor,
  pageTop: number,
): { top: number; text: string } | 'orphan' | null {
  // An anchor naming a different Y root belongs to another document's number
  // line. Mapping it here would paint confident nonsense, so it is reported as
  // an orphan — which is what it is, from this page's point of view.
  if (anchor.key !== fragmentKey) return 'orphan';

  let range: ReturnType<typeof resolveAnchor>;
  try {
    range = resolveAnchor(ydoc, anchor);
  } catch {
    // `resolveAnchor` is documented not to throw, but it reaches into the
    // Y.Doc by name and `getXmlFragment` does throw when that name is already
    // bound to another type.
    return 'orphan';
  }
  if (!range) return 'orphan';

  const ranges = pmRangesFromPlain(editor.state.doc, range.from, range.to);
  const [first] = ranges;
  if (!first) return null;

  try {
    const coords = editor.view.coordsAtPos(first.from);
    // The LIVE text for the card's quote, one piece per text run joined with a
    // visible separator — a table row reads "Missing telemetry · Frank · …"
    // rather than the cells run together.
    const text = ranges
      .map((r) => editor.state.doc.textBetween(r.from, r.to))
      .filter(Boolean)
      .join(' · ');
    return { top: Math.max(0, Math.round(coords.top - pageTop)), text };
  } catch {
    return null;
  }
}

/** Everything measured in one pass, so a single state update carries it all. */
interface Measurement {
  headings: Map<string, number>;
  /** thread id -> offset, for a thread whose anchor resolved. */
  anchored: Map<string, number>;
  /** thread ids whose anchor no longer resolves. */
  orphaned: Set<string>;
  /** thread id -> the text its anchor covers NOW (the card's quote header). */
  quotes: Map<string, string>;
}

const EMPTY_MEASUREMENT: Measurement = {
  headings: new Map(),
  anchored: new Map(),
  orphaned: new Set(),
  quotes: new Map(),
};

function sameMeasurement(a: Measurement, b: Measurement): boolean {
  if (a.headings.size !== b.headings.size) return false;
  for (const [id, top] of a.headings) if (b.headings.get(id) !== top) return false;
  if (a.anchored.size !== b.anchored.size) return false;
  for (const [id, top] of a.anchored) if (b.anchored.get(id) !== top) return false;
  if (a.orphaned.size !== b.orphaned.size) return false;
  for (const id of a.orphaned) if (!b.orphaned.has(id)) return false;
  if (a.quotes.size !== b.quotes.size) return false;
  for (const [id, text] of a.quotes) if (b.quotes.get(id) !== text) return false;
  return true;
}

/**
 * WHERE a thread was made, for its card's quote header (WS-J).
 *
 *   anchored   the text the anchor covers now (the stored snapshot until the
 *              first measurement lands, so the header never flickers empty)
 *   orphaned   "Original text was removed" over the stored snapshot — the only
 *              remaining evidence; never a fuzzy re-find
 *   document   a root with no anchor and no section: a document-wide comment
 *   sectioned  no header; the card already sits beside its heading
 */
function threadContext(
  thread: CommentThread,
  sectionId: string,
  anchor: CanvasAnchor | null,
  placement: Placement,
  liveQuote: string | undefined,
): CommentContext | null {
  if (anchor) {
    if (placement.kind === 'orphaned') return { kind: 'removed', text: anchor.quote || 'No quoted text was recorded.' };
    const text = liveQuote ?? anchor.quote;
    return text ? { kind: 'quote', text } : null;
  }
  if (thread.parentCommentId) return null;
  if (sectionId === UNSECTIONED || !sectionId) return { kind: 'document' };
  return null;
}

/**
 * Comment threads as gutter cards, highlight ranges and ghost cards,
 * re-measured whenever the page changes shape.
 */
export function useCanvasGutterItems({
  comments,
  editor,
  ydoc,
  fragmentKey,
  participants,
  focusedId,
  hoveredId = null,
  onReply,
  onResolveThread,
  onUnresolveThread,
  onAskAgent,
  onReplyRequest,
  replyingTo = null,
}: UseCanvasGutterItemsOptions): CanvasCommentView {
  const threads = useMemo(() => canvasThreads(comments), [comments]);

  // Read inside `measure`, which is installed as a long-lived editor listener
  // and would otherwise capture the thread list from the render that installed
  // it — so a comment added later would never be measured.
  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const [measurement, setMeasurement] = useState<Measurement>(EMPTY_MEASUREMENT);

  const measure = useCallback(() => {
    const page = pageOf(editor);
    const next: Measurement = {
      headings: readHeadingOffsets(editor, page),
      anchored: new Map<string, number>(),
      orphaned: new Set<string>(),
      quotes: new Map<string, string>(),
    };

    if (editor && ydoc && page) {
      const pageTop = page.getBoundingClientRect().top;
      for (const { thread, anchor } of threadsRef.current) {
        if (!anchor) continue;
        const top = measureAnchor(editor, ydoc, fragmentKey, anchor, pageTop);
        if (top === 'orphan') next.orphaned.add(thread.id);
        else if (top !== null) {
          next.anchored.set(thread.id, top.top);
          // The LIVE text, not the snapshot: an edit inside the range shows up
          // in the card's quote the moment it lands.
          if (top.text) next.quotes.set(thread.id, top.text);
        }
      }
    }

    setMeasurement((prev) => (sameMeasurement(prev, next) ? prev : next));
  }, [editor, ydoc, fragmentKey]);

  // Four triggers, because four different things move a comment: the user
  // types (editor update — which is also how a REMOTE edit arrives, since
  // y-prosemirror applies one as an ordinary transaction), the window resizes,
  // fonts and images land after first paint (ResizeObserver on the sheet), and
  // the thread list itself changes (`threads` in the deps).
  useEffect(() => {
    // Both guards, and they are not the same guard: `viewDom` answers "is there
    // a mounted view to measure against", while `!editor` is what lets the
    // subscription below be attached and detached safely.
    if (!editor) return;
    const dom = viewDom(editor);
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
  }, [editor, measure, threads]);

  // The library's own hook, not a hand-rolled map: it dedupes by user id,
  // orders online participants first and adds the group entries, which is what
  // the @-menu inside a thread expects.
  const mentionUsers = useMentionUsers(participants as Parameters<typeof useMentionUsers>[0]);

  const placements = useMemo(() => {
    const out = new Map<string, Placement>();
    for (const { thread, sectionId, anchor } of threads) {
      const anchoredTop = measurement.anchored.get(thread.id);
      if (anchoredTop !== undefined) {
        out.set(thread.id, { kind: 'anchored', top: anchoredTop });
        continue;
      }
      if (measurement.orphaned.has(thread.id)) {
        out.set(thread.id, { kind: 'orphaned' });
        continue;
      }
      // An anchor that has not resolved YET (the body has not synced, the
      // editor has not painted) is not a section comment, and falling through
      // to the heading would move the card to a different sentence for a frame
      // and then move it back.
      if (!anchor) {
        const headingTop = measurement.headings.get(sectionId);
        if (headingTop !== undefined) {
          out.set(thread.id, { kind: 'sectioned', top: headingTop });
          continue;
        }
      }
      out.set(thread.id, { kind: 'unplaced' });
    }
    return out;
  }, [threads, measurement]);

  // WS-J lane B: the card's "Ask agent" and its composer reply box (dictation,
  // `/resolve`, `/agent`, `/assign`). `renderReply` reaches the nested replies
  // too; `/resolve` from any of them resolves the thread.
  const laneBActions = useCallback((thread: CommentThread, sectionId: string, quote: string | undefined) => {
    const ask: CommentAsk = {
      commentId: thread.id, sectionId, author: thread.displayName, text: thread.text,
      ...(quote?.trim() ? { quote: quote.trim() } : {}),
    };
    if (onReplyRequest) {
      return {
        ...(onAskAgent ? { onAskAgent: () => onAskAgent(ask) } : {}),
        replyingToId: replyingTo?.threadId === thread.id ? replyingTo.commentId : null,
        onReplyRequest: ({ commentId, author }: { commentId: string; author: string }) => onReplyRequest({
          commentId,
          threadId: thread.id,
          author,
          ...(ask.quote ? { quote: ask.quote } : {}),
          mentionUsers,
          submit: (text: string) => onReply(sectionId, text, commentId),
          ...(!thread.resolved ? { resolve: () => onResolveThread(sectionId, thread.id) } : {}),
          ...(onAskAgent ? { askAgent: (instruction: string) => onAskAgent(ask, instruction) } : {}),
          assign: (user: MentionUser) => onReply(sectionId, `Assigned to @${user.displayName}`, commentId),
        }),
      };
    }
    return {
      ...(onAskAgent ? { onAskAgent: () => onAskAgent(ask) } : {}),
      renderReply: ({ submit, close }: { submit: (text: string) => void; close: () => void }) => (
        <CommentReplyField
          mentionUsers={mentionUsers}
          submit={submit}
          close={close}
          {...(!thread.resolved ? { onResolve: () => onResolveThread(sectionId, thread.id) } : {})}
          {...(onAskAgent ? { onAskAgent: (instruction: string) => onAskAgent(ask, instruction) } : {})}
          onAssign={(user) => onReply(sectionId, `Assigned to @${user.displayName}`, thread.id)}
          data-testid={`comment-reply-${thread.id}`}
        />
      ),
    };
  }, [mentionUsers, onAskAgent, onReply, onResolveThread, onReplyRequest, replyingTo]);

  const items = useMemo(() => {
    // The bottom of everything that HAS a position, so the unplaced and the
    // orphaned queue below them instead of colliding with the first paragraph.
    //
    // Measured against every heading on the page as well as against the placed
    // threads, not just the latter: a document whose only comment is unplaced
    // has no placed threads at all, and stacking from 24 would drop that card
    // beside the title — which reads as a claim that the comment is about the
    // opening line.
    let stackTop = ORPHAN_TOP;
    for (const top of measurement.headings.values()) stackTop = Math.max(stackTop, top);
    for (const placement of placements.values()) {
      if (placement.kind === 'anchored' || placement.kind === 'sectioned') {
        stackTop = Math.max(stackTop, placement.top);
      }
    }

    const out: GutterItem[] = [];
    for (const { thread, sectionId, anchor } of threads) {
      const placement = placements.get(thread.id) ?? { kind: 'unplaced' as const };
      const context = threadContext(thread, sectionId, anchor, placement, measurement.quotes.get(thread.id));
      const card = (
        <CommentThreadNode
          comment={thread}
          {...(context ? { context } : {})}
          depth={0}
          mentionUsers={mentionUsers}
          onReply={(parentId, text) => onReply(sectionId, text, parentId)}
          onResolveThread={(commentId) => onResolveThread(sectionId, commentId)}
          onUnresolveThread={(commentId) => onUnresolveThread(sectionId, commentId)}
          {...laneBActions(thread, sectionId, context?.kind === 'quote' || context?.kind === 'removed' ? context.text : anchor?.quote)}
        />
      );

      out.push({
        id: thread.id,
        // The gutter is shared with the suggestion cards, and the toolbar's
        // toggle names what it is hiding by tallying these. Unlabelled would
        // read as a comment anyway, but relying on that is how the next
        // producer gets miscounted.
        kind: 'comment',
        top: placement.kind === 'anchored' || placement.kind === 'sectioned'
          ? placement.top
          : stackTop,
        // Also while the dock is writing a reply to it: the card being answered.
        active: focusedId === thread.id || replyingTo?.threadId === thread.id,
        // An orphan says so in its own quote header ("Original text was
        // removed" over the stored snapshot) — see `threadContext`.
        content: card,
      });
    }
    return out;
  }, [threads, placements, measurement, focusedId, replyingTo, mentionUsers, onReply, onResolveThread, onUnresolveThread, laneBActions]);

  const highlights = useMemo(() => {
    const out: CommentHighlightRef[] = [];
    for (const { thread, anchor } of threads) {
      if (!anchor) continue;
      // Only what actually resolved. Handing `CommentHighlight` an orphan is
      // harmless — it resolves it again and paints nothing — but sending it
      // keeps the two halves disagreeing about which threads are on the page.
      if (placements.get(thread.id)?.kind !== 'anchored') continue;
      out.push({
        id: thread.id,
        anchor,
        // `active` outranks `resolved`: the mark the reader is looking at has
        // to be findable from across the page, and a resolved thread they
        // deliberately opened is still the one they are in.
        state: focusedId === thread.id || hoveredId === thread.id || replyingTo?.threadId === thread.id ? 'active' : thread.resolved ? 'resolved' : 'open',
      });
    }
    return out;
  }, [threads, placements, focusedId, hoveredId, replyingTo]);

  const ghosts = useMemo(() => {
    const out: CommentGhostThread[] = [];
    for (const { thread, anchor } of threads) {
      // A ghost opens FROM a painted mark, so a thread with no mark has no
      // ghost. Unanchored threads stay gutter-only, which is the truth: there
      // is no place in the prose to put them.
      if (!anchor || placements.get(thread.id)?.kind !== 'anchored') continue;
      out.push({
        id: thread.id,
        author: thread.displayName,
        text: thread.text,
        replyCount: thread.replies.length,
        color: thread.color,
        timestamp: thread.timestamp,
        quote: anchor.quote,
        ...(thread.resolved !== undefined ? { resolved: thread.resolved } : {}),
      });
    }
    return out;
  }, [threads, placements]);

  const askAgent = useCallback((threadId: string): boolean => {
    if (!onAskAgent) return false;
    const entry = threads.find(({ thread }) => thread.id === threadId);
    if (!entry || entry.thread.resolved) return false;
    const quote = measurement.quotes.get(threadId) ?? entry.anchor?.quote;
    onAskAgent({
      commentId: entry.thread.id, sectionId: entry.sectionId, author: entry.thread.displayName, text: entry.thread.text,
      ...(quote?.trim() ? { quote: quote.trim() } : {}),
    });
    return true;
  }, [onAskAgent, threads, measurement]);

  return { items, highlights, ghosts, askAgent };
}
