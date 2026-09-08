// frontend/src/components/pipelines/PipelineCard.tsx
//
// One row of the `/pipelines` list.
//
// It used to be a card in an auto-fill grid, and it carried three facts —
// status, trigger, node count — all of them about the *definition*. Nothing on
// it said whether the pipeline had ever run, or whether the last run worked,
// so "which of mine is broken?" meant opening every one of them. The row shape
// has somewhere to put that, which is the whole reason for the change; the
// 50px grid gutter and the hover-hidden checkbox went with it.
//
// The file keeps its name because `scripts/check-forks.files.allowlist.txt`
// tracks it by path; the component inside is a `<TableRow>`.
//
// TWO CONTROLS THAT USED TO LIE, AND WHAT REPLACED THEM
//
//   1. Run was disabled on every draft, and the only thing that said why was
//      a `title=` tooltip. Now a draft row shows a Publish button beside the
//      disabled Run, so the blocker is not just named, it is fixable without
//      leaving the list.
//   2. Publish existed only as a bulk action behind selection mode, which
//      meant the single most common next step for a draft was the hardest one
//      to find.

import {
  Button,
  Chip,
  DropdownMenu,
  Inline,
  TableRow,
  TableTd,
  Tooltip,
  type ChipTone,
} from '@connorhoehn/ui-components/shared';
import type { TriggerBinding } from '../../types/pipeline';
import type { PipelineRow } from './PipelinesPage';
import type { PipelineHealth } from './hooks/usePipelineHealth';
import { relativeTime } from './utils/formatTime';

// ---------------------------------------------------------------------------
// Cell helpers
// ---------------------------------------------------------------------------

function triggerSummary(binding?: TriggerBinding): { icon: string; text: string } {
  const ev = binding?.event;
  if (!ev || ev === 'manual') return { icon: '▶', text: 'Manual' };
  if (ev === 'schedule') return { icon: '⏱', text: binding?.schedule ?? 'Schedule' };
  if (ev === 'webhook') return { icon: '🔌', text: binding?.webhookPath ?? 'Webhook' };
  return { icon: '🗎', text: `On ${binding?.event}` };
}

interface HealthDisplay {
  tone: ChipTone;
  label: string;
  /** Pulsing dot for a run that is still going. */
  pulse: boolean;
  /** Rendered instead of a chip — nothing to report. */
  muted?: string;
  title: string;
}

/**
 * `unknown` and `never` are deliberately different. "Never run" is a fact;
 * "—" is an admission that the list did not look (the run-history probe is
 * budget-capped — see `usePipelineHealth`). Painting them the same is how a
 * dashboard starts lying about coverage.
 */
