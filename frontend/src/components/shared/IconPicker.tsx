// frontend/src/components/shared/IconPicker.tsx
//
// Thin re-export of ui-components' `IconPicker`. This file used to
// hand-roll the trigger button + emoji-grid popover (outside-click
// handling, curated 48-emoji grid, custom-entry row) — but the library
// ships the exact same composite already: same `{value, onChange, curated}`
// props, same curated default set, and the same `data-testid`s
// (`icon-picker-trigger` / `icon-picker-popover` / `icon-picker-custom-input`)
// this app's callers rely on. Per the repo CLAUDE.md frontend rule (no
// hand-rolled HTML/CSS when a matching ui-components primitive exists),
// this now just re-exports it rather than re-implementing the same popover
// with InlineMenu/IconButton/Grid.
export { IconPicker as default, type IconPickerProps } from '@connorhoehn/ui-components/shared';

// Preserved for existing curated-list callers — identical to the ordering
// baked into the library component's internal default.
export const DEFAULT_PIPELINE_ICONS: string[] = [
  '🔀', '🔁', '🔄', '⚙️', '🛠', '🧰', '🔧', '⚡',
  '🧠', '💡', '📊', '📈', '📉', '📋', '📝', '📄',
  '✉️', '💬', '📨', '📤', '📥', '🔔', '📢', '📡',
  '🚀', '🎯', '🎨', '🧪', '🔬', '🔭', '🧭', '🗺',
  '🗂', '📁', '🗃', '🗄', '💾', '🔒', '🔑', '🛡',
  '🌐', '🔗', '🔀', '⏩', '⏱', '🔍', '📌', '🏷',
];
