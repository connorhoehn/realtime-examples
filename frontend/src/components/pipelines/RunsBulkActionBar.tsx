// frontend/src/components/pipelines/RunsBulkActionBar.tsx
//
// Bulk action bar for the run-history table (/pipelines/:pipelineId/runs).
//
// TWO THINGS CHANGED HERE ON 2026-09-08, both because a control was lying:
//
//  1. DELETE IS GONE. There is no server-side run-delete endpoint, so the old
//     handler pruned the localStorage write-through cache and spliced the row
//     out of React state — behind a dialog that said "This cannot be undone."
//     It could: the runs come straight back from `listPipelineRuns()` on the
//     next reload. Verified in the browser (3 runs -> delete 1 -> 2 rows ->
//     reload -> 3 rows, and zero DELETE requests on the wire). A button that
//     appears to destroy data and does not is worse than no button, so it is
//     removed until `DELETE /api/pipelines/:pipelineId/runs/:runId` exists.
//
//  2. COMPARE MOVED HERE. Compare used to be armed by a SECOND checkbox per
//     row that was rendered `opacity: 0; pointer-events: none; tabIndex={-1}`
//     — reachable by neither mouse nor keyboard — so the "⇄ Compare (0/2)"
//     button on the page header could never leave its disabled state. Compare
//     now runs off the same visible selection checkboxes as every other bulk
//     action, and is enabled at exactly two.
//
// Rebuilt on ui-components primitives (Button / SectionLabel) and Tailwind
// design tokens; it was previously hand-rolled <button>s with inline styles.

import { Button, SectionLabel } from '@connorhoehn/ui-components/shared';

export interface RunsBulkActionBarProps {
  selectionCount: number;
  onExport: () => void;
  /** Open the two selected runs side by side. Only called at exactly 2. */
  onCompare: () => void;
  onClear: () => void;
}

export default function RunsBulkActionBar({
  selectionCount,
  onExport,
  onCompare,
  onClear,
}: RunsBulkActionBarProps) {
  const canCompare = selectionCount === 2;

  return (
    <div
      data-testid="runs-bulk-toolbar"
      className="flex min-h-10 flex-wrap items-center gap-2 rounded-md border border-border bg-surface-inset px-3 py-2"
    >
      <SectionLabel data-testid="runs-bulk-count">{selectionCount} selected</SectionLabel>

      <Button
        data-testid="runs-bulk-compare"
        size="sm"
        variant="secondary"
        disabled={!canCompare}
        onClick={onCompare}
        title={canCompare ? 'Compare the two selected runs' : 'Select exactly two runs to compare'}
      >
        ⇄ Compare
      </Button>

      <Button data-testid="runs-bulk-export" size="sm" variant="secondary" onClick={onExport}>
        Export JSON
      </Button>

      <Button
        data-testid="runs-bulk-clear"
        size="sm"
        variant="ghost"
        onClick={onClear}
        className="ml-auto"
      >
        Clear selection
      </Button>
    </div>
  );
}
