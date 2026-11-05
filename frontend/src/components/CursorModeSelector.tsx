// frontend/src/components/CursorModeSelector.tsx
//
// Four-button mode selector for switching between cursor panel views:
// Freeform / Table / Text / Canvas.
//
// Active mode button is highlighted in blue. Switching calls onModeChange,
// which triggers switchMode in useCursors (unsubscribe → clear → resubscribe).
//
// Part of Phase 07, Plan 07-04 (CURS-07).
//
// Migrated to ui-components' `SegmentedControl` — a built-in match for this
// exact active/inactive toggle-group shape — instead of hand-rolled
// style={{...}} literals (repo CLAUDE.md frontend rule).

import { SegmentedControl } from '@connorhoehn/ui-components/shared';
import type { CursorMode } from '../hooks/useCursors';

export type { CursorMode };

interface CursorModeSelectorProps {
  activeMode: CursorMode;
  onModeChange: (mode: CursorMode) => void;
}

const MODES: { mode: CursorMode; label: string }[] = [
  { mode: 'freeform', label: 'Freeform' },
  { mode: 'table', label: 'Table' },
  { mode: 'text', label: 'Text' },
  { mode: 'canvas', label: 'Canvas' },
];

export function CursorModeSelector({ activeMode, onModeChange }: CursorModeSelectorProps) {
  return (
    <div className="mb-4">
      <SegmentedControl
        aria-label="Cursor mode"
        options={MODES.map(({ mode, label }) => ({ value: mode, label }))}
        value={activeMode}
        onChange={(value) => onModeChange(value as CursorMode)}
      />
    </div>
  );
}
