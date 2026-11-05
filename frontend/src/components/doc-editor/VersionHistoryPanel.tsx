// frontend/src/components/doc-editor/VersionHistoryPanel.tsx
//
// Slide-out sidebar for browsing and comparing document versions (view-only).
//
// Naming and restoring used to go through window.prompt/window.confirm. Native
// dialogs were unacceptable for real actions: they are branded with the origin
// ("localhost:15174 says"), cannot be themed, freeze the whole tab, and give a
// single line of text with no room to say what is about to change or to reject
// bad input before it is committed. Both flows are ui-components dialogs now.

import { useState } from 'react';
import {
  Button,
  Chip,
  ConfirmDialog,
  Drawer,
  EmptyState,
  Input,
} from '@connorhoehn/ui-components/shared';
import type { VersionEntry, SnapshotSection } from '../../hooks/useVersionHistory';
import { DiffViewer } from '@connorhoehn/ui-components/doc-editor';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface VersionHistoryPanelProps {
  versions: VersionEntry[];
  loading: boolean;
  previewTimestamp: number | null;
  onFetch: () => void;
  onPreview: (timestamp: number) => void;
  onClearPreview: () => void;
  onClose: () => void;
  /** Save a named version. */
  onSaveVersion: (name: string) => void;
  /** Trigger comparison for a version timestamp. */
  onCompare: (timestamp: number) => void;
  /** Dismiss the diff view. */
  onClearCompare: () => void;
  /** Sections from the compared historical version (null when no compare active). */
  compareSections: SnapshotSection[] | null;
  /** Currently compared timestamp. */
  compareTimestamp: number | null;
  /** Current document sections for diff. */
  currentSections: SnapshotSection[];
  /** Restore to a historical version. */
  onRestore?: (timestamp: number) => void;
  /**
   * Inline, filling the box it is placed in — the page editor's Versions tab
   * inside EditorShell — instead of sliding in over the page.
   */
  docked?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatRelativeTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s ago`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours !== 1 ? 's' : ''} ago`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days !== 1 ? 's' : ''} ago`;

  const months = Math.floor(days / 30);
  return `${months} month${months !== 1 ? 's' : ''} ago`;
}

// ---------------------------------------------------------------------------
// Class recipes
//
// Every one of these used to be an inline style object built from
// styles/tokens.ts, i.e. hardcoded hex that could not follow the theme. They
// are token utilities now, so light/dark/system all paint correctly. Each
// background is paired with its ink.
// ---------------------------------------------------------------------------

const EMPTY_CLASS = 'px-4 py-8 text-center text-[13px] text-text-tertiary';

const versionItemClass = (active: boolean): string =>
  [
    'flex cursor-pointer items-center justify-between border-l-[3px] px-4 py-2.5 text-[13px]',
    active
      ? 'border-l-primary bg-primary/10 text-text-primary'
      : 'border-l-transparent bg-transparent text-text-primary',
  ].join(' ');

/** Which tone the "Auto-save" / "Before restore" chip paints in. */
const versionTypeTone = (type?: string): 'warning' | 'neutral' | 'info' =>
  type === 'pre-restore' ? 'warning' : type === 'auto' ? 'neutral' : 'info';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function VersionHistoryPanel({
  versions,
  loading,
  previewTimestamp,
  onFetch: _onFetch,
  onPreview,
  onClearPreview,
  onClose,
  onSaveVersion,
  onCompare,
  onClearCompare,
  compareSections,
  compareTimestamp,
  currentSections,
  onRestore,
  docked = false,
}: VersionHistoryPanelProps) {
  // `nameDialogAt` doubles as the open flag and as the moment the snapshot was
  // taken, so the preview line stays stable instead of ticking on every render.
  const [nameDialogAt, setNameDialogAt] = useState<number | null>(null);
  const [versionName, setVersionName] = useState('');
  const [restoreOpen, setRestoreOpen] = useState(false);

  const trimmedName = versionName.trim();
  const nameIsValid = trimmedName.length > 0;

  const handleClose = () => {
    onClearPreview();
    onClearCompare();
    onClose();
  };

  const openNameDialog = () => {
    setVersionName('');
    setNameDialogAt(Date.now());
  };

  const submitName = () => {
    // Enter has to honour the same rule the disabled button does, otherwise the
    // keyboard path is the one that creates unnamed versions.
    if (!nameIsValid) return;
    onSaveVersion(trimmedName);
    setNameDialogAt(null);
  };

  const handleCompare = (e: React.MouseEvent, timestamp: number) => {
    e.stopPropagation(); // Don't trigger the row's preview click
    if (compareTimestamp === timestamp) {
      onClearCompare();
    } else {
      onCompare(timestamp);
    }
  };

  const versionTypeLabel = (v: VersionEntry): string => {
    if (v.type === 'pre-restore') return 'Before restore';
    if (v.type === 'auto') return 'Auto-save';
    return '';
  };

  const restoreFooter =
    onRestore && compareTimestamp != null ? (
      <>
        <Button variant="primary" size="lg" fullWidth onClick={() => setRestoreOpen(true)}>
          Restore this version
        </Button>
        <div className="mt-1.5 text-center text-[11px] text-text-tertiary">
          A pre-restore checkpoint will be saved automatically
        </div>
      </>
    ) : undefined;

  return (
    <Drawer
      open
      onClose={handleClose}
      title="Version History"
      footer={restoreFooter}
      {...(docked
        ? { docked: true, className: 'h-full border-l-0', 'data-testid': 'version-history-docked' }
        : { width: 320 })}
    >
      {/* Drawer's header has no actions slot (repo CLAUDE.md: no hand-rolled
          header — this is the one place the library's contract falls short
          of PanelHeader's `actions` prop), so "Save Version" sits as a small
          toolbar row at the top of the body instead of pinned beside the
          title. */}
      <div className="flex justify-end mb-2">
        <Button variant="secondary" size="sm" onClick={openNameDialog}>
          Save Version
        </Button>
      </div>

      {/* Version list. Drawer's body carries a fixed p-5, so the list negates
          the horizontal half of it (-mx-5) to sit flush against the panel
          edges the way PanelBody's `padding="0.5rem 0"` did — rows already
          carry their own px-4. */}
      <div className="-mx-5">
        {loading && <div className={EMPTY_CLASS}>Loading...</div>}

        {!loading && versions.length === 0 && (
          <EmptyState
            title="No saved versions yet"
            body="Use “Save Version” to name the document as it is now, so you can compare against it later."
          />
        )}

        {!loading &&
          versions.map((v) => (
            <div
              key={v.timestamp}
              className={versionItemClass(previewTimestamp === v.timestamp)}
              onClick={() => onPreview(v.timestamp)}
            >
              <div className="min-w-0 flex-1">
                {v.name && (
                  <span className="mb-px block text-[12px] font-semibold text-text-primary">
                    {v.name}
                  </span>
                )}
                <span className="flex items-center gap-1">
                  {formatRelativeTime(v.age)}
                  {v.type && v.type !== 'manual' && (
                    <Chip tone={versionTypeTone(v.type)} size="xs" className="ml-1.5">
                      {versionTypeLabel(v)}
                    </Chip>
                  )}
                </span>
                {v.author && (
                  <span className="block text-[10px] text-text-tertiary">by {v.author}</span>
                )}
                <span className="text-[11px] text-text-tertiary">
                  {new Date(v.timestamp).toLocaleString()}
                </span>
              </div>
              <Button
                variant={compareTimestamp === v.timestamp ? 'primary' : 'secondary'}
                size="sm"
                className="whitespace-nowrap"
                onClick={(e) => handleCompare(e, v.timestamp)}
              >
                {compareTimestamp === v.timestamp ? 'Hide Diff' : 'Compare'}
              </Button>
            </div>
          ))}
      </div>

      {/* Diff viewer */}
      {compareSections != null && (
        <DiffViewer
          oldSections={compareSections}
          newSections={currentSections}
          onClose={onClearCompare}
        />
      )}

      {/* Naming a version. The Input lives in ConfirmDialog's preview slot so
          this reuses the same footer, Escape handling and focus trap as the
          confirms below, instead of being a second dialog implementation. */}
      <ConfirmDialog
        open={nameDialogAt !== null}
        title="Name this version"
        body="The snapshot below is added to the history under this name, so you can find it and compare against it later."
        confirmLabel="Save version"
        cancelLabel="Cancel"
        confirmDisabled={!nameIsValid}
        onConfirm={submitName}
        onCancel={() => setNameDialogAt(null)}
      >
        {/* Preview line: says which snapshot is being named. */}
        <div
          className="mb-2.5 rounded-sm border border-border bg-surface-inset px-2.5 py-2 text-[11px] text-text-tertiary"
          data-testid="version-name-target"
        >
          Naming the document as it is right now —{' '}
          {currentSections.length} section{currentSections.length === 1 ? '' : 's'}
          {nameDialogAt !== null && <> · {new Date(nameDialogAt).toLocaleString()}</>}
        </div>
        <label
          className="mb-1 block text-[11px] font-semibold text-text-primary"
          htmlFor="version-name-input"
        >
          Version name
        </label>
        <Input
          id="version-name-input"
          data-testid="version-name-input"
          value={versionName}
          placeholder="e.g. Ready for legal review"
          onChange={(e) => setVersionName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submitName();
            }
          }}
        />
        {!nameIsValid && (
          <p className="mt-1.5 mb-0 text-[11px] text-text-tertiary" data-testid="version-name-hint">
            Give the version a name — an unnamed version is impossible to pick out of the list later.
          </p>
        )}
      </ConfirmDialog>

      {/* Restore. The body leads with what happens to the CURRENT content,
          because "restore" reads like a local preview and is not one: the
          document is replaced for every connected editor. */}
      {onRestore && compareTimestamp != null && (
        <ConfirmDialog
          open={restoreOpen}
          tone="caution"
          title={`Restore the version from ${new Date(compareTimestamp).toLocaleString()}?`}
          body={
            'The document’s current content is replaced for everyone connected — this is not a private preview. ' +
            'A “Before restore” checkpoint of the current content is saved first, so you can come back to it, but ' +
            'comments and reviews added after this version may be lost.'
          }
          confirmLabel="Restore version"
          cancelLabel="Keep current content"
          onConfirm={() => {
            setRestoreOpen(false);
            onRestore(compareTimestamp);
            onClearCompare();
          }}
          onCancel={() => setRestoreOpen(false)}
        />
      )}
    </Drawer>
  );
}
