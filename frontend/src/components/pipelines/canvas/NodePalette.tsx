// frontend/src/components/pipelines/canvas/NodePalette.tsx
//
// DEPRECATED LOCAL COPY — this file is now a thin re-export from
// @connorhoehn/ui-components/pipelines. All logic (taxonomy, search, chips,
// recents, collapse, compact view) lives in ui-components.
//
// Do not add new behaviour here. File a task against ui-components instead.

export {
  NodePalette as default,
  PALETTE_ITEMS,
  recordRecentType,
} from '@connorhoehn/ui-components/pipelines';

export type { NodePaletteProps, PaletteItem } from '@connorhoehn/ui-components/pipelines';
