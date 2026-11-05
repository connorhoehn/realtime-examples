// frontend/src/components/doc-editor/canvas/CanvasCommentComposer.tsx
//
// Commenting on a SELECTION — the write half of comment anchors.
//
// Everything downstream of this file was already built and unreachable:
// `anchors.ts` could encode a range, `CommentHighlight` could paint one, the
// gutter could position from one. Nothing could MAKE one, because there was no
// affordance that turned "these words" into a stored position. This is it.
//
// ## The anchor is taken at CLICK time, not at submit time
//
// The obvious shape — open a box, let the user type, read the selection when
// they press Comment — loses the selection on the way. Opening the composer
// moves focus into a textarea, and by the time the user has typed a sentence
// the thing they had highlighted is no longer what the editor reports.
//
// So the click snapshots the anchor and the composer carries it. This costs
// nothing precisely because an anchor is a RELATIVE position: it is not a pair
// of numbers that go stale while the box is open, it is a pair of character
// identities. The user can keep editing the document with the composer open —
// even delete a paragraph above their selection — and the anchor still points
// at the words they picked.
//
// ## Why the button, not a bubble menu
//
// A floating bubble over the selection is the fancier answer and it needs its
// own positioning, its own dismissal rules and its own collision handling with
// the toolbar. This sits in the toolbar with everything else that acts on the
// document, is reachable from the keyboard for free, and states its
// precondition by being disabled: no selection, no comment.

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Editor } from '@tiptap/react';
import type * as Y from 'yjs';
import { Button, IconButton, InlinePopover, Textarea } from '@connorhoehn/ui-components/shared';
import { useDocumentToolbarSize } from '@connorhoehn/ui-components/doc-editor';
import {
  createAnchor,
  plainRangeFromPm,
  type CanvasAnchor,
} from '@connorhoehn/realtime-modules/adapters/tiptap';

export interface CanvasCommentComposerProps {
  /** The live editor from `onEditorReady`. Null until it exists. */
  editor: Editor | null;
  /** The document's Y.Doc — the one the editor is bound to. */
  ydoc: Y.Doc;
  /** The Y root the page renders (`CANVAS_BODY_KEY`). */
  fragmentKey: string;
  /** False in a read-only page: a reader may not start a thread. */
  editable: boolean;
  /**
   * May this reader leave a comment? Defaults to `editable`.
   *
   * Separate because commenting is not editing: a reviewer works on a page
   * they must not change, and that is the whole point of them being there.
   */
  canComment?: boolean;
  /**
   * Render the toolbar button. False when mounted OUTSIDE a toolbar — in
   * read-only review, where no toolbar exists and the margin affordance
   * beside the selection is the only way in.
   */
  showInlineTrigger?: boolean;
  /** Writes the comment. The anchor is what makes it land on the sentence. */
  onSubmit: (text: string, anchor: CanvasAnchor) => void;
}

