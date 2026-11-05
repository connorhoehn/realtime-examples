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

import {
  IconButton,
  Inline,
  SectionLabel,
  Stack,
  Tooltip,
} from '@connorhoehn/ui-components/shared';
import { NodePalette } from '@connorhoehn/ui-components/pipelines';
import type { NodeType } from '../../../types/pipeline';

/** Where the open/closed choice is remembered between sessions. */
const STORAGE_KEY = 'pipelines.paletteOpen';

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
      <Stack
        align="center"
        gap="sm"
        className="box-border w-11 shrink-0 border-r border-border bg-surface-panel py-2.5"
        data-testid="palette-rail-collapsed"
      >
        <Tooltip content="Show the node palette — or double-click the canvas to insert" placement="right">
          <IconButton
            icon="+"
            onClick={toggle}
            aria-label="Show node palette"
            aria-expanded={false}
            data-testid="palette-rail-open"
          />
        </Tooltip>
        {/* `SectionLabel` doesn't forward `aria-hidden` — it only ever
            passes through `className`/`data-testid`/`children` — so the
            decorative-text hint from assistive tech needs a wrapper. */}
        <span aria-hidden="true">
          <SectionLabel className="select-none text-text-secondary [writing-mode:vertical-rl]">
            Nodes
          </SectionLabel>
        </span>
      </Stack>
    );
  }

  return (
    <Stack gap="none" className="min-h-0" data-testid="palette-rail-expanded">
      <Inline justify="end" className="bg-surface-panel px-1.5 pt-1.5">
        <Tooltip content="Hide the node palette" placement="left">
          <IconButton
            icon="⟨"
            size="sm"
            onClick={toggle}
            aria-label="Hide node palette"
            aria-expanded
            data-testid="palette-rail-close"
          />
        </Tooltip>
      </Inline>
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
    </Stack>
  );
}
