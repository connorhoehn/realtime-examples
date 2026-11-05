// frontend/src/components/TextCursorEditor.tsx
//
// Contenteditable shared document.
// Broadcasts character offset (and selection range) on click/keyup via the
// cursor service (mode: 'text').
// Renders colored line cursors and semi-transparent selection highlights for
// remote cursors that have metadata.mode === 'text'.
//
// Migrated to ui-components' Card composite + Tailwind token classes (repo
// CLAUDE.md frontend rule). The contenteditable surface itself has no
// library equivalent — ui-components does not export a text-cursor overlay
// or a contenteditable primitive, and the caret/selection math below relies
// on Range measurements against real text nodes, which a `<textarea>` can't
// provide (its content isn't addressable DOM text). It stays a plain div.
// Per-cursor caret top/left/height, selection box position/size, and label
// background color are genuinely dynamic (identityToColor + live DOM
// measurement), so — following the CanvasCursorBoard/TableCursorGrid
// precedent (3a9d533e, bfa473b9) — they flow through CSS custom properties
// (`--text-cursor-*` in index.css) rather than `style={{}}` literals. The
// local "You" label is a fixed, non-dynamic value, so it's a Chip
// (tone="info", matching TableCursorGrid's local highlight).

import { useRef, useState, useCallback } from 'react';
import { Card, Chip } from '@connorhoehn/ui-components/shared';
import type { RemoteCursor, TextSelectionData } from '../hooks/useCursors';
import { identityToColor, identityToInitials } from '../utils/identity';

// ---------------------------------------------------------------------------
// Character offset helpers (TreeWalker-based)
// ---------------------------------------------------------------------------

/**
 * Returns the character offset of the selection anchor from the container's
 * start by measuring the text in a Range from the container start to the
 * anchor node/offset.
 */
function getCharOffset(container: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  try {
    const range = document.createRange();
    range.setStart(container, 0);
    range.setEnd(sel.anchorNode!, sel.anchorOffset);
    return range.toString().length;
  } catch {
    return 0;
  }
}

/**
 * Returns selection start/end offsets and selected text, or null if the
 * selection is collapsed (no text selected).
 */
function getSelectionData(container: HTMLElement): TextSelectionData | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  try {
    const range = sel.getRangeAt(0);
    const preStart = document.createRange();
    preStart.setStart(container, 0);
    preStart.setEnd(range.startContainer, range.startOffset);
    const start = preStart.toString().length;
    return {
      start,
      end: start + range.toString().length,
      text: range.toString(),
    };
  } catch {
    return null;
  }
}

/**
 * Given a character offset into the container's text content, returns the
 * {top, left, height} of a caret at that position relative to the container.
 * Falls back to {top:0, left:0, height:18} if the DOM walk fails.
 */
