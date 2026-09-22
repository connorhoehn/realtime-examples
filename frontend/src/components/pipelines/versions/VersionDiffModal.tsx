// frontend/src/components/pipelines/versions/VersionDiffModal.tsx
//
// Side-by-side diff between the current draft and the last published snapshot
// (populated by `publishPipeline` into `currentDef.publishedSnapshot`).
//
// Three columns: Added / Removed / Modified nodes (matched by id). Clicking a
// row dispatches `setSelectedNodeId` (passed by the parent) so the user jumps
// to the node on the canvas. Edges, version bump, and tag changes are shown
// at the bottom as summary lines.

import { useMemo } from 'react';

import {
  Button,
  Chip,
  Inline,
  Modal,
  SectionLabel,
  Stack,
  type ChipTone,
} from '@connorhoehn/ui-components';

import type {
  PipelineDefinition,
  PipelineNode,
} from '../../../types/pipeline';
import { diffDefinitions } from './diffDefinitions';
import type { NodeDiffRow } from './diffDefinitions';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface VersionDiffModalProps {
  open: boolean;
  onClose: () => void;
  currentDef: PipelineDefinition;
  publishedDef: PipelineDefinition | null;
  /** Invoked when the user clicks a node row. Closes the modal afterwards. */
  onJumpToNode?: (nodeId: string) => void;
}

// ---------------------------------------------------------------------------
// Re-export types for tests / external consumers
// ---------------------------------------------------------------------------

export type { NodeDiffRow } from './diffDefinitions';

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

const TYPE_ICON: Record<string, string> = {
  trigger: '▶',
  llm: '🧠',
  transform: '⚙',
  condition: '❓',
  action: '⚡',
  fork: '🔀',
  join: '🔗',
  approval: '✋',
};

function shortLabel(node: PipelineNode): string {
  if (node.data.type === 'condition' && node.data.label) return node.data.label;
  if (node.data.type === 'llm') return node.data.model;
  if (node.data.type === 'action') return node.data.actionType;
  if (node.data.type === 'trigger') return node.data.triggerType;
  const label = (node.data as { label?: unknown }).label;
  if (typeof label === 'string' && label) return label;
  return node.type.charAt(0).toUpperCase() + node.type.slice(1);
}

const COLUMN_TONE: Record<'added' | 'removed' | 'modified', ChipTone> = {
  added: 'success',
  removed: 'danger',
  modified: 'warning',
};

const COLUMN_LABEL: Record<'added' | 'removed' | 'modified', string> = {
  added: 'Added',
  removed: 'Removed',
  modified: 'Modified',
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function renderRow(
  row: NodeDiffRow,
  kind: 'added' | 'removed' | 'modified',
  onJump: ((nodeId: string) => void) | undefined,
): React.ReactNode {
  const node = row.node;
  const icon = TYPE_ICON[node.type] ?? '■';
  const canJump = kind !== 'removed' && !!onJump;
  return (
    <button
      key={`${kind}-${row.node.id}`}
      type="button"
      disabled={!canJump}
      onClick={canJump ? () => onJump!(row.node.id) : undefined}
      className={`flex w-full items-center gap-1.5 rounded-md border border-border bg-surface-panel px-2 py-1.5 text-left font-[inherit] text-xs text-text-primary ${
        canJump ? 'cursor-pointer' : 'cursor-default'
      } ${kind === 'removed' ? 'opacity-[0.85]' : ''}`}
      data-testid={`diff-row-${kind}`}
    >
      <span className="text-sm">{icon}</span>
      <span className="font-semibold">{node.type}</span>
      <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-text-secondary">
        {shortLabel(node)}
      </span>
      {kind === 'modified' && row.positionChanged ? (
        <Chip tone="warning" size="xs">moved</Chip>
      ) : null}
    </button>
  );
}

function DiffColumn({
  kind,
  rows,
  onJump,
}: {
  kind: 'added' | 'removed' | 'modified';
  rows: NodeDiffRow[];
  onJump: ((nodeId: string) => void) | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <Inline align="center" gap="xs" className="mb-0.5">
        <SectionLabel as="span">{COLUMN_LABEL[kind]}</SectionLabel>
        <Chip tone={COLUMN_TONE[kind]} size="xs" mono>
          {rows.length}
        </Chip>
      </Inline>
      {rows.length === 0 ? (
        <div className="text-xs text-text-tertiary">None</div>
      ) : (
        rows.map((row) => renderRow(row, kind, onJump))
      )}
    </div>
  );
}

function VersionDiffModal({
  open,
  onClose,
  currentDef,
  publishedDef,
  onJumpToNode,
}: VersionDiffModalProps): React.ReactElement | null {
  const diff = useMemo(
    () => diffDefinitions(currentDef, publishedDef),
    [currentDef, publishedDef],
  );

  const handleJump = (nodeId: string) => {
    if (onJumpToNode) onJumpToNode(nodeId);
    onClose();
  };

  const hasSnapshot = publishedDef !== null;
  const currentVersion = currentDef.version;
  const publishedVersion = currentDef.publishedVersion;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Changes since publish"
      maxWidth={820}
      footer={<Button variant="primary" onClick={onClose}>Close</Button>}
    >
      {/* Version header */}
      <Inline align="center" gap="sm" wrap className="mb-3 text-sm text-text-primary">
        <strong>v{currentVersion}</strong>
        <span className="text-text-tertiary">vs</span>
        {typeof publishedVersion === 'number' ? (
          <strong>published v{publishedVersion}</strong>
        ) : (
          <strong className="text-text-secondary">never published</strong>
        )}
      </Inline>

      {currentDef.publishedVersion === undefined ? (
        <p className="m-0 text-sm text-text-secondary">
          This pipeline has never been published.
        </p>
      ) : !hasSnapshot ? (
        <p className="m-0 text-sm text-text-secondary">
          v{currentDef.version} · Published v{currentDef.publishedVersion} · No
          snapshot stored — diff will be available after the next publish
          (Phase&nbsp;2 once archived snapshots back-fill).
        </p>
      ) : (
        <>
          {/* Three columns — responsive wrap so narrow modals stack */}
          <div className="flex flex-wrap gap-3">
            <DiffColumn kind="added" rows={diff.addedNodes} onJump={handleJump} />
            <DiffColumn kind="removed" rows={diff.removedNodes} onJump={undefined} />
            <DiffColumn kind="modified" rows={diff.modifiedNodes} onJump={handleJump} />
          </div>

          {/* Summary metadata */}
          <Stack gap="xs" className="mt-4 border-t border-border pt-3">
            <div className="text-xs text-text-secondary">
              <strong>{diff.addedEdges}</strong> edge
              {diff.addedEdges === 1 ? '' : 's'} added ·{' '}
              <strong>{diff.removedEdges}</strong> edge
              {diff.removedEdges === 1 ? '' : 's'} removed
            </div>
            {diff.nameChanged ? (
              <div className="text-xs text-text-secondary">
                Name: <em>"{diff.previousName ?? ''}"</em> →{' '}
                <strong>"{currentDef.name}"</strong>
              </div>
            ) : null}
            {diff.iconChanged ? (
              <div className="text-xs text-text-secondary">
                Icon: {diff.previousIcon ?? '—'} → {currentDef.icon ?? '—'}
              </div>
            ) : null}
            {diff.tagsChanged ? (
              <div className="text-xs text-text-secondary">
                Tags changed: added [{diff.tagsAdded.join(', ') || '—'}], removed [
                {diff.tagsRemoved.join(', ') || '—'}]
              </div>
            ) : null}
          </Stack>
        </>
      )}
    </Modal>
  );
}

export default VersionDiffModal;