export function healthDisplay(health: PipelineHealth | undefined): HealthDisplay {
  if (!health || health.state === 'unknown') {
    return {
      tone: 'neutral',
      label: '—',
      pulse: false,
      muted: '—',
      title: 'Run history not loaded for this pipeline',
    };
  }
  switch (health.state) {
    case 'never':
      return {
        tone: 'neutral', label: 'Never run', pulse: false,
        muted: 'Never run', title: 'This pipeline has no recorded runs',
      };
    case 'running':
      return {
        tone: 'info', label: 'Running', pulse: true,
        title: 'A run is in flight',
      };
    case 'failed':
      return {
        tone: 'danger', label: 'Failed', pulse: false,
        title: health.lastRun?.error?.message
          ? `Last run failed: ${health.lastRun.error.message}`
          : 'The most recent run failed',
      };
    case 'attention':
      return {
        tone: 'warning',
        label: `${health.recentFailures} of ${health.recentTotal} failed`,
        pulse: false,
        title: `${health.recentFailures} of the last ${health.recentTotal} runs did not succeed`,
      };
    default:
      return {
        tone: 'success', label: 'Passed', pulse: false,
        title: 'The most recent run completed',
      };
  }
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface PipelineCardProps {
  row: PipelineRow;
  health?: PipelineHealth;
  onOpen: () => void;
  onRun: () => void;
  onPublish: () => void;
  onDuplicate: () => void;
  onExport: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onViewRuns: () => void;
  selectionMode: boolean;
  selected: boolean;
  onToggleSelect: (shiftKey: boolean) => void;
}

// ---------------------------------------------------------------------------
// Row
// ---------------------------------------------------------------------------

export default function PipelineListRow({
  row, health, onOpen, onRun, onPublish, onDuplicate, onExport, onArchive,
  onDelete, onViewRuns, selectionMode, selected, onToggleSelect,
}: PipelineCardProps) {
  const isPublished = row.status === 'published';
  const isArchived = row.status === 'archived';
  const hasPublishedVersion = typeof row.publishedVersion === 'number';
  const trigger = triggerSummary(row.triggerBinding);
  const hd = healthDisplay(health);

  let statusLabel: string;
  let statusTone: ChipTone;
  if (isArchived) {
    statusLabel = `Archived · v${row.version}`;
    statusTone = 'neutral';
  } else if (isPublished) {
    statusLabel = `Published · v${row.version}`;
    statusTone = 'success';
  } else if (hasPublishedVersion) {
    statusLabel = `Draft · v${row.version} (published v${row.publishedVersion})`;
    statusTone = 'warning';
  } else {
    statusLabel = `Draft · v${row.version}`;
    statusTone = 'neutral';
  }

  const runDisabled = !isPublished;
  const runReason = isArchived
    ? 'Archived pipelines cannot run. Unarchive it first.'
    : 'Only a published pipeline can run. Publish this draft to enable Run.';

  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };

  const handleRowClick = (e: React.MouseEvent) => {
    if (selectionMode) onToggleSelect(e.shiftKey);
    else onOpen();
  };

  const menuItems = [
    ...(isPublished || isArchived
      ? []
      : [{ label: 'Publish', icon: '↑', onSelect: onPublish }]),
    { label: 'View runs', icon: '↻', onSelect: onViewRuns },
    { label: 'Duplicate', icon: '⧉', onSelect: onDuplicate },
    { label: 'Export JSON', icon: '⇩', onSelect: onExport },
    {
      label: isArchived ? 'Unarchive' : 'Archive',
      icon: '🗄',
      onSelect: onArchive,
    },
    { label: 'Delete', icon: '✕', danger: true, onSelect: onDelete },
  ];

  return (
    <TableRow
      clickable
      data-testid={`pipeline-card-${row.id}`}
      data-selected={selected ? 'true' : 'false'}
      onClick={handleRowClick}
    >
      {/* Selection. Always rendered — the checkbox used to appear on hover,
          which makes it unfindable by keyboard and invisible on touch. */}
      <TableTd className="w-8 py-2" onClick={(e) => e.stopPropagation()}>
        {/* Still a native input, for one reason: this row supports shift-range
            select, and the pinned Checkbox's `onChange(checked)` cannot carry
            the click's modifier keys. ui-components 2.188.0 adds a second
            `modifiers` argument for exactly this; swap here once it is pinned.
            `accent-primary` is the real token — the previous
            `accent-[var(--color-accent-solid)]` named one defined nowhere, so
            the colour fell back to the browser default. */}
        <input
          type="checkbox"
          data-testid={`pipeline-select-${row.id}`}
          aria-label={`Select ${row.name}`}
          checked={selected}
          className="h-4 w-4 cursor-pointer accent-primary"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect((e as React.MouseEvent).shiftKey);
          }}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Spacebar') {
              e.preventDefault();
              onToggleSelect(e.shiftKey);
            }
          }}
          onChange={() => {}}
        />
      </TableTd>

      {/* Name + tags */}
      <TableTd className="py-2">
        <Inline gap="sm" align="center" wrap={false} className="min-w-0">
          <span className="shrink-0 text-base leading-none" aria-hidden>{row.icon}</span>
          <span
            data-testid={`pipeline-name-${row.id}`}
            className="truncate font-medium text-text-primary"
            title={row.name}
          >
            {row.name}
          </span>
          {row.tags.slice(0, 2).map((t) => (
            <Chip key={t} tone="neutral" size="xs" className="shrink-0 whitespace-nowrap">
              {t}
            </Chip>
          ))}
          {row.tags.length > 2 && (
            <span className="shrink-0 text-xs text-text-tertiary">
              +{row.tags.length - 2}
            </span>
          )}
        </Inline>
      </TableTd>

      {/* Definition status */}
      <TableTd className="py-2">
        <Chip tone={statusTone} size="sm" className="whitespace-nowrap">
          {statusLabel}
        </Chip>
      </TableTd>

      {/* Last run — the column this whole rewrite exists for */}
      <TableTd className="py-2" data-testid={`pipeline-health-${row.id}`}>
        <Inline gap="xs" align="center" wrap={false} className="min-w-0">
          {hd.muted ? (
            <span className="whitespace-nowrap text-text-tertiary" title={hd.title}>
              {hd.muted}
            </span>
          ) : (
            <Chip
              tone={hd.tone}
              size="sm"
              dot={hd.pulse ? 'pulse' : undefined}
              title={hd.title}
              className="whitespace-nowrap"
            >
              {hd.label}
            </Chip>
          )}
          {health?.lastRun?.startedAt && (
            <span className="whitespace-nowrap text-xs text-text-tertiary">
              {relativeTime(health.lastRun.startedAt)}
            </span>
          )}
        </Inline>
      </TableTd>

      {/* Trigger */}
      <TableTd className="py-2">
        <span className="whitespace-nowrap text-xs text-text-secondary">
          <span aria-hidden>{trigger.icon}</span> {trigger.text}
        </span>
      </TableTd>

      {/* Size */}
      <TableTd className="py-2">
        <span className="whitespace-nowrap text-xs text-text-tertiary">
          {row.nodeCount} node{row.nodeCount === 1 ? '' : 's'}
        </span>
      </TableTd>

      {/* Last edited */}
      <TableTd className="py-2">
        <span className="whitespace-nowrap text-xs text-text-tertiary">
          {row.updatedAt ? relativeTime(row.updatedAt) : '—'}
        </span>
      </TableTd>

      {/* Actions */}
      <TableTd className="py-2 text-right">
        <Inline gap="xs" align="center" justify="end" wrap={false}>
          <Tooltip content={runReason} disabled={!runDisabled}>
            <Button
              data-testid={`run-pipeline-${row.id}`}
              size="sm"
              variant="secondary"
              disabled={runDisabled}
              title={runDisabled ? runReason : undefined}
              onClick={stop(onRun)}
            >
              Run
            </Button>
          </Tooltip>
          {runDisabled && !isArchived && (
            // The fix for the lie: the disabled Run's precondition is a
            // button, right here, not a sentence in a tooltip.
            <Button
              data-testid={`publish-pipeline-${row.id}`}
              size="sm"
              variant="primary"
              onClick={stop(onPublish)}
            >
              Publish
            </Button>
          )}
          <Button
            data-testid={`edit-pipeline-${row.id}`}
            size="sm"
            variant="ghost"
            onClick={stop(onOpen)}
          >
            Edit
          </Button>
          <span
            data-testid={`overflow-pipeline-${row.id}`}
            className="inline-flex"
            onClick={(e) => e.stopPropagation()}
          >
            <DropdownMenu
              trigger={<span aria-hidden>&#x22EF;</span>}
              triggerLabel={`More actions for ${row.name}`}
              align="end"
              data-testid={`overflow-menu-${row.id}`}
              sections={[{ items: menuItems }]}
            />
          </span>
        </Inline>
      </TableTd>
    </TableRow>
  );
}
