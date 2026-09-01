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
import { ConfirmDialog, Input } from '@connorhoehn/ui-components';
import type { VersionEntry, SnapshotSection } from '../../hooks/useVersionHistory';
import { Panel, PanelHeader, PanelBody, Button } from '../ui/Panel';
import { colors, fontSize as fs, borderRadius } from '../../styles/tokens';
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
// Styles (kept: list-item-level styles not covered by shared components)
// ---------------------------------------------------------------------------

const emptyStyle: React.CSSProperties = {
  padding: '2rem 1rem',
  textAlign: 'center',
  color: colors.textMuted,
  fontSize: fs.sm,
};

const versionItemStyle = (active: boolean): React.CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '10px 1rem',
  cursor: 'pointer',
  background: active ? '#eff6ff' : 'transparent',
  borderLeft: active ? '3px solid #3b82f6' : '3px solid transparent',
  fontSize: fs.sm,
  color: colors.textPrimary,
});

const timestampLabel: React.CSSProperties = {
  fontSize: fs.xs,
  color: colors.textMuted,
};

const versionNameStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: '#1f2937',
  display: 'block',
  marginBottom: 1,
};

const versionTypeBadge = (type?: string): React.CSSProperties => ({
  fontSize: 10,
  fontWeight: 500,
  padding: '1px 5px',
  borderRadius: 3,
  marginLeft: 6,
  background: type === 'pre-restore' ? '#fef3c7' : type === 'auto' ? '#f3f4f6' : '#e0f2fe',
  color: type === 'pre-restore' ? '#92400e' : type === 'auto' ? colors.textMuted : '#0369a1',
});

const authorStyle: React.CSSProperties = {
  fontSize: 10,
  color: colors.textMuted,
  display: 'block',
};

// Preview line inside the name dialog: says which snapshot is being named.
const nameTargetStyle: React.CSSProperties = {
  padding: '8px 10px',
  marginBottom: 10,
  borderRadius: borderRadius.sm,
  background: '#f9fafb',
  border: `1px solid ${colors.border}`,
  fontSize: fs.xs,
  color: colors.textMuted,
};

const nameLabelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: fs.xs,
  fontWeight: 600,
  color: colors.textPrimary,
  marginBottom: 4,
};

const nameHintStyle: React.CSSProperties = {
  margin: '6px 0 0',
  fontSize: fs.xs,
  color: colors.textMuted,
};

const compareBtnStyle: React.CSSProperties = {
  padding: '3px 8px',
  fontSize: fs.xs,
  fontWeight: 500,
  border: `1px solid ${colors.border}`,
  borderRadius: borderRadius.sm,
  background: colors.surface,
  color: '#6b7280',
  cursor: 'pointer',
  fontFamily: 'inherit',
  whiteSpace: 'nowrap',
};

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

  return (
    <Panel width={320}>
      {/* Header */}
      <PanelHeader
        title="Version History"
        onClose={handleClose}
        actions={
          <Button size="sm" onClick={openNameDialog}>
            Save Version
          </Button>
        }
      />

      {/* Version list */}
      <PanelBody padding="0.5rem 0">
        {loading && <div style={emptyStyle}>Loading...</div>}

        {!loading && versions.length === 0 && (
          <div style={emptyStyle}>No saved versions yet</div>
        )}

        {!loading &&
          versions.map((v) => (
            <div
              key={v.timestamp}
              style={versionItemStyle(previewTimestamp === v.timestamp)}
              onClick={() => onPreview(v.timestamp)}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                {v.name && <span style={versionNameStyle}>{v.name}</span>}
                <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  {formatRelativeTime(v.age)}
                  {v.type && v.type !== 'manual' && (
                    <span style={versionTypeBadge(v.type)}>
                      {versionTypeLabel(v)}
                    </span>
                  )}
                </span>
                {v.author && <span style={authorStyle}>by {v.author}</span>}
                <span style={timestampLabel}>
                  {new Date(v.timestamp).toLocaleString()}
                </span>
              </div>
              <button
                type="button"
                style={{
                  ...compareBtnStyle,
                  ...(compareTimestamp === v.timestamp
                    ? { background: '#eff6ff', borderColor: '#3b82f6', color: '#3b82f6' }
                    : {}),
                }}
                onClick={(e) => handleCompare(e, v.timestamp)}
              >
                {compareTimestamp === v.timestamp ? 'Hide Diff' : 'Compare'}
              </button>
            </div>
          ))}
      </PanelBody>

      {/* Diff viewer */}
      {compareSections != null && (
        <DiffViewer
          oldSections={compareSections}
          newSections={currentSections}
          onClose={onClearCompare}
        />
      )}

      {/* Restore button — shown when a version is selected for compare */}
      {onRestore && compareTimestamp != null && (
        <div style={{ padding: '0.75rem 1rem', borderTop: `1px solid ${colors.border}`, flexShrink: 0 }}>
          <Button
            variant="primary"
            onClick={() => setRestoreOpen(true)}
            style={{
              width: '100%',
              padding: '10px 16px',
              fontSize: 14,
              fontWeight: 600,
              borderRadius: borderRadius.lg,
            }}
          >
            Restore this version
          </Button>
          <div style={{ fontSize: fs.xs, color: colors.textMuted, textAlign: 'center', marginTop: 6 }}>
            A pre-restore checkpoint will be saved automatically
          </div>
        </div>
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
        <div style={nameTargetStyle} data-testid="version-name-target">
          Naming the document as it is right now —{' '}
          {currentSections.length} section{currentSections.length === 1 ? '' : 's'}
          {nameDialogAt !== null && <> · {new Date(nameDialogAt).toLocaleString()}</>}
        </div>
        <label style={nameLabelStyle} htmlFor="version-name-input">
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
          <p style={nameHintStyle} data-testid="version-name-hint">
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
    </Panel>
  );
}
