// frontend/src/components/shared/ShortcutsHelp.tsx
//
// Global keyboard-shortcut help overlay. Opens when the user presses `?`
// (shift+/) anywhere outside a text input. Sections mirror the shortcut map
// in PIPELINES_PLAN.md §18.13.
//
// ui-components ships its own `ShortcutsHelp` (same open/onClose shape, same
// section-list idea), but it takes no content prop — its rows are baked in
// and have drifted from this app's actual bindings (its "List view" section
// documents different shortcuts than PipelinesListPage implements, and it's
// missing the call/transcribe rows below). Swapping to it would silently
// change what users are told their keys do, so this stays local; only the
// markup is migrated onto library composites (Modal, SectionLabel, Chip,
// Stack, Button) to drop the inline styles.

import { Button, Chip, Modal, SectionLabel, Stack } from '@connorhoehn/ui-components';

export interface ShortcutsHelpProps {
  open: boolean;
  onClose: () => void;
}

interface Shortcut {
  keys: string;
  action: string;
}

interface Section {
  title: string;
  rows: Shortcut[];
}

// Note: `⌘/Ctrl` shorthand follows the plan document — macOS users read the
// ⌘ side, Windows/Linux read the Ctrl side. We display the raw shorthand
// here; refining per platform is a follow-up.
const SECTIONS: Section[] = [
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
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Keyboard shortcuts"
      maxWidth={560}
      cardClassName="flex max-h-[85vh] flex-col"
      rawChildren
    >
      <div className="mb-2.5 text-base font-semibold text-text-primary">
        Keyboard shortcuts
      </div>
      <div className="overflow-y-auto pr-1">
        <Stack gap="none">
          {SECTIONS.map((section, sectionIdx) => (
            <div
              key={section.title}
              className={
                sectionIdx === 0
                  ? undefined
                  : 'mt-4 border-t border-border-subtle pt-1.5'
              }
            >
              <SectionLabel as="div" className="mb-1.5">
                {section.title}
              </SectionLabel>
              <div>
                {section.rows.map((row, rowIdx) => (
                  <div
                    key={`${section.title}-${rowIdx}`}
                    className="flex items-baseline justify-between gap-4 py-1 text-[13px]"
                  >
                    <Chip mono size="sm" className="shrink-0 whitespace-nowrap">
                      {row.keys}
                    </Chip>
                    <span className="flex-1 text-right text-text-secondary">
                      {row.action}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </Stack>
      </div>
      <div className="mt-[18px] flex justify-end">
        <Button variant="secondary" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}
