import type { CSSProperties } from 'react';
import { Button, InlineMenu } from '@connorhoehn/ui-components/shared';

interface NodeContextMenuState {
  nodeId: string;
  x: number;
  y: number;
}

export interface CanvasContextMenuProps {
  nodeMenu: NodeContextMenuState;
  breakpoints?: Set<string>;
  showBreakpointOption: boolean;
  onFilterLog: () => void;
  onCopyNodeId: () => void;
  onDuplicate: () => void;
  onToggleBreakpoint: () => void;
  onDismiss: () => void;
}

// Plain, full-width, left-aligned row — matches the overflow-menu /
// validation-popover item look in PipelineEditorPage.tsx.
const MENU_ITEM_CLASS = 'block w-full text-left px-3 py-2 text-[13px] font-[inherit] rounded';

export default function CanvasContextMenu({
  nodeMenu,
  breakpoints,
  showBreakpointOption,
  onFilterLog,
  onCopyNodeId,
  onDuplicate,
  onToggleBreakpoint,
  onDismiss,
}: CanvasContextMenuProps) {
  const breakpointActive = breakpoints?.has(nodeMenu.nodeId);

  return (
    // Zero-size anchor pinned at the right-click point. `position: fixed`
    // is itself a valid containing block for InlineMenu's absolutely
    // positioned panel, so no extra `relative` wrapper is needed.
    <div
      data-testid="canvas-node-context-menu"
      className="fixed top-[var(--pos-top)] left-[var(--pos-left)] z-50"
      style={{ '--pos-top': `${nodeMenu.y}px`, '--pos-left': `${nodeMenu.x}px` } as CSSProperties}
    >
      <InlineMenu
        open
        onClose={onDismiss}
        placement="bottom-start"
        role="menu"
        aria-label="Node actions"
        data-testid="canvas-node-context-menu-panel"
        className="min-w-[220px] p-1"
      >
        <Button
          type="button"
          variant="ghost"
          fullWidth
          role="menuitem"
          onClick={onFilterLog}
          data-testid="ctx-filter-log"
          className={MENU_ITEM_CLASS}
        >
          🎯 Filter log to this node
        </Button>
        <Button
          type="button"
          variant="ghost"
          fullWidth
          role="menuitem"
          onClick={onCopyNodeId}
          data-testid="ctx-copy-id"
          className={MENU_ITEM_CLASS}
        >
          📋 Copy node id
        </Button>
        <Button
          type="button"
          variant="ghost"
          fullWidth
          role="menuitem"
          onClick={onDuplicate}
          data-testid="ctx-duplicate"
          className={MENU_ITEM_CLASS}
        >
          📑 Duplicate node
        </Button>
        {showBreakpointOption ? (
          <Button
            type="button"
            variant="ghost"
            fullWidth
            role="menuitem"
            onClick={onToggleBreakpoint}
            data-testid="ctx-toggle-breakpoint"
            className={breakpointActive ? `${MENU_ITEM_CLASS} text-danger-fg` : MENU_ITEM_CLASS}
          >
            {breakpointActive ? '🔴 Remove Breakpoint' : '🔴 Toggle Breakpoint'}
          </Button>
        ) : null}
      </InlineMenu>
    </div>
  );
}
