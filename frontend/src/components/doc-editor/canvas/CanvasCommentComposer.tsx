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

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import type * as Y from 'yjs';
import { Button, InlinePopover, Textarea } from '@connorhoehn/ui-components';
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
  /** Writes the comment. The anchor is what makes it land on the sentence. */
  onSubmit: (text: string, anchor: CanvasAnchor) => void;
}

export default function CanvasCommentComposer({
  editor,
  ydoc,
  fragmentKey,
  editable,
  onSubmit,
}: CanvasCommentComposerProps) {
  // On a wrapper, not on the Button: `Button` is a plain function component
  // that spreads its rest props onto a `<button>`, and its prop type does not
  // carry `ref`. InlinePopover only needs an element to measure against, and
  // an inline-flex span is exactly the button's box.
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  // The snapshot. Held rather than recomputed on submit — see the header.
  const [anchor, setAnchor] = useState<CanvasAnchor | null>(null);
  // True while the editor reports a selection that covers actual characters.
  const [hasSelection, setHasSelection] = useState(false);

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
      const { from, to } = editor.state.selection;
      // Not `from !== to`: a selection can span two ProseMirror positions and
      // still contain no characters (the gap between two blocks, a lone inline
      // atom). `plainRangeFromPm` is the same check the anchor itself uses, so
      // the button cannot be enabled for something `createAnchor` would refuse.
      setHasSelection(plainRangeFromPm(editor.state.doc, from, to) !== null);
    };
    sync();
    editor.on('selectionUpdate', sync);
    editor.on('transaction', sync);
    return () => {
      editor.off('selectionUpdate', sync);
      editor.off('transaction', sync);
    };
  }, [editor]);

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

  if (!editable) return null;

  return (
    <>
      <span ref={triggerRef} className="inline-flex">
        <Button
          size="sm"
          variant="ghost"
          onClick={start}
          disabled={!hasSelection}
          // The precondition, said out loud: a disabled button with no
          // explanation reads as broken rather than as "select something
          // first".
          title={hasSelection ? 'Comment on the selected text' : 'Select some text to comment on it'}
          data-testid="canvas-comment-selection"
        >
          Comment
        </Button>
      </span>

      <InlinePopover
        trigger={triggerRef}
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
