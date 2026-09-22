// frontend/src/components/pipelines/canvas/PaletteRail.tsx
//
// Owns whether the node palette is docked open or collapsed to a strip.
//
// The palette is ~220px of the editor, permanently, listing all 37 node types
// whether or not any of them relate to the pipeline on screen — a document
// review pipeline is offered Crop, Resize, Sharpen and Watermark. Together with
// the 350px config rail it left the canvas as the SMALLEST panel on the page:
// 704px at a 1600px window, 204px once the window narrows. The canvas is the
// thing you opened the page to look at.
//
// It is also an authoring tool on a surface that is mostly not used for
// authoring any more. Agents write these definitions; a person opening one is
// reading it. So the palette starts collapsed and opens when asked, and the
// choice is remembered.
//
// Collapsing costs nothing in reach: a node can still be inserted by
// double-clicking the canvas (QuickInsertPopover) or by pressing 1–9
// (QuickInsertLayer), both of which stay live while the rail is shut.

import { useCallback, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';

import { NodePalette } from '@connorhoehn/ui-components/pipelines';
import type { NodeType } from '../../../types/pipeline';
import { colors } from '../../../constants/styles';

/** Where the open/closed choice is remembered between sessions. */
const STORAGE_KEY = 'pipelines.paletteOpen';

const expandedColumnStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
};

const railStyle: CSSProperties = {
  width: 44,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 10,
  padding: '10px 0',
  borderRight: `1px solid ${colors.border}`,
  background: colors.surfacePanel,
  boxSizing: 'border-box',
};

const railButtonStyle: CSSProperties = {
  width: 30,
  height: 30,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: `1px solid ${colors.border}`,
  borderRadius: 6,
  background: colors.surface,
  color: colors.textSecondary,
  cursor: 'pointer',
  padding: 0,
  font: 'inherit',
  fontSize: 15,
  lineHeight: 1,
};

const railHintStyle: CSSProperties = {
  writingMode: 'vertical-rl',
  fontSize: 10,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: colors.textTertiaryStrong,
  userSelect: 'none',
};

const closeRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  padding: '6px 6px 0',
  background: colors.surfacePanel,
};

const closeButtonStyle: CSSProperties = {
  ...railButtonStyle,
  width: 24,
  height: 24,
  fontSize: 13,
};

/**
 * The remembered choice, or null when there is none.
 *
 * `null` matters: an explicit "I closed it" and "I have never touched it" are
 * different, and only the second should be overridden for an empty pipeline.
 */
function readStoredOpen(): boolean | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === null ? null : raw === 'true';
  } catch {
    // Private browsing, or storage disabled. Not worth failing the editor over.
    return null;
  }
}

export interface PaletteRailProps {
  /**
   * Whether the pipeline on screen has no steps at all.
   *
   * Only consulted when the person has never opened or closed the palette
   * themselves; an explicit choice is always kept.
   */
  isEmptyPipeline?: boolean;
  /** Types that already exist once and cannot be added again (e.g. Trigger). */
  disabledTypes?: NodeType[];
  /**
   * The kinds in the pipeline on screen. The palette's pinned section is
   * computed from these rather than from a global recently-used list, which is
   * what made a document pipeline offer Crop and Resize.
   */
  contextTypes?: readonly string[];
  /**
   * Step kinds the server registered. Without these the palette lists only the
   * library's own types — which is why a document pipeline was offered image
   * nodes and none of its own steps.
   */
  serverKinds?: readonly string[];
  /** Notified after a toggle so the canvas can re-fit to the width it now has. */
  onToggle?: (open: boolean) => void;
}

/**
 * The node palette, collapsible to a strip.
 *
 * Open, this is exactly the palette as before. Collapsed, it is a 44px strip
 * with the button that opens it again — 176px handed back to the canvas.
 */
export default function PaletteRail({
  disabledTypes,
  contextTypes,
  serverKinds,
  onToggle,
  isEmptyPipeline,
}: PaletteRailProps) {
  /**
   * Collapsed by default, because a person opening an existing pipeline is
   * reading it — except on an EMPTY one, where the palette is the only thing
   * that can help. A blank pipeline says "must have exactly one Trigger node"
   * in the rail and hid the one place to get a trigger from, which is a
   * strange way to greet someone who has just made one.
   *
   * An explicit choice still wins: this only applies when nothing is stored.
   */
  const [open, setOpen] = useState<boolean>(() => {
    const stored = readStoredOpen();
    if (stored !== null) return stored;
    return isEmptyPipeline === true;
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(open));
    } catch {
      // Same as above — the editor works fine, it just forgets the choice.
    }
  }, [open]);

  const toggle = useCallback(() => {
    setOpen((prev) => {
      onToggle?.(!prev);
      return !prev;
    });
  }, [onToggle]);

  if (!open) {
    return (
      <div style={railStyle} data-testid="palette-rail-collapsed">
        <button
          type="button"
          style={railButtonStyle}
          onClick={toggle}
          title="Show the node palette — or double-click the canvas to insert"
          aria-label="Show node palette"
          aria-expanded={false}
          data-testid="palette-rail-open"
        >
          +
        </button>
        <span style={railHintStyle} aria-hidden="true">
          Nodes
        </span>
      </div>
    );
  }

  return (
    <div
      style={expandedColumnStyle}
      data-testid="palette-rail-expanded"
    >
      <div style={closeRowStyle}>
        <button
          type="button"
          style={closeButtonStyle}
          onClick={toggle}
          title="Hide the node palette"
          aria-label="Hide node palette"
          aria-expanded
          data-testid="palette-rail-close"
        >
          ⟨
        </button>
      </div>
      {/* The library's `NodeType` is its own 30-odd union and does not know the
          agent-loop kinds this deployment registers (`deck`, `meeting:create`,
          `agenda:write`) — they reach the palette through `serverKinds`, which
          is typed `string[]` precisely because a host's kinds are not the
          library's. The cast is that boundary, not a workaround: widening the
          library union is a library change. */}
      <NodePalette
        disabledTypes={disabledTypes as unknown as Parameters<typeof NodePalette>[0]['disabledTypes']}
        contextTypes={contextTypes}
        serverKinds={serverKinds}
      />
    </div>
  );
}