function getTextCoordinates(
  container: HTMLElement,
  charOffset: number
): { top: number; left: number; height: number } {
  const FALLBACK = { top: 0, left: 0, height: 18 };
  try {
    const containerRect = container.getBoundingClientRect();
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let remaining = charOffset;
    let node: Node | null;

    while ((node = walker.nextNode()) !== null) {
      const textNode = node as Text;
      const len = textNode.length;
      if (remaining <= len) {
        const range = document.createRange();
        range.setStart(textNode, remaining);
        range.setEnd(textNode, remaining);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return FALLBACK;
        return {
          top: rect.top - containerRect.top,
          left: rect.left - containerRect.left,
          height: rect.height || 18,
        };
      }
      remaining -= len;
    }
    return FALLBACK;
  } catch {
    return FALLBACK;
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface TextCursorEditorProps {
  cursors: Map<string, RemoteCursor>;
  localCursor?: RemoteCursor | null;
  onPositionChange: (
    position: number,
    selectionData: TextSelectionData | null,
    hasSelection: boolean
  ) => void;
}

// ---------------------------------------------------------------------------
// Initial placeholder text
// ---------------------------------------------------------------------------

const INITIAL_TEXT =
  'This is a shared document. Click here to set your cursor position. Select text to broadcast a selection range.';

// Container padding, in px — folded into the CSS-custom-property coordinate
// math below (matches the original inline `padding: 12`).
const CONTAINER_PADDING = 12;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TextCursorEditor({ cursors, localCursor, onPositionChange }: TextCursorEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Use state to hold the editable element so we can read it during render
  // without violating react-hooks/refs (refs cannot be read during render).
  const [editableEl, setEditableEl] = useState<HTMLDivElement | null>(null);
  const editableCallbackRef = useCallback((node: HTMLDivElement | null) => {
    setEditableEl(node);
  }, []);

  function handleInteraction() {
    const editable = editableEl;
    if (!editable) return;
    const offset = getCharOffset(editable);
    const selection = getSelectionData(editable);
    onPositionChange(offset, selection, !!selection);
  }

  // Collect text-mode cursors.
  const textCursors: Array<{ cursor: RemoteCursor; position: number; color: string; initials: string }> = [];
  const selectionCursors: Array<{ cursor: RemoteCursor; start: number; end: number; color: string }> = [];

  cursors.forEach((cursor) => {
    if ((cursor.metadata as Record<string, unknown>).mode !== 'text') return;
    const color = identityToColor(
      (cursor.metadata.displayName as string | undefined) ?? cursor.clientId
    );
    const initials = identityToInitials(
      (cursor.metadata.displayName as string | undefined) ?? cursor.clientId.slice(0, 2)
    );
    const pos = cursor.position as { position?: number };
    if (pos.position != null) {
      textCursors.push({ cursor, position: pos.position, color, initials });
    }
    const meta = cursor.metadata as { hasSelection?: boolean; selection?: TextSelectionData | null };
    if (meta.hasSelection && meta.selection) {
      selectionCursors.push({
        cursor,
        start: meta.selection.start,
        end: meta.selection.end,
        color,
      });
    }
  });

  // Render cursor lines and selections relative to the editable div.
  // We compute coordinates only when the editable element is available.
  const editable = editableEl;

  return (
    <Card
      ref={containerRef}
      padding="none"
      className="relative rounded min-h-[120px] p-3 font-mono text-sm leading-[1.6] overflow-visible"
    >
      {/* Contenteditable document */}
      <div
        ref={editableCallbackRef}
        contentEditable
        suppressContentEditableWarning
        onClick={handleInteraction}
        onKeyUp={handleInteraction}
        className="outline-none min-h-[80px] whitespace-pre-wrap break-words text-text-primary"
      >
        {INITIAL_TEXT}
      </div>

      {/* Remote cursor line overlays */}
      {editable &&
        textCursors.map(({ cursor, position, color, initials }) => {
          const coords = getTextCoordinates(editable, position);
          const cursorVars = {
            '--text-cursor-top': `${coords.top + CONTAINER_PADDING}px`,
            '--text-cursor-left': `${coords.left + CONTAINER_PADDING}px`,
            '--text-cursor-height': `${coords.height}px`,
            '--text-cursor-color': color,
          } as React.CSSProperties;
          return (
            <div key={cursor.clientId} className="pointer-events-none" style={cursorVars}>
              {/* Blinking caret line */}
              <div className="text-cursor-caret absolute z-10 pointer-events-none" />
              {/* Initials label above cursor */}
              <div className="text-cursor-label absolute z-[11] text-[10px] text-white px-[3px] py-px rounded-[2px] whitespace-nowrap pointer-events-none">
                {initials}
              </div>
            </div>
          );
        })}

      {/* Local cursor caret */}
      {editable && localCursor && (localCursor.metadata as Record<string, unknown>).mode === 'text' && (() => {
        const pos = localCursor.position as { position?: number };
        if (pos.position == null) return null;
        const coords = getTextCoordinates(editable, pos.position);
        const cursorVars = {
          '--text-cursor-top': `${coords.top + CONTAINER_PADDING}px`,
          '--text-cursor-left': `${coords.left + CONTAINER_PADDING}px`,
          '--text-cursor-height': `${coords.height}px`,
        } as React.CSSProperties;
        return (
          <div className="pointer-events-none" style={cursorVars}>
            {/* Local caret line (dashed) */}
            <div className="text-cursor-caret-local absolute z-10 pointer-events-none opacity-70" />
            {/* "You" label */}
            <Chip
              solid
              tone="info"
              size="xs"
              className="text-cursor-caret-local-label absolute z-[11] whitespace-nowrap pointer-events-none opacity-80"
            >
              You
            </Chip>
          </div>
        );
      })()}

      {/* Remote selection highlights */}
      {editable &&
        selectionCursors.map(({ cursor, start, end, color }) => {
          const startCoords = getTextCoordinates(editable, start);
          const endCoords = getTextCoordinates(editable, end);
          // Render a simple highlight box spanning from start to end.
          // For multi-line selections this is approximate (single bounding box).
          const top = Math.min(startCoords.top, endCoords.top) + CONTAINER_PADDING;
          const left = startCoords.left + CONTAINER_PADDING;
          const right = endCoords.left + CONTAINER_PADDING;
          const width = Math.max(right - left, 4);
          const height = Math.max(startCoords.height, endCoords.height);
          const selectionVars = {
            '--text-cursor-sel-top': `${top}px`,
            '--text-cursor-sel-left': `${left}px`,
            '--text-cursor-sel-width': `${width}px`,
            '--text-cursor-sel-height': `${height}px`,
            '--text-cursor-sel-color': color,
          } as React.CSSProperties;
          return (
            <div
              key={`sel-${cursor.clientId}`}
              className="text-cursor-selection absolute z-[5] pointer-events-none"
              style={selectionVars}
            />
          );
        })}
    </Card>
  );
}
