import { useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  Chip,
  InlineMenu,
  SearchInput,
  SegmentedControl,
} from '@connorhoehn/ui-components';
import type { DateRangeKey, StatusKey, TriggerKindKey } from './runsUtils';
import { STATUS_KEYS, TRIGGER_KIND_KEYS, DATE_RANGE_KEYS } from './runsUtils';

const STATUS_LABEL: Record<StatusKey, string> = {
  pending: 'Pending',
  running: 'Running',
  stuck: 'Stuck',
  completed: 'Completed',
  rejected: 'Rejected',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const TRIGGER_LABEL: Record<TriggerKindKey, string> = {
  manual: 'Manual',
  scheduled: 'Scheduled',
  webhook: 'Webhook',
  document: 'Document',
};

const RANGE_LABEL: Record<DateRangeKey, string> = {
  '24h': 'Last 24h',
  '7d': 'Last 7d',
  '30d': 'Last 30d',
  all: 'All time',
};

const RANGE_OPTIONS = DATE_RANGE_KEYS.map((r) => ({ value: r, label: RANGE_LABEL[r] }));

// ---------------------------------------------------------------------------
// FilterDropdown — compact button + checkbox popover per facet
// ---------------------------------------------------------------------------

function FilterDropdown<T extends string>({
  label,
  options,
  selected,
  onToggle,
  labels,
  testIdPrefix,
}: {
  label: string;
  options: readonly T[];
  selected: ReadonlySet<T>;
  onToggle: (value: T) => void;
  labels: Record<T, string>;
  testIdPrefix: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const summary =
    selected.size === 0
      ? 'All'
      : selected.size <= 2
        ? Array.from(selected).map((s) => labels[s]).join(', ')
        : `${selected.size} selected`;

  return (
    <div className="relative">
      <Button
        ref={triggerRef}
        variant="secondary"
        size="sm"
        onClick={() => setOpen(!open)}
        data-testid={`${testIdPrefix}-dropdown`}
        className="inline-flex items-center gap-1.5"
      >
        <span className="text-[11px] font-semibold text-text-tertiary">{label}</span>
        {selected.size > 0 ? (
          <Chip size="xs" tone="accent">
            {summary}
          </Chip>
        ) : (
          <span className="text-text-secondary">{summary}</span>
        )}
        <span className="ml-0.5 text-[9px] opacity-60">&#9662;</span>
      </Button>
      <InlineMenu
        open={open}
        onClose={() => setOpen(false)}
        trigger={triggerRef}
        aria-label={`${label} filter`}
        className="min-w-[160px] py-1"
      >
        {options.map((opt) => (
          <label
            key={opt}
            data-testid={`${testIdPrefix}-${opt}`}
            className="flex cursor-pointer items-center gap-2 rounded px-3 py-1.5 text-xs text-text-primary hover:bg-surface-hover"
          >
            <Checkbox
              checked={selected.has(opt)}
              onChange={() => onToggle(opt)}
              aria-label={labels[opt]}
            />
            {labels[opt]}
          </label>
        ))}
      </InlineMenu>
    </div>
  );
}

// ---------------------------------------------------------------------------
// RunsFilterBar
// ---------------------------------------------------------------------------

export interface RunsFilterBarProps {
  query: string;
  statuses: ReadonlySet<StatusKey>;
  triggerKinds: ReadonlySet<TriggerKindKey>;
  range: DateRangeKey;
  onQueryChange: (q: string) => void;
  onStatusToggle: (s: StatusKey) => void;
  onTriggerToggle: (k: TriggerKindKey) => void;
  onRangeChange: (r: DateRangeKey) => void;
  onClearFilters: () => void;
}

export default function RunsFilterBar({
  query,
  statuses,
  triggerKinds,
  range,
  onQueryChange,
  onStatusToggle,
  onTriggerToggle,
  onRangeChange,
  onClearFilters,
}: RunsFilterBarProps) {
  const hasActiveFilters = statuses.size > 0 || triggerKinds.size > 0 || query.length > 0;

  return (
    <div className="flex min-h-10 flex-wrap items-center gap-2 rounded-md border border-border bg-surface-inset px-3 py-2">
      <SearchInput
        value={query}
        onChange={onQueryChange}
        placeholder="Search…"
        aria-label="Search runs by run id or pipeline id"
        data-testid="runs-search-input"
        className="flex-1 basis-[180px] max-w-[240px]"
      />

      <div className="h-5 w-px shrink-0 bg-border" />

      <SegmentedControl
        options={RANGE_OPTIONS}
        value={range}
        onChange={(v) => onRangeChange(v as DateRangeKey)}
        size="sm"
        aria-label="Date range"
        data-testid="runs-range"
      />

      <div className="h-5 w-px shrink-0 bg-border" />

      <FilterDropdown
        label="Status"
        options={STATUS_KEYS}
        selected={statuses}
        onToggle={onStatusToggle}
        labels={STATUS_LABEL}
        testIdPrefix="runs-status-chip"
      />

      <FilterDropdown
        label="Trigger"
        options={TRIGGER_KIND_KEYS}
        selected={triggerKinds}
        onToggle={onTriggerToggle}
        labels={TRIGGER_LABEL}
        testIdPrefix="runs-trigger-chip"
      />

      {hasActiveFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onClearFilters}
          className="border-none bg-transparent px-2 py-0.5 text-[11px] font-normal text-text-tertiary underline"
        >
          Clear filters
        </Button>
      )}
    </div>
  );
}