export default function CanvasCommentComposer({
  editor,
  ydoc,
  fragmentKey,
  editable,
  canComment,
  showInlineTrigger = true,
  onSubmit,
}: CanvasCommentComposerProps) {
  // On a wrapper, not on the Button: `Button` is a plain function component
  // that spreads its rest props onto a `<button>`, and its prop type does not
  // carry `ref`. InlinePopover only needs an element to measure against, and
  // an inline-flex span is exactly the button's box.
  const toolbarSize = useDocumentToolbarSize();
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  // The snapshot. Held rather than recomputed on submit — see the header.
  const [anchor, setAnchor] = useState<CanvasAnchor | null>(null);
  // True while the editor reports a selection that covers actual characters.
  const [hasSelection, setHasSelection] = useState(false);
  // Where the selection is on screen, so the margin affordance can sit beside
  // it. Null whenever there is nothing selected to sit beside.
  const [selectionAt, setSelectionAt] = useState<{ top: number; left: number } | null>(null);
  // The popover anchors to whichever trigger is on screen. On a wrapper, not
  // on the IconButton, for the same reason as `triggerRef` above: it is a
  // plain function component that does not carry `ref` in its prop type.
  const marginRef = useRef<HTMLSpanElement | null>(null);

  // ProseMirror does not re-render React when the selection moves, so the
  // button's enabled state has to be driven from the editor's own events.
  // `transaction` as well as `selectionUpdate`: a remote edit can shrink the
  // selection to nothing without the local user touching anything.
  useEffect(() => {
    if (!editor) {
      setHasSelection(false);
      return;
    }
    const sync = () => {
      // Frozen while the composer is open, and this is load-bearing.
      //
      // Clicking the margin button moves focus and COLLAPSES the DOM
      // selection. The measurement below then reads a zero-size rect, clears
      // `selectionAt`, and unmounts the very button InlinePopover anchors to —
      // which computes its position once, finds a null ref, and renders
      // nothing. The composer opened and was invisible.
      if (openRef.current) return;
      const { from, to } = editor.state.selection;
      // Not `from !== to`: a selection can span two ProseMirror positions and
      // still contain no characters (the gap between two blocks, a lone inline
      // atom). `plainRangeFromPm` is the same check the anchor itself uses, so
      // the button cannot be enabled for something `createAnchor` would refuse.
      const selectable = plainRangeFromPm(editor.state.doc, from, to) !== null;
      setHasSelection(selectable);

      // The margin affordance's position. Measured from the live DOM
      // selection rather than from ProseMirror coordinates, because what it
      // has to line up with is the highlighted TEXT the reader can see.
      if (!selectable) {
        setSelectionAt(null);
        return;
      }
      const domSel = typeof window !== 'undefined' ? window.getSelection() : null;
      const range = domSel && domSel.rangeCount > 0 ? domSel.getRangeAt(0) : null;
      const rect = range?.getBoundingClientRect();
      const page = editor.view.dom.closest('.doc-page');
      const pageRect = page?.getBoundingClientRect();
      if (!rect || !pageRect || (rect.top === 0 && rect.height === 0)) {
        setSelectionAt(null);
        return;
      }
      setSelectionAt({ top: rect.top, left: pageRect.right + 12 });
    };
    sync();
    editor.on('selectionUpdate', sync);
    editor.on('transaction', sync);
    return () => {
      editor.off('selectionUpdate', sync);
      editor.off('transaction', sync);
    };
  }, [editor]);

  // Read inside `sync`, which is registered on the editor once and would
  // otherwise close over the first value of `open` forever.
  const openRef = useRef(false);
  useEffect(() => { openRef.current = open; }, [open]);

  const close = useCallback(() => {
    setOpen(false);
    setText('');
    setAnchor(null);
  }, []);

  const start = useCallback(() => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    const range = plainRangeFromPm(editor.state.doc, from, to);
    if (!range) return;
    try {
      setAnchor(createAnchor(ydoc, fragmentKey, range.from, range.to));
    } catch {
      // `createAnchor` throws on a range it cannot place — an offset outside
      // the document, or one that lands between text runs. The honest response
      // is to not open a composer that could only produce a broken comment.
      return;
    }
    setText('');
    setOpen(true);
  }, [editor, ydoc, fragmentKey]);

  const submit = useCallback(() => {
    const trimmed = text.trim();
    if (!trimmed || !anchor) return;
    onSubmit(trimmed, anchor);
    close();
  }, [text, anchor, onSubmit, close]);

  // Commenting is not editing. Review mode makes the page read-only, and
  // hanging the comment affordance off `editable` made the one mode named for
  // reviewing the only mode you could not leave a remark in.
  if (!(canComment ?? editable)) return null;

  // The precondition, said out loud: a disabled button with no explanation
  // reads as broken rather than as "select something first".
  const hint = hasSelection ? 'Comment on the selected text' : 'Select some text to comment on it';

  return (
    <>
      {showInlineTrigger && (
      <span ref={triggerRef} className="inline-flex">
        {/* The bar this sits in keeps one row at every width, and tells its
            `actions` how much room there is. Labelled when the bar is wide;
            an icon beside the presence avatars otherwise — the labelled
            button was what pushed the toolbar onto a third row at 1280px. */}
        {toolbarSize === 'wide' ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={start}
            disabled={!hasSelection}
            title={hint}
            data-testid="canvas-comment-selection"
          >
            Comment
          </Button>
        ) : (
          <IconButton
            size="sm"
            variant="ghost"
            onClick={start}
            disabled={!hasSelection}
            title={hint}
            aria-label="Comment"
            data-testid="canvas-comment-selection"
          >
            <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" strokeLinejoin="round" />
            </svg>
          </IconButton>
        )}
      </span>
      )}

      {/* The margin affordance.
          A disabled button in the toolbar reading "Select some text to
          comment" is a hint, not an invitation — it sits far from the words
          being read and looks broken until it is not. Every document editor
          worth imitating puts a comment button in the margin, level with the
          selection, the moment you make one. Same handler, same composer;
          only the place it is offered changes. */}
      {/* Stays mounted while the composer is open: the button that opens a
          popover cannot be the button that disappears when it opens. */}
      {hasSelection && selectionAt && (
        <span
          ref={marginRef}
          className="fixed top-[var(--pos-top)] left-[var(--pos-left)] z-30 inline-flex"
          style={{ '--pos-top': `${selectionAt.top}px`, '--pos-left': `${selectionAt.left}px` } as CSSProperties}
        >
          <IconButton
            onMouseDown={(e) => { e.preventDefault(); }}
            onClick={start}
            title="Comment on the selected text"
            aria-label="Comment on the selected text"
            aria-expanded={open}
            data-testid="canvas-comment-margin-button"
            variant="ghost"
            className="h-8 w-8 rounded-full border border-border bg-surface shadow-md hover:bg-surface-hover"
            icon={(
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path
                  d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11.5H2.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          />
        </span>
      )}

      <InlinePopover
        trigger={showInlineTrigger ? triggerRef : marginRef}
        open={open}
        onClose={close}
        placement="bottom-end"
        className="w-80 p-0"
        aria-label="New comment"
        data-testid="canvas-comment-composer"
      >
        <div className="flex flex-col gap-2 p-3">
          {/* The words being commented on. Without them the composer is a box
              with no subject — and the user has by now lost the visual
              selection to the popover's focus move. */}
          {anchor?.quote && (
            <div
              className="border-l-2 border-border pl-2 text-[11px] italic text-text-tertiary line-clamp-3"
              data-testid="canvas-comment-quote"
            >
              {anchor.quote}
            </div>
          )}
          <Textarea
            autoFocus
            autoResize
            minRows={3}
            maxRows={8}
            value={text}
            placeholder="Add a comment…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Enter inserts a newline; the modifier submits. A bare Enter
              // that posted would make a two-sentence comment impossible.
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                submit();
              }
            }}
            data-testid="canvas-comment-input"
          />
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={submit}
              disabled={!text.trim()}
              data-testid="canvas-comment-submit"
            >
              Comment
            </Button>
          </div>
        </div>
      </InlinePopover>
    </>
  );
}
