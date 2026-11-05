// frontend/src/components/shared/ShortcutsHelp.tsx
//
// This app's keyboard bindings, handed to ui-components' `ShortcutsHelp`
// overlay. Opens when the user presses `?` (shift+/) anywhere outside a text
// input. Sections mirror the shortcut map in PIPELINES_PLAN.md §18.13.
//
// The overlay used to be a second copy of the library's, kept only because
// the library's rows were baked in: they are THAT library's shortcuts, which
// are not these ones (its "List view" section documents different keys than
// PipelinesListPage implements, and it has no call/transcribe rows at all),
// so adopting it would have told users the wrong thing about their own
// keyboard. `sections` (2.352.0) takes the host's bindings, so all that is
// left here is the bindings themselves.

import {
  ShortcutsHelp as ShortcutsHelpOverlay,
  type ShortcutsHelpSection,
} from '@connorhoehn/ui-components/shared';

export interface ShortcutsHelpProps {
  open: boolean;
  onClose: () => void;
}

// Note: `⌘/Ctrl` shorthand follows the plan document — macOS users read the
// ⌘ side, Windows/Linux read the Ctrl side. We display the raw shorthand
// here; refining per platform is a follow-up.
const SECTIONS: ShortcutsHelpSection[] = [
  {
    title: 'Global',
    rows: [
      { keys: '⌘/Ctrl + K', action: 'Command palette (placeholder)' },
      { keys: '?',          action: 'Show shortcut help' },
      { keys: 'g p',        action: 'Go to Pipelines' },
      // ⌘C is Copy and ⌘I is italic, so the call/transcribe controls take
      // the shifted forms; plain ⌘I also works anywhere the caret is NOT
      // in a text surface. See components/call/toolbarShortcuts.ts.
      { keys: '⌘/Ctrl + Shift + C',        action: 'Start a call (opens the people picker)' },
      { keys: '⌘/Ctrl + I',                action: 'Transcribe — outside a text editor' },
      { keys: '⌘/Ctrl + Shift + I',        action: 'Transcribe — works inside an editor too' },
    ],
  },
  {
    title: 'List view (/pipelines)',
    rows: [
      { keys: '⌘/Ctrl + N',       action: 'New pipeline' },
      { keys: '/',                action: 'Focus search' },
      { keys: 'Enter',            action: 'Open focused pipeline in editor' },
      { keys: 'R',                action: 'Run focused pipeline (if published)' },
    ],
  },
  {
    title: 'Editor (/pipelines/:id)',
    rows: [
      { keys: '⌘/Ctrl + S',              action: 'Save now' },
      { keys: '⌘/Ctrl + Enter',          action: 'Run (if published)' },
      { keys: '⌘/Ctrl + .',              action: 'Cancel running' },
      { keys: '⌘/Ctrl + Shift + P',      action: 'Publish' },
      { keys: '⌘/Ctrl + Z  /  ⌘/Ctrl + Shift + Z', action: 'Undo / Redo' },
      { keys: '⌘/Ctrl + C / X / V / D',  action: 'Copy / Cut / Paste / Duplicate' },
      { keys: '⌘/Ctrl + A',              action: 'Select all nodes' },
      { keys: '⌘/Ctrl + F',              action: 'Focus palette search' },
      { keys: 'Backspace / Delete',      action: 'Delete selection' },
      { keys: '1 – 8',                   action: 'Insert node type by palette order' },
      { keys: 'Arrow keys',              action: 'Nudge 4px' },
      { keys: 'Shift + Arrow',           action: 'Nudge 16px' },
      { keys: 'F',                       action: 'Fit view' },
      { keys: 'Shift + F',               action: 'Zoom to selection' },
      { keys: '⌘/Ctrl + 0',              action: 'Reset zoom to 1.0×' },
      { keys: 'M',                       action: 'Toggle minimap' },
      { keys: 'G',                       action: 'Toggle grid snap' },
      { keys: '⌘/Ctrl + /',              action: 'Toggle execution log' },
      { keys: 'Space + drag',            action: 'Pan canvas' },
      { keys: 'Esc',                     action: 'Deselect / close config panel / close modal' },
    ],
  },
  {
    title: 'Replay view',
    rows: [
      { keys: 'Space',            action: 'Play / pause' },
      { keys: 'j  /  ←',          action: 'Back 1 event' },
      { keys: 'k  /  →',          action: 'Forward 1 event' },
      { keys: 'Shift + J / ←',    action: 'Back 10 events' },
      { keys: 'Shift + K / →',    action: 'Forward 10 events' },
      { keys: 'Home',             action: 'Seek to start' },
      { keys: 'End',              action: 'Seek to end' },
      { keys: '0 – 9',            action: 'Seek to 0% / 10% / … / 90%' },
    ],
  },
];

export default function ShortcutsHelp({ open, onClose }: ShortcutsHelpProps) {
  return <ShortcutsHelpOverlay open={open} onClose={onClose} sections={SECTIONS} />;
}
