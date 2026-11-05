import { useCallback, useEffect } from 'react';
import type { Node } from '@xyflow/react';
import type { PipelineDefinition } from '../../../types/pipeline';
import { IconButton, Toolbar } from '@connorhoehn/ui-components/shared';
import { autoArrange } from './autoArrange';
import { measuredSizes } from './layout/useAutoLayout';
import { widthBudget } from './layout/widthBudget';

export interface CanvasToolbarProps {
  definition: PipelineDefinition | null;
  setPositions: (positions: Array<{ id: string; position: { x: number; y: number } }>) => void;
  fitView: (opts?: { padding?: number; duration?: number }) => void;
  /**
   * Live React Flow nodes, read at click time for their measured boxes. Without
   * these the layout falls back to a nominal node size and columns end up
   * either cramped or wastefully wide.
   */
  getNodes?: () => Node[];
  /**
   * Told when the graph has been rearranged and refitted.
   *
   * The canvas shows a "some steps are off-screen" notice, decided once when
   * the pipeline was framed on open. Arranging fixes exactly that condition —
   * it reshapes a long chain into something that fits — so without this the
   * notice stayed up claiming steps were hidden while every one of them was on
   * screen.
   */
  onArranged?: () => void;
  /**
   * Width of the canvas pane in CSS pixels, read at click time. The pane is the
   * smallest panel in the editor, so the arranged graph is wrapped to fit it.
   */
  getCanvasWidth?: () => number;
}

export default function CanvasToolbar({
  definition,
  setPositions,
  fitView,
  getNodes,
  getCanvasWidth,
  onArranged,
}: CanvasToolbarProps) {
  const handleFitView = useCallback(() => {
    fitView({ padding: 0.15, duration: 500 });
  }, [fitView]);

  const handleAutoArrange = useCallback(() => {
    if (!definition) return;
    const sizes = getNodes ? measuredSizes(getNodes()) : undefined;
    const positions = autoArrange(definition, {
      sizes,
      maxWidth: widthBudget(getCanvasWidth?.()),
    });
    if (positions.length === 0) return;
    setPositions(positions);
    const refit = () => {
      fitView({ padding: 0.15, duration: 500 });
      onArranged?.();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(refit);
    } else {
      refit();
    }
  }, [definition, getCanvasWidth, getNodes, setPositions, fitView, onArranged]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.shiftKey && (e.key === 'A' || e.key === 'a')) {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        handleAutoArrange();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleAutoArrange]);

  return (
    <Toolbar
      aria-label="Canvas actions"
      bordered={false}
      className="absolute top-3 right-3 z-[5] rounded-md border shadow-[0_1px_3px_rgba(0,0,0,0.06)]"
    >
      <IconButton
        aria-label="Auto-arrange"
        title="Auto-arrange (Shift+A)"
        onClick={handleAutoArrange}
        data-testid="auto-arrange-btn"
        icon={
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2 4h8M2 8h12M2 12h6"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        }
      />
      <IconButton
        aria-label="Fit view"
        title="Fit view"
        onClick={handleFitView}
        icon={
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        }
      />
    </Toolbar>
  );
}
