// Reader-mode renderer for sectionType='decisions'.
// Compact status-grouped list for individual section cards, mirroring
// TasksReaderRenderer's structure (e724749d).
//
// Styling: `StatusDot` (leading tone indicator) + `Chip` (status badge,
// glyph + label) composites from ui-components, plus `toneVar` for the one
// dynamic color StatusDot needs, Tailwind v4 token classes everywhere else
// — no inline `style={{...}}`.
//
// Two things were considered and deliberately NOT used:
//  - `Card`: this renderer already renders inside `ReaderSectionCard`,
//    which wraps every section in its own `Card` (ReaderSectionCard.tsx).
//    Wrapping again here would double the card chrome.
//  - `Avatar`: `TaskItem.ackedBy` isn't shown by this list today, and
//    Avatar always renders white glyph/initials text (`color: "#fff"` in
//    Avatar--J6_yD4M.js) regardless of the background color passed in —
//    unreadable against these light warning/success/danger tints. Same
//    reason TasksReaderRenderer's assignee badge stayed hand-rolled.
//  - `EmptyState`: its `sm` size has no minimum block height (28px glyph,
//    14px title) and fits this compact row, unlike ChecklistReaderRenderer's
//    earlier rejection of it (395581bd) for a size that still reserved
//    height — so it IS used here for "No decisions recorded."
//
// Behaviour and grouping (Open / Decided / Vetoed) are unchanged.

import { Chip, EmptyState, StatusDot, toneVar, type ChipTone } from '@connorhoehn/ui-components';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { SectionRendererProps } from '../types';
import type { TaskItem } from '../../types/document';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

type DecisionStatus = TaskItem['status'];

const STATUS_TONE: Record<DecisionStatus, ChipTone> = {
  pending: 'warning',
  acked: 'success',
  done: 'success',
  rejected: 'danger',
};

const STATUS_LABEL: Record<DecisionStatus, string> = {
  pending: 'Open',
  acked: 'Decided',
  done: 'Decided',
  rejected: 'Vetoed',
};

const STATUS_ICON: Record<DecisionStatus, string> = {
  pending: '○',
  acked: '✓',
  done: '✓',
  rejected: '✕',
};

const GROUP_TEXT_CLASS: Record<ChipTone & ('warning' | 'success' | 'danger'), string> = {
  warning: 'text-warning-fg',
  success: 'text-success-fg',
  danger: 'text-danger-fg',
};

function DecisionRow({ item }: { item: TaskItem }) {
  const status = item.status;
  const tone = STATUS_TONE[status] ?? STATUS_TONE.pending;
  const isRejected = status === 'rejected';

  return (
    <div className="flex items-start gap-2 border-b border-border-subtle py-1.5">
      <StatusDot
        title={STATUS_LABEL[status]}
        color={toneVar(tone)}
        size="sm"
        className="mt-1.5 shrink-0"
      />
      <span
        className={cn(
          'flex-1 text-[13px] leading-[1.4]',
          isRejected ? 'text-text-tertiary line-through' : 'text-text-secondary',
        )}
      >
        {item.text || <span className="italic text-text-disabled">Untitled decision</span>}
      </span>
      <Chip
        tone={tone}
        size="xs"
        icon={<span aria-hidden="true">{STATUS_ICON[status]}</span>}
        className="shrink-0 rounded-full"
      >
        {STATUS_LABEL[status]}
      </Chip>
    </div>
  );
}

function StatusGroup({ label, tone, items }: { label: string; tone: 'warning' | 'success' | 'danger'; items: TaskItem[] }) {
  return (
    <div className="mb-2">
      <div className={cn('mb-0.5 text-[10px] font-bold uppercase tracking-wide', GROUP_TEXT_CLASS[tone])}>
        {label}
      </div>
      {items.map(item => <DecisionRow key={item.id} item={item} />)}
    </div>
  );
}

export default function DecisionsReaderRenderer({ section, onNavigateToEditor }: SectionRendererProps) {
  const items = section.items;

  if (items.length === 0) {
    return <EmptyState size="sm" title="No decisions recorded." />;
  }

  const open    = items.filter(i => i.status === 'pending');
  const decided = items.filter(i => i.status === 'acked' || i.status === 'done');
  const vetoed  = items.filter(i => i.status === 'rejected');

  return (
    <div>
      {open.length > 0    && <StatusGroup label="Open"    tone="warning" items={open} />}
      {decided.length > 0 && <StatusGroup label="Decided" tone="success" items={decided} />}
      {vetoed.length > 0  && <StatusGroup label="Vetoed"  tone="danger"  items={vetoed} />}

      {onNavigateToEditor && (
        <button
          type="button"
          onClick={() => onNavigateToEditor(section.id)}
          className="mt-1.5 cursor-pointer border-none bg-transparent p-0 font-[inherit] text-xs text-info"
        >
          Edit in editor →
        </button>
      )}
    </div>
  );
}
